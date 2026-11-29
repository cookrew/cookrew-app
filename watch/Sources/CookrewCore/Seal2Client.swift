import Foundation

// THE WATCH'S END OF A COOKREW-SEAL/2 SESSION, OVER PLAIN HTTP as the relay
// carries it (src/shared/seal2/http-link.ts is the TypeScript twin, and
// src/main/canvas-seal-terminus.ts the Mac's end): POST /~seal/hello and
// /~seal/finish, one long GET down, POSTs up.
//
// What a watch needs and nothing more: requests and their answers, many at
// once, each answer kept whole. Records are delivered in order and once; every
// frame but an ACK is acked; credit is given back as answers arrive; a ping
// goes every twenty seconds. A failed POST goes again as the same bytes. A
// record that does not open, a refused proof, or a session the Mac no longer
// knows ends the session: nothing here ever sends in the clear.

public enum Seal2ClientError: Error, Equatable {
  case refused(String)
  case ended(String)
  case aborted(UInt16, String)
  case badAnswer
  /** The request cannot be sent as asked: a header name that is not one, or too large to seal. */
  case badRequest
  case timedOut
}

public struct Seal2Answer: Sendable {
  public let status: Int
  public let headers: [String: String]
  public let body: Data
}

/** How the session's own requests leave: the relay prefix and its session header, or a machine's own address. */
public struct Seal2Route: Sendable {
  public let url: @Sendable (String) -> URL
  public let headers: [String: String]
  /** A line that carries the session's requests itself (a relay node's, RelayNodeLine.swift); nil: the URLSession as it is. */
  let line: Seal2Line?

  public init(url: @escaping @Sendable (String) -> URL, headers: [String: String] = [:]) {
    self.init(url: url, headers: headers, line: nil)
  }

  init(url: @escaping @Sendable (String) -> URL, headers: [String: String], line: Seal2Line?) {
    self.url = url
    self.headers = headers
    self.line = line
  }
}

/** How one session's requests leave when not plainly by its URLSession. */
protocol Seal2Line: Sendable {
  /** One request, its answer whole. */
  func data(for request: URLRequest) async throws -> (Data, Int)
  /** The long read down: its bytes when the answer is 200, else only its status. */
  func down(for request: URLRequest) async throws -> (URLSession.AsyncBytes?, Int)
}

extension Seal2Route {
  func data(_ request: URLRequest, _ http: URLSession) async throws -> (Data, Int) {
    if let line { return try await line.data(for: request) }
    let (data, response) = try await http.data(for: request)
    return (data, (response as? HTTPURLResponse)?.statusCode ?? 0)
  }

  func down(_ request: URLRequest, _ http: URLSession) async throws -> (URLSession.AsyncBytes?, Int) {
    if let line { return try await line.down(for: request) }
    let (bytes, response) = try await http.bytes(for: request)
    return (bytes, (response as? HTTPURLResponse)?.statusCode ?? 0)
  }
}

public actor Seal2Client {
  private let route: Seal2Route
  private let http: URLSession
  private let session: Seal2.Session
  private var nextStream: UInt32 = 1
  private var waiting: [UInt32: Pending] = [:]
  private var expected: UInt64 = 0
  private var held: [UInt64: Data] = [:]
  private var outgoing: [Data] = []
  private var posting = false
  private var ended: String?
  private var ackDue = false
  private var listener: Task<Void, Never>?
  private var pinger: Task<Void, Never>?
  private var lastHeard = Date()
  private var openStreams = 0
  private var turnWaiters: [CheckedContinuation<Void, Never>] = []
  private var closing = false
  private static let window: UInt64 = 1024
  private static let creditStep = 64 * 1024
  /** As the Mac ends a session that only reads: a Mac this quiet is gone. */
  private static let silentSeconds: TimeInterval = 90
  public static let requestSeconds: Double = 60
  private static let maxStreams = 64
  private static let recordMax = 8 + 256 * 1024 + 16
  private static let fieldName = try! NSRegularExpression(pattern: "^:?[!#$%&'*+.^_`|~0-9a-z-]+$")

  private struct Pending {
    var status: Int?
    var headers: [String: String] = [:]
    var body = Data()
    var uncredited = 0
    /** What the Mac lets this end send on the stream; the rest of the body waits for CREDIT. */
    var credit = 1024 * 1024
    var unsent = Data()
    var ending = false
    let done: CheckedContinuation<Seal2Answer, Error>
  }

  init(route: Seal2Route, http: URLSession, session: Seal2.Session) {
    self.route = route
    self.http = http
    self.session = session
  }

  /** The handshake on the connect code, then the carrier. Throws `refused` for a code the Mac does not hold or cannot prove. */
  public static func open(route: Seal2Route, code: Data, http: URLSession = .shared) async throws -> Seal2Client {
    let shake = try Seal2.CodeHandshake(code: code)
    return try await open(route: route, http: http, hello: shake.hello.json) { accept in
      guard let v = accept["v"] as? Int, let e = accept["e"] as? String, let proof = accept["proof"] as? String else { throw Seal2ClientError.badAnswer }
      return try shake.finish(acceptV: v, e: e, proof: proof)
    }
  }

  /**
   * Device mode, as a watch: signed with the watch's account key, and only to the Mac whose key its
   * claim answer gave (`macX`). The Mac lets it in only once the owner confirmed the words there.
   */
  public static func open(route: Seal2Route, device shake: Seal2.DeviceHandshake, http: URLSession = .shared) async throws -> Seal2Client {
    try await open(route: route, http: http, hello: shake.hello) { accept in try shake.finish(accept: accept) }
  }

  private static func open(
    route: Seal2Route,
    http: URLSession,
    hello: [String: Any],
    finish: ([String: Any]) throws -> (session: Seal2.Session, finish: [String: String])
  ) async throws -> Seal2Client {
    let (status, said) = try await post(route, http, "/~seal/hello", json: hello)
    if status == 403 { throw Seal2ClientError.refused((said["error"] as? String) ?? "code") }
    guard status == 200, let session = said["session"] as? String, let accept = said["accept"] as? [String: Any] else { throw Seal2ClientError.badAnswer }
    let done: (session: Seal2.Session, finish: [String: String])
    do {
      done = try finish(accept)
    } catch {
      throw Seal2ClientError.refused("proof")
    }
    let (finished, _) = try await post(route, http, "/~seal/finish", json: ["session": session].merging(done.finish) { $1 })
    guard finished == 200 else { throw Seal2ClientError.refused("proof") }
    let client = Seal2Client(route: route, http: http, session: done.session)
    await client.start()
    return client
  }

  private static func post(_ route: Seal2Route, _ http: URLSession, _ path: String, json: [String: Any]) async throws -> (Int, [String: Any]) {
    var request = URLRequest(url: route.url(path), timeoutInterval: 20)
    request.httpMethod = "POST"
    for (name, value) in route.headers { request.setValue(value, forHTTPHeaderField: name) }
    request.setValue("application/json", forHTTPHeaderField: "content-type")
    request.httpBody = try JSONSerialization.data(withJSONObject: json)
    let (data, status) = try await route.data(request, http)
    let said = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
    return (status, said)
  }

  private func start() {
    listener = Task { await self.listen() }
    pinger = Task {
      while !Task.isCancelled {
        try? await Task.sleep(for: .seconds(20))
        await self.beat()
      }
    }
  }

  private func beat() {
    if Date().timeIntervalSince(lastHeard) > Self.silentSeconds { return finish("the Mac went silent") }
    _ = send(.ping)
  }

  /** One HTTP exchange, sealed. The answer comes whole, or an error within a minute. */
  public func request(method: String, path: String, headers: [String: String] = [:], body: Data? = nil, timeout: Double = Seal2Client.requestSeconds) async throws -> Seal2Answer {
    if let ended { throw Seal2ClientError.ended(ended) }
    let fields = headers.reduce(into: [":method": method, ":path": path]) { $0[$1.key.lowercased()] = $1.value }
    // Checked here, where the caller hears it: a name the Mac cannot read would end the whole session.
    let valid = fields.keys.allSatisfy { Self.fieldName.firstMatch(in: $0, range: NSRange($0.startIndex..., in: $0)) != nil }
    guard valid, path.hasPrefix("/"), !path.hasPrefix("//") else { throw Seal2ClientError.badRequest }
    // Past the Mac's limit of open streams, a request waits its turn rather than being refused.
    while openStreams >= Self.maxStreams, ended == nil { await withCheckedContinuation { turnWaiters.append($0) } }
    if let ended { throw Seal2ClientError.ended(ended) }
    let stream = nextStream
    nextStream += 2
    let open = Seal2.encode(.open(stream: stream, kind: "http", fields: fields), fieldOrder: [":method", ":path"])
    guard open.count <= 256 * 1024, let sealed = try? session.seal(open) else { throw Seal2ClientError.badRequest }
    openStreams += 1
    let deadline = Task { [weak self] in
      try? await Task.sleep(for: .seconds(timeout))
      // Cancelled when the answer came: nothing to expire.
      guard !Task.isCancelled else { return }
      await self?.expire(stream)
    }
    defer { deadline.cancel() }
    return try await withCheckedThrowingContinuation { done in
      waiting[stream] = Pending(unsent: body ?? Data(), ending: true, done: done)
      enqueue(Seal2.wire(seq: sealed.seq, box: sealed.box))
      pump(stream)
    }
  }

  /** A request that ran out of time: the Mac is told, the caller hears it. */
  private func expire(_ stream: UInt32) {
    guard let pending = waiting.removeValue(forKey: stream) else { return }
    _ = send(.abort(stream: stream, code: 5, reason: "the watch stopped waiting"))
    released()
    pending.done.resume(throwing: Seal2ClientError.timedOut)
  }

  private func released() {
    openStreams = max(0, openStreams - 1)
    if !turnWaiters.isEmpty { turnWaiters.removeFirst().resume() }
  }

  /** As much of the body as the stream's credit allows, then its END once all is gone. */
  private func pump(_ stream: UInt32) {
    guard var pending = waiting[stream] else { return }
    while !pending.unsent.isEmpty, pending.credit > 0 {
      let size = min(pending.unsent.count, pending.credit, 256 * 1024 - 5)
      send(.data(stream: stream, bytes: Data(pending.unsent.prefix(size))))
      pending.unsent = Data(pending.unsent.dropFirst(size))
      pending.credit -= size
    }
    if pending.unsent.isEmpty, pending.ending {
      pending.ending = false
      send(.end(stream: stream))
    }
    waiting[stream] = pending
  }

  public func isOpen() -> Bool { ended == nil && !closing }

  /** Says goodbye, and lets the goodbye leave before the line is let go. */
  public func close() async {
    guard ended == nil, !closing else { return }
    closing = true
    _ = send(.goaway(code: 0, reason: "closing"))
    for _ in 0 ..< 50 where !outgoing.isEmpty || posting { try? await Task.sleep(for: .milliseconds(20)) }
    finish("closed here")
  }

  private func finish(_ why: String) {
    guard ended == nil else { return }
    ended = why
    listener?.cancel()
    pinger?.cancel()
    for (_, pending) in waiting { pending.done.resume(throwing: Seal2ClientError.ended(why)) }
    waiting = [:]
    for waiter in turnWaiters { waiter.resume() }
    turnWaiters = []
  }

  // MARK: up

  /** False when the frame could not be sealed: the session is past its records, and ends. */
  @discardableResult
  private func send(_ frame: Seal2.Frame, order: [String] = []) -> Bool {
    guard ended == nil else { return false }
    guard let sealed = try? session.seal(Seal2.encode(frame, fieldOrder: order)) else {
      finish("the session could not seal any more")
      return false
    }
    enqueue(Seal2.wire(seq: sealed.seq, box: sealed.box))
    return true
  }

  private func enqueue(_ wire: Data) {
    outgoing.append(wire)
    if !posting { Task { await self.flush() } }
  }

  private func flush() async {
    guard !posting else { return }
    posting = true
    defer { posting = false }
    var tries = 0
    while !outgoing.isEmpty, ended == nil {
      let batch = outgoing.prefix(64)
      var request = URLRequest(url: route.url("/~seal/up?s=\(session.id)"), timeoutInterval: 20)
      request.httpMethod = "POST"
      for (name, value) in route.headers { request.setValue(value, forHTTPHeaderField: name) }
      request.setValue("application/octet-stream", forHTTPHeaderField: "content-type")
      request.httpBody = batch.reduce(Data(), +)
      let status = (try? await route.data(request, http))?.1 ?? 0
      if (200 ..< 300).contains(status) {
        outgoing.removeFirst(batch.count)
        tries = 0
        continue
      }
      if status == 404 || status == 400 || status == 413 { return finish("the Mac refused a record (\(status))") }
      tries = status == 409 ? 0 : tries + 1
      if tries > 6 { return finish("the line up stopped answering") }
      try? await Task.sleep(for: .milliseconds(500 * min(tries + 1, 5)))
    }
  }

  // MARK: down

  private func listen() async {
    var misses = 0
    while ended == nil, !Task.isCancelled {
      let opened = await readDown()
      misses = opened ? 0 : misses + 1
      if misses >= 8 { return finish("the line down closed") }
      try? await Task.sleep(for: .seconds(1))
    }
  }

  private func readDown() async -> Bool {
    var request = URLRequest(url: route.url("/~seal/down?s=\(session.id)&from=\(expected)"), timeoutInterval: 3600)
    for (name, value) in route.headers { request.setValue(value, forHTTPHeaderField: name) }
    guard let (opened, status) = try? await route.down(request, http) else { return false }
    if status == 404 {
      finish("the Mac has no such session")
      return false
    }
    guard status == 200, let bytes = opened else { return false }
    var buffer = Data()
    do {
      var chunk = Data()
      for try await byte in bytes {
        chunk.append(byte)
        // Records are read as they complete: a length prefix says when.
        if chunk.count >= 4 {
          let length = Int(Seal2.readUInt(chunk, at: 0, width: 4))
          // A length no record has is refused at once, before anything is held for it.
          guard length >= 24, length <= Self.recordMax else {
            finish("the line sent something that is not a record")
            return true
          }
          if chunk.count < 4 + length { continue }
        } else { continue }
        buffer.append(chunk)
        chunk = Data()
        guard let parsed = Seal2.records(buffer) else {
          finish("the line sent something that is not a record")
          return true
        }
        buffer = parsed.rest
        for (seq, box) in parsed.records where !accept(seq: seq, box: box) {
          finish("a record was tampered with")
          return true
        }
        if ackDue {
          ackDue = false
          send(.ack(next: expected))
        }
      }
    } catch {
      return true
    }
    return true
  }

  /** In order, once each. False for a record that does not open. */
  private func accept(seq: UInt64, box: Data) -> Bool {
    if seq < expected || held[seq] != nil {
      ackDue = true
      return true
    }
    guard seq < expected + Self.window else { return true }
    guard let plain = session.open(seq: seq, box: box) else { return false }
    lastHeard = Date()
    held[seq] = plain
    while let ready = held.removeValue(forKey: expected) {
      expected += 1
      deliver(ready)
    }
    if expected > Self.window { session.forgetBelow(epoch: (expected - Self.window) / Seal2.epochRecords) }
    return true
  }

  private func deliver(_ plain: Data) {
    guard let frame = Seal2.decode(plain) else { return finish("a frame that is not one") }
    if case .ack = frame {} else { ackDue = true }
    switch frame {
    case let .head(stream, status, fields):
      waiting[stream]?.status = Int(status)
      waiting[stream]?.headers = fields
    case let .data(stream, bytes):
      guard var pending = waiting[stream] else { return }
      pending.body.append(bytes)
      pending.uncredited += bytes.count
      if pending.uncredited >= Self.creditStep {
        send(.credit(stream: stream, bytes: UInt32(pending.uncredited)))
        pending.uncredited = 0
      }
      waiting[stream] = pending
    case let .end(stream):
      guard let pending = waiting.removeValue(forKey: stream) else { return }
      // Answered before the whole body went: the Mac is told this side is done, or it holds the stream.
      if !pending.unsent.isEmpty || pending.ending { send(.abort(stream: stream, code: 1, reason: "answered before the body ended")) }
      released()
      guard let status = pending.status else { return pending.done.resume(throwing: Seal2ClientError.badAnswer) }
      pending.done.resume(returning: Seal2Answer(status: status, headers: pending.headers, body: pending.body))
    case let .abort(stream, code, reason):
      guard let pending = waiting.removeValue(forKey: stream) else { return }
      released()
      pending.done.resume(throwing: Seal2ClientError.aborted(code, reason))
    case .goaway:
      break
    case .open(let stream, _, _):
      // The Mac opens no streams toward a watch.
      send(.abort(stream: stream, code: 9, reason: "no streams here"))
    case let .credit(stream, bytes):
      guard waiting[stream] != nil else { return }
      waiting[stream]?.credit += Int(bytes)
      pump(stream)
    case .ack, .ping:
      break
    }
  }
}
