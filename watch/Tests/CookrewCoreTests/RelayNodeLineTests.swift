import CryptoKit
import Foundation
import Testing
@testable import CookrewCore

// The watch's sealed road through a standalone relay node, end to end against a
// Mac's end of cookrew-seal/2 written here, over a wire that remembers every
// request: which host, which headers. The console's twin is
// src/renderer/src/path/relay-node-line.ts.

/** One request as the wire saw it. */
struct Seen: Sendable {
  let host: String
  let path: String
  let method: String
  let headers: [String: String]
  let body: Data

  func header(_ name: String) -> String? {
    headers.first { $0.key.lowercased() == name }?.value
  }
}

enum WireReply {
  case answer(Int, [String: String], Data)
  case fail(URLError.Code)

  static func json(_ status: Int, _ text: String) -> WireReply {
    .answer(status, ["content-type": "application/json"], Data(text.utf8))
  }
}

/** Every host a test speaks to is its own: tests run side by side on one wire. */
final class Wire: @unchecked Sendable {
  static let shared = Wire()
  private let lock = NSLock()
  private var handlers: [String: @Sendable (Seen) -> WireReply] = [:]
  private var seen: [Seen] = []

  func on(_ host: String, _ handle: @escaping @Sendable (Seen) -> WireReply) {
    lock.withLock { handlers[host] = handle }
  }

  func handler(_ host: String) -> (@Sendable (Seen) -> WireReply)? {
    lock.withLock { handlers[host] }
  }

  func record(_ one: Seen) {
    lock.withLock { seen.append(one) }
  }

  func hits(_ host: String) -> [Seen] {
    lock.withLock { seen.filter { $0.host == host } }
  }
}

final class WireProtocol: URLProtocol, @unchecked Sendable {
  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func stopLoading() {}

  override func startLoading() {
    let url = request.url!
    var body = request.httpBody ?? Data()
    if body.isEmpty, let stream = request.httpBodyStream {
      stream.open()
      var buffer = [UInt8](repeating: 0, count: 64 * 1024)
      while stream.hasBytesAvailable {
        let read = stream.read(&buffer, maxLength: buffer.count)
        if read <= 0 { break }
        body.append(buffer, count: read)
      }
      stream.close()
    }
    let query = url.query(percentEncoded: true).map { "?\($0)" } ?? ""
    let one = Seen(host: url.host() ?? "", path: url.path(percentEncoded: true) + query, method: request.httpMethod ?? "GET", headers: request.allHTTPHeaderFields ?? [:], body: body)
    Wire.shared.record(one)
    switch Wire.shared.handler(one.host)?(one) ?? .fail(.cannotConnectToHost) {
    case let .fail(code):
      client?.urlProtocol(self, didFailWithError: URLError(code))
    case let .answer(status, headers, data):
      let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
      // A redirect is offered to the session; one the caller refuses ends as the 3xx itself.
      if (300 ..< 400).contains(status), let to = headers["location"].flatMap(URL.init(string:)) {
        client?.urlProtocol(self, wasRedirectedTo: URLRequest(url: to), redirectResponse: response)
      }
      client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
      client?.urlProtocol(self, didLoad: data)
      client?.urlProtocolDidFinishLoading(self)
    }
  }
}

/** The Mac's end of a device-mode session: lets the watch in, answers every request with `answer`. */
final class TestMac: @unchecked Sendable {
  let key = Curve25519.Signing.PrivateKey()
  private let lock = NSLock()
  private var session: Seal2.Session?
  private var opened: Set<UInt64> = []
  private var queued = Data()
  private var paths: [UInt32: String] = [:]
  private(set) var asked: [String] = []
  let answer = Data(#"{"cards":[],"activeWorkspaceId":"ws"}"#.utf8)

  var x: String { base64urlEncoded(key.publicKey.rawRepresentation) }
  var peer: SealPeer { SealPeer(deviceId: Seal2.deviceId(x: x), x: x, words: []) }
  var requests: [String] { lock.withLock { asked } }

  /** `route` is what follows `/api/m/<machine>`. */
  func handle(_ route: String, _ body: Data) -> WireReply {
    if route.hasPrefix("/~seal/hello") { return hello(body) }
    if route.hasPrefix("/~seal/finish") { return .json(200, "{}") }
    if route.hasPrefix("/~seal/up") {
      up(body)
      return .answer(204, [:], Data())
    }
    if route.hasPrefix("/~seal/down") {
      let records = lock.withLock {
        defer { queued = Data() }
        return queued
      }
      return .answer(200, ["content-type": "application/octet-stream"], records)
    }
    return .json(403, #"{"error":"sealed-only"}"#)
  }

  private func hello(_ body: Data) -> WireReply {
    guard let said = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
      let from = said["from"] as? String, let to = said["to"] as? String,
      let jwk = said["jwk"] as? [String: Any], let watchX = jwk["x"] as? String,
      let e = said["e"] as? String,
      let theirs = try? Curve25519.KeyAgreement.PublicKey(rawRepresentation: base64urlDecoded(e))
    else { return .json(400, #"{"error":"bad-hello"}"#) }
    let mine = Curve25519.KeyAgreement.PrivateKey()
    let shared = try! mine.sharedSecretFromKeyAgreement(with: theirs).withUnsafeBytes { Data($0) }
    let context = Seal2.uuidBytes(from) + Seal2.uuidBytes(to) + Seal2.thumbprint(x: watchX) + Seal2.thumbprint(x: x)
    let th = Seal2.transcript(mode: 2, offered: [2], context: context, initiator: base64urlDecoded(e), responder: mine.publicKey.rawRepresentation)
    let s = Seal2.schedule(ikm: shared, transcript: th)
    let sig = try! key.signature(for: Data("\(Seal2.label) responder\n\(base64urlEncoded(th))".utf8))
    lock.withLock {
      session = Seal2.Session(id: s.sessionId, send: s.toInitiator, open: s.toResponder, sends: .toInitiator)
      opened = []
      queued = Data()
    }
    let accept: [String: Any] = [
      "v": 2, "jwk": ["kty": "OKP", "crv": "Ed25519", "x": x], "e": base64urlEncoded(mine.publicKey.rawRepresentation),
      "proof": base64urlEncoded(s.proof("responder")), "sig": base64urlEncoded(sig)
    ]
    let reply = try! JSONSerialization.data(withJSONObject: ["session": s.sessionId, "accept": accept])
    return .answer(200, ["content-type": "application/json"], reply)
  }

  private func up(_ body: Data) {
    lock.withLock {
      guard let session, let parsed = Seal2.records(body) else { return }
      for (seq, box) in parsed.records where !opened.contains(seq) {
        opened.insert(seq)
        guard let plain = session.open(seq: seq, box: box), let frame = Seal2.decode(plain) else { continue }
        switch frame {
        case let .open(stream, _, fields):
          paths[stream] = fields[":path"] ?? ""
        case let .end(stream):
          asked.append(paths[stream] ?? "")
          for reply in [Seal2.Frame.head(stream: stream, status: 200, fields: ["content-type": "application/json"]), .data(stream: stream, bytes: answer), .end(stream: stream)] {
            let sealed = try! session.seal(Seal2.encode(reply))
            queued.append(Seal2.wire(seq: sealed.seq, box: sealed.box))
          }
        default:
          break
        }
      }
    }
  }
}

/** The account's relay keeper, as the watch holds it: the session the registry relay reads. */
private struct AccountPass: RelayPass {
  let host: String
  var port: Int? { nil }
  func token() async -> String { accountSession }
  func newer(than token: String) async -> String? { nil }
}

private let accountSession = "account-session-never-for-a-node"

/** One test's registry, node and Mac, on hosts of its own. */
private final class Rig: @unchecked Sendable {
  let machine = UUID().uuidString.lowercased()
  let registryHost: String
  let nodeHost: String
  let mac = TestMac()
  let clock: TestClock
  let nodes: Bool
  let http: URLSession
  let passes: CallerPasses
  let book: RelayNodeBook
  private let lock = NSLock()
  private var mints = 0
  /** What the node says, ahead of the Mac's own answers: one entry per request, then the Mac. */
  private var nodeScript: [WireReply] = []
  private var passScript: [WireReply] = []

  var node: RelayNode { RelayNode(id: "n1", origin: "https://\(nodeHost)") }
  var base: URL { URL(string: "https://\(registryHost)/api/m/\(machine)")! }
  var minted: Int { lock.withLock { mints } }

  init(nodes: Bool = true) {
    let tag = UUID().uuidString.prefix(8).lowercased()
    registryHost = "reg-\(tag).test"
    nodeHost = "node-\(tag).test"
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [WireProtocol.self]
    http = URLSession(configuration: config)
    let registry = HTTPRegistryAPI(origin: URL(string: "https://\(registryHost)")!, session: http)
    let clock = TestClock()
    self.clock = clock
    self.nodes = nodes
    passes = CallerPasses(ask: { node in try await registry.relayPass(token: accountSession, node: node) }, now: clock.now)
    book = RelayNodeBook(passes: passes, now: clock.now)
    let prefix = "/api/m/\(machine)"
    // Held strongly: a request still in flight after the test must find its rig, not a freed one.
    Wire.shared.on(registryHost) { seen in
      if seen.path == "/v2/me/relay-pass" { return self.mint(seen) }
      guard seen.path.hasPrefix(prefix) else { return .json(404, #"{"error":"nope"}"#) }
      return self.mac.handle(String(seen.path.dropFirst(prefix.count)), seen.body)
    }
    Wire.shared.on(nodeHost) { seen in
      if let scripted: WireReply = self.lock.withLock({ self.nodeScript.isEmpty ? nil : self.nodeScript.removeFirst() }) { return scripted }
      guard seen.path.hasPrefix(prefix) else { return .json(404, #"{"error":"not_found"}"#) }
      return self.mac.handle(String(seen.path.dropFirst(prefix.count)), seen.body)
    }
  }

  /** The registry's row for the machine: its node, when this rig has one. */
  func ready() async {
    guard nodes else { return }
    await book.note([WatchMachine(id: machine, name: "Mac", online: true, workspaces: [], nodes: [node])])
  }

  func scriptNode(_ replies: [WireReply]) {
    lock.withLock { nodeScript = replies }
  }

  func scriptPasses(_ replies: [WireReply]) {
    lock.withLock { passScript = replies }
  }

  private func mint(_ seen: Seen) -> WireReply {
    if let scripted: WireReply = lock.withLock({ passScript.isEmpty ? nil : passScript.removeFirst() }) { return scripted }
    guard seen.header("authorization") == "Bearer \(accountSession)",
      let said = try? JSONSerialization.jsonObject(with: seen.body) as? [String: Any],
      said["node"] as? String == "n1", said["role"] as? String == "caller"
    else { return .json(400, #"{"error":"bad"}"#) }
    let count = lock.withLock {
      mints += 1
      return mints
    }
    let pass = callerPass(node: "n1", iat: Date().timeIntervalSince1970 * 1000, tag: "pass\(count)")
    return .answer(201, ["content-type": "application/json"], passReply(node: "n1", origin: node.origin, pass: pass))
  }

  func sealer() -> WatchSealer {
    WatchSealer(peer: mac.peer, device: WatchDevice(), relay: AccountPass(host: registryHost), pinned: false, http: http, nodes: book)
  }

  func cards(_ sealer: WatchSealer) async throws -> (Data, HTTPURLResponse)? {
    try await sealer.exchange(base: base, method: "GET", path: "/api/watch/cards", headers: ["authorization": "Bearer mac-token"], body: nil, timeout: 10)
  }

  var nodeHits: [Seen] { Wire.shared.hits(nodeHost) }
  var registryHits: [Seen] { Wire.shared.hits(registryHost) }
  var registrySeal: [Seen] { registryHits.filter { $0.path.contains("/~seal/") } }
}

@Suite("the sealed road through a relay node")
struct RelayNodeLineTests {
  @Test("a whole session rides the node: hello, finish, up and down, each with the caller pass and never the account session")
  func onTheNode() async throws {
    let rig = Rig()
    await rig.ready()
    let sealer = rig.sealer()
    let answer = try await rig.cards(sealer)
    await sealer.close()
    #expect(answer?.1.statusCode == 200)
    #expect(answer?.0 == rig.mac.answer)
    #expect(rig.mac.requests == ["/api/watch/cards"])
    let routes = Set(rig.nodeHits.map { String($0.path.split(separator: "?")[0]) })
    #expect(routes.isSuperset(of: ["/api/m/\(rig.machine)/~seal/hello", "/api/m/\(rig.machine)/~seal/finish", "/api/m/\(rig.machine)/~seal/up", "/api/m/\(rig.machine)/~seal/down"]))
    for hit in rig.nodeHits {
      #expect(hit.header("x-cookrew-session")?.hasSuffix(".pass1") == true)
      #expect(hit.header("authorization") == nil)
      #expect(hit.header("cookie") == nil)
      #expect(!hit.headers.values.contains { $0.contains(accountSession) })
      #expect(!String(decoding: hit.body, as: UTF8.self).contains(accountSession))
    }
    // The registry was asked for the pass and carried nothing of the session.
    #expect(rig.registrySeal.isEmpty)
    #expect(rig.registryHits.map(\.path) == ["/v2/me/relay-pass"])
    #expect(await rig.book.node(for: rig.machine) == rig.node)
  }

  @Test("a machine whose row names no node is sealed through the registry, as before")
  func noNode() async throws {
    let rig = Rig(nodes: false)
    let sealer = rig.sealer()
    let answer = try await rig.cards(sealer)
    await sealer.close()
    #expect(answer?.1.statusCode == 200)
    #expect(rig.nodeHits.isEmpty)
    #expect(rig.minted == 0)
    #expect(rig.registrySeal.allSatisfy { $0.header("x-cookrew-session") == accountSession })
  }

  @Test("the node failing the hello sends it once to the registry, and the node sits out a minute for this machine", arguments: [
    "503 no_link", "502", "500", "403 sealed-only", "403 bad_origin", "404 not_found", "no answer", "redirect"
  ])
  func fallsBack(_ how: String) async throws {
    let rig = Rig()
    await rig.ready()
    let reply: WireReply = switch how {
    case "503 no_link": .json(503, #"{"error":"no_link"}"#)
    case "502": .json(502, #"{"error":"bad_gateway"}"#)
    case "500": .answer(500, [:], Data())
    case "403 sealed-only": .json(403, #"{"error":"sealed-only"}"#)
    case "403 bad_origin": .json(403, #"{"error":"bad_origin"}"#)
    case "404 not_found": .json(404, #"{"error":"not_found"}"#)
    case "redirect": .answer(302, ["location": "https://\(rig.registryHost)/api/m/\(rig.machine)/~seal/hello"], Data())
    default: .fail(.cannotConnectToHost)
    }
    rig.scriptNode([reply])
    let sealer = rig.sealer()
    let answer = try await rig.cards(sealer)
    await sealer.close()
    #expect(answer?.1.statusCode == 200)
    #expect(rig.nodeHits.count == 1)
    #expect(rig.registrySeal.filter { $0.path.hasSuffix("/~seal/hello") }.count == 1)
    #expect(rig.registrySeal.allSatisfy { $0.header("x-cookrew-session") == accountSession })
    #expect(await rig.book.node(for: rig.machine) == nil)
    rig.clock.advance(61_000)
    #expect(await rig.book.node(for: rig.machine) == rig.node)
  }

  @Test("a node 404 lets the pass go: it may predate this machine joining the account")
  func notFoundDropsThePass() async throws {
    let rig = Rig()
    await rig.ready()
    rig.scriptNode([.json(404, #"{"error":"not_found"}"#)])
    let sealer = rig.sealer()
    _ = try await rig.cards(sealer)
    await sealer.close()
    rig.clock.advance(61_000)
    let again = rig.sealer()
    _ = try await rig.cards(again)
    await again.close()
    #expect(rig.minted == 2)
  }

  @Test("a node 401 gets one new pass, and the session stays on the node when that one is taken")
  func reMinted() async throws {
    let rig = Rig()
    await rig.ready()
    rig.scriptNode([.json(401, #"{"error":"unauthenticated"}"#)])
    let sealer = rig.sealer()
    let answer = try await rig.cards(sealer)
    await sealer.close()
    #expect(answer?.1.statusCode == 200)
    #expect(rig.minted == 2)
    #expect(rig.registrySeal.isEmpty)
    #expect(rig.nodeHits.first?.header("x-cookrew-session")?.hasSuffix(".pass1") == true)
    #expect(rig.nodeHits.dropFirst().allSatisfy { $0.header("x-cookrew-session")?.hasSuffix(".pass2") == true })
  }

  @Test("a node that refuses the new pass too sends the session to the registry")
  func refusedTwice() async throws {
    let rig = Rig()
    await rig.ready()
    rig.scriptNode([.json(401, #"{"error":"unauthenticated"}"#), .json(401, #"{"error":"unauthenticated"}"#)])
    let sealer = rig.sealer()
    let answer = try await rig.cards(sealer)
    await sealer.close()
    #expect(answer?.1.statusCode == 200)
    #expect(rig.minted == 2)
    #expect(rig.nodeHits.count == 2)
    #expect(rig.registrySeal.filter { $0.path.hasSuffix("/~seal/hello") }.count == 1)
    #expect(await rig.book.node(for: rig.machine) == nil)
  }

  @Test("no pass to be had: the registry, and the node is not held against the machine")
  func noPass() async throws {
    let rig = Rig()
    await rig.ready()
    rig.scriptPasses([.answer(429, ["retry-after": "30"], Data())])
    let sealer = rig.sealer()
    let answer = try await rig.cards(sealer)
    await sealer.close()
    #expect(answer?.1.statusCode == 200)
    #expect(rig.nodeHits.isEmpty)
    #expect(rig.registrySeal.filter { $0.path.hasSuffix("/~seal/hello") }.count == 1)
    #expect(await rig.book.node(for: rig.machine) == rig.node)
  }

  @Test("the Mac's own refusal carried by the node is the Mac's word: no second hello at the registry")
  func macRefusal() async throws {
    let rig = Rig()
    await rig.ready()
    rig.scriptNode([.json(403, #"{"error":"not-let-in"}"#)])
    let sealer = rig.sealer()
    let answer = try await rig.cards(sealer)
    await sealer.close()
    #expect(answer == nil)
    #expect(rig.registrySeal.isEmpty)
    #expect(await rig.book.node(for: rig.machine) == rig.node)
  }

  @Test("plain requests are unchanged: before the seal they go to the registry relay with the session, never to a node")
  func plainUnchanged() async throws {
    let rig = Rig()
    await rig.ready()
    rig.scriptNode([.json(403, #"{"error":"not-let-in"}"#)])
    let api = HTTPWatchAPI(bases: [rig.base], token: "mac-token", session: rig.http, relay: AccountPass(host: rig.registryHost), sealer: rig.sealer())
    // The registry hands the plain call to the Mac stand-in, which answers it as a sealed-only Mac would.
    await #expect(throws: WatchError.sealedOnly) { _ = try await api.cards(tag: nil) }
    #expect(rig.nodeHits.allSatisfy { $0.path.contains("/~seal/") })
    let plain = rig.registryHits.filter { $0.path.hasPrefix("/api/m/\(rig.machine)/api/watch/cards") }
    #expect(plain.count == 1)
    #expect(plain.first?.header("x-cookrew-session") == accountSession)
  }
}
