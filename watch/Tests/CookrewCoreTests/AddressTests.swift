import Foundation
import Testing

@testable import CookrewCore

private let relay = Base(kind: "relay", url: "https://cookrew.dev/api/m/135928F2-0000-4000-8000-000000000001")
private let old = Base(kind: "lan", url: "http://192.168.2.40:8639")
private let new = Base(kind: "lan", url: "http://192.168.2.77:8639")

/** One Mac, at some of the addresses asked, that says where it is; the rest time out. */
private final class Moved: URLProtocol, @unchecked Sendable {
  nonisolated(unsafe) static var here: Set<String> = []
  nonisolated(unsafe) static var says: [Base] = []
  /** Addresses where another machine answers everything, with no proof. */
  nonisolated(unsafe) static var strangers: Set<String> = []
  nonisolated(unsafe) static var seen: [String] = []

  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func stopLoading() {}
  override func startLoading() {
    let url = request.url!
    let host = url.host() ?? ""
    Self.seen.append("\(host)\(url.path())")
    let stranger = Self.strangers.contains(host)
    guard stranger || Self.here.contains(host) else {
      client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost))
      return
    }
    var body = Data(#"{"cards":[],"activeWorkspaceId":"w"}"#.utf8)
    if url.path().hasSuffix("watch/hello") {
      let nonce = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "n" }?.value ?? ""
      body = Data(#"{"proof":"\#(stranger ? "no" : helloProof(token: "t", nonce: nonce))"}"#.utf8)
    } else if url.path().hasSuffix("watch/me") {
      let bases = try! JSONEncoder().encode(Self.says)
      body = Data(#"{"desktop":"Mac","bases":\#(String(decoding: bases, as: UTF8.self))}"#.utf8)
    }
    client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
    client?.urlProtocol(self, didLoad: body)
    client?.urlProtocolDidFinishLoading(self)
  }
}

@Suite("a Mac whose address changed", .serialized)
struct AddressTests {
  /** What the vault would keep. */
  private final class Kept: @unchecked Sendable {
    var bases: [Base]
    var told = 0
    init(_ bases: [Base]) { self.bases = bases }
  }

  init() {
    Moved.here = []
    Moved.says = []
    Moved.strangers = []
    Moved.seen = []
  }

  private func api(_ kept: Kept) -> HTTPWatchAPI {
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [Moved.self]
    return HTTPWatchAPI(
      bases: kept.bases.compactMap { URL(string: $0.url) }, token: "t", session: URLSession(configuration: config),
      onAddresses: { named, answering in
        kept.bases = basesAfterRefresh(held: kept.bases, answering: answering, named: named)
        kept.told += 1
        return kept.bases.compactMap { URL(string: $0.url) }
      }
    )
  }

  private func wait(_ done: () -> Bool) async throws {
    for _ in 0..<200 where !done() { try await Task.sleep(nanoseconds: 10_000_000) }
  }

  @Test("the watch keeps where the Mac says it is now, and goes there next, with no pairing again")
  func moves() async throws {
    let tailnet = Base(kind: "tailnet", url: "http://100.64.1.2:8639")
    let kept = Kept([old, tailnet])
    Moved.here = ["100.64.1.2", "192.168.2.77"]
    Moved.says = [new, tailnet]
    let api = api(kept)
    _ = try await api.cards(tag: nil)
    try await wait { kept.told > 0 }
    #expect(kept.bases == [new, tailnet])
    // The road it heard that on goes away: the new address carries on, in this same run.
    Moved.here = ["192.168.2.77"]
    Moved.seen = []
    _ = try await api.cards(tag: nil)
    #expect(Moved.seen.contains("192.168.2.77/api/watch/cards"))
    #expect(!Moved.seen.contains { $0.hasPrefix("192.168.2.40") })
  }

  @Test("another machine at the old address is not believed")
  func stranger() async throws {
    let kept = Kept([old])
    Moved.strangers = ["192.168.2.40"]
    Moved.says = [Base(kind: "name", url: "https://elsewhere.example")]
    _ = try await api(kept).cards(tag: nil)
    try await wait { Moved.seen.contains { $0.hasSuffix("hello") } }
    try await Task.sleep(nanoseconds: 50_000_000)
    #expect(kept.told == 0)
    #expect(!Moved.seen.contains { $0.hasSuffix("watch/me") })
  }

  @Test("it is asked once for a road that goes on answering")
  func once() async throws {
    let kept = Kept([old])
    Moved.here = ["192.168.2.40"]
    Moved.says = [old]
    let api = api(kept)
    for _ in 0..<4 { _ = try await api.cards(tag: nil) }
    try await wait { kept.told > 0 }
    _ = try await api.cards(tag: nil)
    #expect(Moved.seen.filter { $0.hasSuffix("watch/me") }.count == 1)
  }

  @Test("the list held after a refresh")
  func merged() {
    let on = URL(string: relay.url)!
    #expect(basesAfterRefresh(held: [old, relay], answering: on, named: [new]) == [new, relay])
    // The road it answered on works, whatever the Mac calls it; a name typed by hand stays too.
    let forwarded = Base(kind: "typed", url: "http://10.9.0.1:9000")
    let typed = Base(kind: "typed", url: "http://studio.local:8639")
    #expect(basesAfterRefresh(held: [forwarded, typed, old], answering: URL(string: forwarded.url)!, named: [new]) == [new, forwarded, typed])
    // Nothing said, nothing usable said, or a machine with only the relay: as it was.
    #expect(basesAfterRefresh(held: [old, relay], answering: on, named: []) == [old, relay])
    #expect(basesAfterRefresh(held: [old, relay], answering: on, named: [Base(kind: "lan", url: "http://8.8.8.8:8639")]) == [old, relay])
    #expect(basesAfterRefresh(held: [relay], answering: on, named: [new]) == [relay])
  }

  @Test("the shelf keeps the machine's key, seal and token mark when its addresses change")
  func shelf() {
    var shelf = SessionShelf()
    let key = shelf.put(WatchSession(desktop: "Mac", bases: [old], token: "t"))
    shelf.markRekeyed(key)
    shelf.readdress(key, bases: [new])
    #expect(shelf.entry(key)?.bases == [new])
    #expect(shelf.entry(key)?.sealRekeyed == true)
    #expect(shelf.active == key)
  }
}
