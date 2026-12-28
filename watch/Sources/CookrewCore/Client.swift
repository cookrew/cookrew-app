import Foundation

public enum WatchError: Error, Equatable, Sendable {
  /** The Mac does not know this watch any more. */
  case unpaired
  /** The Mac said no, in words. */
  case refused(String)
  /** No way to the Mac just now. */
  case unreachable
  /** The relay will not have this session any more, and it could not be renewed. */
  case signedOut
  /**
   * The Mac answers nothing in the clear on the relay ("Relay: sealed only", main/seal-marks.ts), and this
   * watch is not sealed with it yet: its words are not confirmed there, or it was paired with no key to seal with.
   */
  case sealedOnly
}

/** The Mac's word for a plain request it refuses on the relay line (main/seal-marks.ts · SEALED_ONLY_ERROR). */
let sealedOnlyError = "sealed-only"

/** A 403 in the Mac's sealed-only words. */
func isSealedOnly(_ data: Data, _ http: HTTPURLResponse) -> Bool {
  http.statusCode == 403 && (try? JSONDecoder().decode(Refusal.self, from: data))?.error == sealedOnlyError
}

/** Which road the cards last came down. */
public enum WatchLine: Equatable, Sendable {
  case direct
  case relay
}

public enum Fresh<Value: Sendable>: Sendable {
  case same
  case new(Value, tag: String?)
}

/** Everything the app asks of a Mac. */
public protocol WatchAPI: Sendable {
  func cards(tag: String?) async throws -> Fresh<CardsReply>
  func cards(tag: String?, workspace: String?) async throws -> Fresh<CardsReply>
  func send(_ text: String, to id: String) async throws
  func answer(_ act: MenuAct, menu: String, to id: String) async throws
  func stop(_ id: String) async throws
  func seen(_ id: String) async throws
  func newAgent(_ text: String) async throws
  /** A new agent in this workspace, as a phone seated in it makes one; nil is the Mac's own. */
  func newAgent(_ text: String, in workspace: String?) async throws
  func frame(_ id: String, width: Int, tag: String?) async throws -> Fresh<Data>
  /** A thumbnail's picture: what the Mac already has, starting no browser. */
  func peek(_ id: String, width: Int, tag: String?) async throws -> Fresh<Data>
  func input(_ input: BrowserInput, to id: String) async throws
  func note(_ id: String) async throws -> NoteBody
  /** Tell the Mac to end this watch's token. */
  func unpair() async throws
  var line: WatchLine { get }
  /** This watch holds the Mac's key and can seal with it once the owner confirms the words there. */
  var seals: Bool { get }
}

public extension WatchAPI {
  var line: WatchLine { .direct }
  var seals: Bool { false }

  func newAgent(_ text: String, in workspace: String?) async throws {
    try await newAgent(text)
  }

  func peek(_ id: String, width: Int, tag: String?) async throws -> Fresh<Data> { .same }

  /** One workspace's cards. A Mac that cannot scope sends every card, and the store keeps the ones asked for. */
  func cards(tag: String?, workspace: String?) async throws -> Fresh<CardsReply> {
    try await cards(tag: tag)
  }
}

/** The request cannot have reached the Mac: nothing was connected. */
func neverLeft(_ error: Error) -> Bool {
  guard let code = (error as? URLError)?.code else { return false }
  return [.cannotFindHost, .cannotConnectToHost, .dnsLookupFailed, .notConnectedToInternet, .appTransportSecurityRequiresSecureConnection, .secureConnectionFailed, .serverCertificateUntrusted, .serverCertificateHasBadDate, .serverCertificateNotYetValid, .serverCertificateHasUnknownRoot].contains(code)
}

/** The refusal's words, when the Mac sent some. */
private struct Refusal: Decodable {
  let error: String?
  let reason: String?
}

/** The one pairing call: no token yet, one address. */
public func claimWatch(base: URL, code: String, device: WatchDevice? = nil, session: URLSession = .shared) async throws -> ClaimReply {
  var request = URLRequest(url: base.appending(path: "api/watch/claim"), timeoutInterval: 12)
  request.httpMethod = "POST"
  request.setValue("application/json", forHTTPHeaderField: "content-type")
  let key = ClaimKey()
  request.httpBody = try JSONSerialization.data(withJSONObject: key.body(code: code, device: device))
  let (data, response): (Data, URLResponse)
  do {
    (data, response) = try await session.data(for: request)
  } catch {
    throw WatchError.unreachable
  }
  guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
    let reason = (try? JSONDecoder().decode(Refusal.self, from: data))?.reason
    throw WatchError.refused(reason ?? "wrong")
  }
  return try key.reply(data)
}

/** How long a road that proved itself is believed: a watch changes networks without a word. */
private let helloSeconds: TimeInterval = 15
/** How often a watch in use asks its Mac where it is now. */
private let addressesSeconds: TimeInterval = 30 * 60
/** A home network answers at once; away from home this is what the first read waits. */
private let helloPatience: TimeInterval = 3
/** A proof is a few dozen bytes. */
private let helloMaxBytes = 512
/** With the Mac's addresses in it, a few hundred more. */
private let addressesMaxBytes = 8 * 1024

/** The token goes to the road it was proved on or nowhere, so nothing here follows a redirect. */
final class NoRedirects: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}

let noRedirects = NoRedirects()

/** The work's answer, or nil at the deadline. A request's own timeout is only an idle timer. */
func within<Value: Sendable>(_ seconds: TimeInterval, _ work: @escaping @Sendable () async -> Value?) async -> Value? {
  await withTaskGroup(of: Value?.self) { group in
    group.addTask { await work() }
    group.addTask {
      try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
      return nil
    }
    let first = await group.next() ?? nil
    group.cancelAll()
    return first
  }
}

/** The Mac over HTTP: the base that last answered, then the others in order. */
public final class HTTPWatchAPI: WatchAPI, @unchecked Sendable {
  private var heldBases: [URL]
  /** The roads to the Mac now: the pairing's, until the Mac named others (refreshAddresses). */
  private var bases: [URL] {
    lock.lock()
    defer { lock.unlock() }
    return heldBases
  }
  private var heldToken: String
  /** The token now held: the claim's, until the sealed session traded it for one nobody saw. */
  private var token: String {
    lock.lock()
    defer { lock.unlock() }
    return heldToken
  }
  /** Traded already, for this machine (kept in the shelf), so not again. */
  private var rekeyed: Bool
  private var rekeying: Task<Void, Never>?
  private let onToken: (@Sendable (_ token: String, _ addressKey: String?) -> Void)?
  /** The address key the vault holds now (Session.swift · openAddresses). */
  private let addressKey: (@Sendable () -> String?)?
  /** A watch that traded its token before there was an address key asks once more in a run, for one. */
  private var askedForKey = false
  /** What the vault holds now: another instance (the background refresh) may have traded the token since. */
  private let latest: (@Sendable () -> (token: String, rekeyed: Bool)?)?
  /** The vault's token as this instance last read it: only a change since then is taken up, never a step back. */
  private var lastVaultToken: String?
  private let session: URLSession
  private let relay: RelayPass?
  private let lock = NSLock()
  /** The road that answered last; none yet, the first. */
  private var sticky: URL?
  /** Told where the Mac says it is now; answers the roads to use from then on. */
  private let onAddresses: (@Sendable ([Base]) -> [URL])?
  /** When the Mac was last asked where it is, and on which road. */
  private var addressesAsked: (at: Date, on: URL)?
  private var proven: [URL: Date] = [:]
  /** How far the Mac's clock is ahead of this one, by its last proof (milliseconds). */
  private var clockAhead: Int64 = 0

  private let sealer: WatchSealer?
  /** It holds the Mac's key: a sealed-only Mac lets it in once the owner confirms the words there. */
  public var seals: Bool { sealer != nil }

  public init(
    bases: [URL],
    token: String,
    session: URLSession = .shared,
    relay: RelayPass? = nil,
    sealer: WatchSealer? = nil,
    rekeyed: Bool = false,
    onToken: (@Sendable (_ token: String, _ addressKey: String?) -> Void)? = nil,
    latest: (@Sendable () -> (token: String, rekeyed: Bool)?)? = nil,
    addressKey: (@Sendable () -> String?)? = nil,
    onAddresses: (@Sendable ([Base]) -> [URL])? = nil
  ) {
    self.addressKey = addressKey
    self.onAddresses = onAddresses
    self.latest = latest
    // What this instance was made with is what the vault held then: a vault that moves after is taken up.
    self.lastVaultToken = token
    self.sealer = sealer
    self.rekeyed = rekeyed
    self.onToken = onToken
    self.heldBases = bases
    self.heldToken = token
    self.session = session
    self.relay = relay
  }

  private func onRelay(_ url: URL) -> Bool {
    relay != nil && url.host() == relay?.host && url.port == relay?.port
  }

  public var line: WatchLine {
    lock.lock()
    defer { lock.unlock() }
    return (sticky ?? heldBases.first).map(onRelay) == true ? .relay : .direct
  }

  private func order() -> [URL] {
    lock.lock()
    defer { lock.unlock() }
    guard let sticky, heldBases.contains(sticky) else { return heldBases }
    return [sticky] + heldBases.filter { $0 != sticky }
  }

  private func stick(_ base: URL) {
    lock.lock()
    sticky = base
    let due = onAddresses != nil && (addressesAsked.map { $0.on != base || Date().timeIntervalSince($0.at) > addressesSeconds } ?? true)
    if due { addressesAsked = (Date(), base) }
    lock.unlock()
    if due { Task { await self.refreshAddresses(on: base) } }
  }

  /**
   * WHERE THE MAC IS NOW, asked of the Mac itself. The pairing kept the addresses of that day: a router that
   * hands out another one left every direct road dead for good, and the watch on the relay, or on nothing.
   * Asked on the first answer, on a road's first answer after another's, and every half hour of use, without the
   * token. The list is believed only as the Mac's own (openAddresses), whoever carried it here and whatever that
   * machine has been sent: any other answer changes nothing.
   */
  private func refreshAddresses(on base: URL) async {
    let nonce = freshNonce()
    struct Said: Decodable {
      let addresses: String?
    }
    guard let body = await addressesBody(base, "/api/watch/hello?n=\(nonce)&addresses=1"), let said = try? JSONDecoder().decode(Said.self, from: body),
      let named = openAddresses(said.addresses, addressKey: addressKey?(), nonce: nonce), let roads = onAddresses?(named), !roads.isEmpty
    else { return }
    lock.lock()
    heldBases = roads
    lock.unlock()
  }

  /** The hello's answer on this road, asked with no token: sealed on a sealed relay road, never past it in the clear. */
  private func addressesBody(_ base: URL, _ path: String) async -> Data? {
    guard var ask = URL(string: base.absoluteString + path).map({ URLRequest(url: $0, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10) }) else { return nil }
    guard onRelay(base) else { return await hello(ask, atMost: addressesMaxBytes) }
    if let sealer {
      guard let sealed = try? await sealer.exchange(base: base, method: "GET", path: path, headers: [:], body: nil, timeout: 10) else {
        if await sealer.isPinned { return nil }
        return await relayHello(&ask)
      }
      return sealed.1.statusCode == 200 ? sealed.0 : nil
    }
    return await relayHello(&ask)
  }

  private func relayHello(_ ask: inout URLRequest) async -> Data? {
    ask.httpShouldHandleCookies = false
    ask.setValue(await relay?.token(), forHTTPHeaderField: relaySessionHeader)
    return await hello(ask, atMost: addressesMaxBytes)
  }

  /** One road, one try. The relay wants the session as well as the Mac's token. */
  private func request(_ url: URL, _ method: String, payload: Data?, tag: String?, relaySession: String?) -> URLRequest {
    let read = method == "GET"
    // A write can wake an agent, and that takes a while. A read on the home
    // network is quick or it is not there: away from home it must not hold up the relay.
    let patience: TimeInterval = read ? (isPrivateHost(url.host() ?? "") ? 4 : 10) : 30
    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: patience)
    request.httpMethod = method
    // Through the relay it goes with the session, over TLS. A direct road never sees it.
    if onRelay(url) {
      request.setValue("Bearer \(token)", forHTTPHeaderField: "authorization")
    } else {
      request.setValue(signature(url, method, payload), forHTTPHeaderField: watchSignedHeader)
    }
    if let tag { request.setValue(tag, forHTTPHeaderField: "if-none-match") }
    if let payload {
      request.setValue("application/json", forHTTPHeaderField: "content-type")
      request.httpBody = payload
    }
    if let relaySession {
      request.httpShouldHandleCookies = false
      request.setValue(relaySession, forHTTPHeaderField: relaySessionHeader)
    }
    return request
  }

  private func signature(_ url: URL, _ method: String, _ payload: Data?) -> String {
    let parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
    let target = (parts?.percentEncodedPath ?? "") + (parts?.percentEncodedQuery.map { "?" + $0 } ?? "")
    lock.lock()
    let ahead = clockAhead
    lock.unlock()
    return requestSignature(
      token: token, method: method, target: target, host: (url.host() ?? "").lowercased(),
      milliseconds: Int64(Date().timeIntervalSince1970 * 1000) + ahead, nonce: freshNonce(), body: payload ?? Data())
  }

  private func exchange(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)? {
    let (data, response) = try await session.data(for: request, delegate: noRedirects)
    return (response as? HTTPURLResponse).map { (data, $0) }
  }

  /** The body of a hello, inside its deadline: a slow or endless answer is no answer. */
  private func hello(_ ask: URLRequest, atMost limit: Int = helloMaxBytes) async -> Data? {
    let session = self.session
    return await within(helloPatience) {
      guard let (bytes, response) = try? await session.bytes(for: ask, delegate: noRedirects),
        (response as? HTTPURLResponse)?.statusCode == 200
      else { return nil }
      var body = Data()
      do {
        for try await byte in bytes {
          body.append(byte)
          if body.count > limit { return nil }
        }
      } catch {
        return nil
      }
      return body
    }
  }

  /** The relay's own refusal of the session, not the Mac's of this watch. */
  private func sessionRefused(_ answer: (Data, HTTPURLResponse)) -> Bool {
    answer.1.statusCode == 401 && (try? JSONDecoder().decode(Refusal.self, from: answer.0))?.error == "unauthenticated"
  }

  private func provenAt(_ base: URL) -> Date? {
    lock.lock()
    defer { lock.unlock() }
    return proven[base]
  }

  private func setProven(_ base: URL, _ at: Date?) {
    lock.lock()
    proven[base] = at
    lock.unlock()
  }

  /**
   * May the token go to this road? An address is the Mac's until its router gives it another, and on the next
   * network it is anyone's. So every direct road is asked for its proof first, from the pairing on, sending
   * nothing, and only the Mac holding this token can give it. That also means anything such a road says
   * afterwards is the Mac's own word, a 401 included. A name with a certificate is asked like the rest: the
   * certificate says whose name it is, not that it is this Mac. The relay is asked for none: it is no address of
   * the Mac's, and has the account's session to go by.
   */
  private func mayUse(_ base: URL) async -> Bool {
    guard !onRelay(base) else { return true }
    return await proves(base)
  }

  private func freshNonce() -> String { base64urlEncoded(Data((0..<24).map { _ in UInt8.random(in: 0...255) })) }

  /**
   * The machine at this address is the Mac, and showed it without being sent the token. An older Mac's proof does not
   * say that it takes signed requests, and is not taken: somebody in between could answer with it to be sent the
   * token. Such a Mac is reached by the relay until it updates.
   */
  private func proves(_ base: URL) async -> Bool {
    if let at = provenAt(base), Date().timeIntervalSince(at) < helloSeconds { return true }
    let nonce = freshNonce()
    let host = (base.host() ?? "").lowercased()
    var url = base.appending(path: "api/watch/hello")
    url.append(queryItems: [URLQueryItem(name: "n", value: nonce), URLQueryItem(name: "at", value: host), URLQueryItem(name: "signs", value: "1")])
    let ask = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: helloPatience)
    struct Hello: Decodable {
      let proofNow: String
      let now: Int64
    }
    guard let body = await hello(ask),
      let answer = try? JSONDecoder().decode(Hello.self, from: body),
      answer.proofNow == helloProof(token: token, nonce: nonce, host: host, now: answer.now)
    else {
      setProven(base, nil)
      return false
    }
    lock.lock()
    clockAhead = answer.now - Int64(Date().timeIntervalSince1970 * 1000)
    lock.unlock()
    setProven(base, Date())
    return true
  }

  /**
   * A read tries every way there. A write moves on only when it never left: a
   * timed-out POST may still be at work on the Mac, and sent again down the next
   * road it would say the words twice, stop twice, or make two agents. A 503
   * from the relay never reached the Mac, so even a write moves on from it; a
   * 502 or 504 may have, so a write stops there.
   */
  /**
   * THE CLAIM'S TOKEN, TRADED ONCE (main/watch-routes.ts · handleWatchRekey). It crossed the network in the
   * clear when the watch was paired, so the first time this watch's relay road is sealed, it asks inside that
   * session for a new one and drops the old. Every call waits for the trade, so none goes out on a token that
   * is about to stop working. Not let in sealed yet: nothing is traded, and it is asked again later.
   *
   * SWIFT 6 NOTE (Relay round 4, E; documented, not changed): `lock.lock()` / `lock.unlock()` here and in
   * `rekey` are called from async functions. Under this package's Swift 5 language mode that is a warning
   * ("unavailable from asynchronous contexts"); in Swift 6 language mode it is an error. It is sound today
   * because no critical section holds an `await`: each lock/unlock pair runs to its end on one thread. The
   * Swift 6 move is `lock.withLock { ... }` for each section (or the state into an actor), with no `await`
   * inside, before the package's language mode goes to 6.
   */
  private func tradeToken() async {
    // One token for the whole watch: a newer one in the vault (traded by another instance) is taken up first.
    if let kept = latest?() {
      lock.lock()
      // Only a vault that moved since this instance last looked, and never during this instance's own trade:
      // its new token reaches the vault a moment after it is held here, and reading in between would step back.
      if rekeying == nil, let seen = lastVaultToken, kept.token != seen, kept.token != heldToken {
        heldToken = kept.token
        rekeyed = kept.rekeyed
      }
      lastVaultToken = kept.token
      lock.unlock()
    }
    guard let sealer, await sealer.isPinned else { return }
    let running: Task<Void, Never> = {
      lock.lock()
      defer { lock.unlock() }
      if let rekeying { return rekeying }
      if rekeyed {
        if onAddresses == nil || askedForKey || addressKey?() != nil { return Task {} }
        askedForKey = true
      }
      let task = Task { await self.rekey(sealer) }
      rekeying = task
      return task
    }()
    await running.value
  }

  private func rekey(_ sealer: WatchSealer) async {
    defer {
      lock.lock()
      rekeying = nil
      lock.unlock()
    }
    guard let base = bases.first(where: onRelay),
      let answer = try? await sealer.exchange(base: base, method: "POST", path: "/api/watch/rekey", headers: ["authorization": "Bearer \(token)", "content-type": "application/json"], body: Data("{}".utf8)),
      answer.1.statusCode == 200,
      let said = try? JSONSerialization.jsonObject(with: answer.0) as? [String: Any],
      let fresh = said["token"] as? String, fresh.count >= 16
    else { return }
    // Into the vault first, then held here: another instance that reads the vault never sees it behind this one.
    onToken?(fresh, said["addressKey"] as? String)
    lock.lock()
    heldToken = fresh
    lastVaultToken = fresh
    rekeyed = true
    lock.unlock()
  }

  private func call(_ method: String, _ path: String, query: [URLQueryItem] = [], body: [String: Any]? = nil, tag: String? = nil) async throws -> (Data, HTTPURLResponse) {
    guard !bases.isEmpty else { throw WatchError.unreachable }
    await tradeToken()
    let payload = try body.map { try JSONSerialization.data(withJSONObject: $0) }
    let read = method == "GET"
    var signedOut = false
    // Whichever road this takes: a watch that stays home must not outlive its session.
    if let relay { Task { _ = await relay.token() } }
    for base in order() {
      guard await mayUse(base) else { continue }
      var url = base.appending(path: path)
      if !query.isEmpty { url.append(queryItems: query) }
      let relayed = onRelay(url)
      do {
        // The relay road, sealed once the Mac lets this watch in (WatchSeal.swift); nil is the old way.
        if relayed, let sealer {
          var headers = ["authorization": "Bearer \(token)"]
          if let tag { headers["if-none-match"] = tag }
          if payload != nil { headers["content-type"] = "application/json" }
          let inner = "/\(path)" + (query.isEmpty ? "" : "?" + (url.query(percentEncoded: true) ?? ""))
          let answer: (Data, HTTPURLResponse)?
          do {
            answer = try await sealer.exchange(base: base, method: method, path: inner, headers: headers, body: payload, timeout: read ? 10 : 30)
          } catch is SealRoadClosed {
            // The session never opened, so nothing reached the Mac: the next road (home), a write's too.
            continue
          } catch {
            // The sealed relay road failed mid-call: a read tries the next road; a write may have reached the
            // Mac and stops. Never the plain relay on this same road.
            if read { continue }
            throw WatchError.unreachable
          }
          if let answer {
            stick(base)
            return answer
          }
        }
        let relaySession = relayed ? await relay?.token() : nil
        guard var answer = try await exchange(request(url, method, payload: payload, tag: tag, relaySession: relaySession)) else { continue }
        if let relaySession, sessionRefused(answer) {
          // Nothing reached the Mac, so even a write may go again, on a token
          // that has replaced this one. With none, the session is over.
          guard let next = await relay?.newer(than: relaySession),
            let again = try await exchange(request(url, method, payload: payload, tag: tag, relaySession: next)),
            !sessionRefused(again)
          else {
            signedOut = true
            continue
          }
          answer = again
        }
        // A Mac that forgot this watch cannot prove itself on this road, and could
        // not say so here. So a 401 is the road gone, whoever is on it now; if the
        // watch really was forgotten the relay says that in the Mac's own words.
        if !relayed, answer.1.statusCode == 401 {
          setProven(base, nil)
          continue
        }
        if relayed {
          // Refused in the clear by a Mac that is sealed only: the owner may be confirming the words right now,
          // so the sealed road is tried again soon, not after its long wait (WatchSealer · soon).
          if let sealer, isSealedOnly(answer.0, answer.1) { await sealer.soon() }
          if answer.1.statusCode == 503 { continue }
          if answer.1.statusCode == 502 || answer.1.statusCode == 504 {
            if read { continue }
            throw WatchError.unreachable
          }
        }
        stick(base)
        return answer
      } catch let error as WatchError {
        throw error
      } catch {
        setProven(base, nil)
        if read || neverLeft(error) { continue }
        throw WatchError.unreachable
      }
    }
    throw signedOut ? WatchError.signedOut : WatchError.unreachable
  }

  private func checked(_ data: Data, _ http: HTTPURLResponse) throws {
    if http.statusCode == 401 { throw WatchError.unpaired }
    if isSealedOnly(data, http) { throw WatchError.sealedOnly }
    guard (200..<300).contains(http.statusCode) else {
      let words = (try? JSONDecoder().decode(Refusal.self, from: data))
      throw WatchError.refused(words?.error ?? words?.reason ?? "The computer said no.")
    }
  }

  private func post(_ path: String, _ body: [String: Any] = [:]) async throws {
    let (data, http) = try await call("POST", path, body: body)
    try checked(data, http)
  }

  public func cards(tag: String?) async throws -> Fresh<CardsReply> {
    try await cards(tag: tag, workspace: nil)
  }

  public func cards(tag: String?, workspace: String?) async throws -> Fresh<CardsReply> {
    let query = workspace.map { [URLQueryItem(name: "workspace", value: $0)] } ?? []
    let (data, http) = try await call("GET", "api/watch/cards", query: query, tag: tag)
    if http.statusCode == 304 { return .same }
    try checked(data, http)
    return .new(try JSONDecoder().decode(CardsReply.self, from: data), tag: http.value(forHTTPHeaderField: "etag"))
  }

  public func send(_ text: String, to id: String) async throws {
    try await post("api/terminal/\(id)/input", ["text": text])
  }

  public func answer(_ act: MenuAct, menu: String, to id: String) async throws {
    let (data, http) = try await call("POST", "api/terminal/\(id)/menu", body: ["menu": menu, "act": act.json])
    try checked(data, http)
    // The Mac checks the answer against the screen: 200 can still be a no.
    struct Result: Decodable {
      let ok: Bool
      let reason: String?
    }
    if let result = try? JSONDecoder().decode(Result.self, from: data), !result.ok {
      throw WatchError.refused(result.reason ?? "refused")
    }
  }

  public func stop(_ id: String) async throws {
    try await post("api/watch/card/\(id)/stop")
  }

  public func seen(_ id: String) async throws {
    try await post("api/terminal/\(id)/seen")
  }

  public func newAgent(_ text: String) async throws {
    try await newAgent(text, in: nil)
  }

  public func newAgent(_ text: String, in workspace: String?) async throws {
    // The seat is the phone's own word for it (mobile-api.ts · deviceSeat): this request's focus, nothing moved on the Mac.
    let seat = workspace.map { [URLQueryItem(name: "seat", value: $0)] } ?? []
    let (data, http) = try await call("POST", "api/watch/new", query: seat, body: ["text": text])
    try checked(data, http)
  }

  public func frame(_ id: String, width: Int, tag: String?) async throws -> Fresh<Data> {
    try await picture(id, width: width, tag: tag, peek: false)
  }

  public func peek(_ id: String, width: Int, tag: String?) async throws -> Fresh<Data> {
    try await picture(id, width: width, tag: tag, peek: true)
  }

  private func picture(_ id: String, width: Int, tag: String?, peek: Bool) async throws -> Fresh<Data> {
    var query = [URLQueryItem(name: "w", value: String(width))]
    if peek { query.append(URLQueryItem(name: "peek", value: "1")) }
    let (data, http) = try await call("GET", "api/watch/item/\(id)/frame", query: query, tag: tag)
    if http.statusCode == 304 { return .same }
    try checked(data, http)
    return .new(data, tag: http.value(forHTTPHeaderField: "etag"))
  }

  public func input(_ input: BrowserInput, to id: String) async throws {
    try await post("api/watch/item/\(id)/input", input.json)
  }

  public func unpair() async throws {
    try await post("api/watch/unpair")
  }

  public func note(_ id: String) async throws -> NoteBody {
    let (data, http) = try await call("GET", "api/watch/item/\(id)")
    try checked(data, http)
    return try JSONDecoder().decode(NoteBody.self, from: data)
  }
}
