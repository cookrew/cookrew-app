import CryptoKit
import Foundation
import Testing

@testable import CookrewCore

/** The pairing's address key: the Mac has it and the watch, and no request carries it. */
private let theKey = "address-key-0123456789"
private let relay = Base(kind: "relay", url: "https://cookrew.dev/api/m/135928F2-0000-4000-8000-000000000001")
private let old = Base(kind: "lan", url: "http://192.168.2.40:8639")
private let new = Base(kind: "lan", url: "http://192.168.2.77:8639")

/** The Mac's list as it answers it (src/main/watch-pairing.ts · sealAddresses). */
private func sealed(_ bases: [Base], key secret: String, nonce: String) -> String {
  let key = HMAC<SHA256>.authenticationCode(for: Data("cookrew-watch-addresses/1 \(nonce)".utf8), using: SymmetricKey(data: Data(secret.utf8)))
  return base64urlEncoded(try! AES.GCM.seal(try! JSONEncoder().encode(bases), using: SymmetricKey(data: Data(key))).combined!)
}

/** The Mac's proof for the address asked at: only for one that is its own now (src/main/watch-routes.ts · handleWatchHello). */
private func macProof(_ nonce: String, at host: String?) -> String? {
  host.flatMap { Moved.here.contains($0) ? #""proofNow":"\#(helloProof(token: "t", nonce: nonce, host: $0, now: theTime))","now":\#(theTime)"# : nil }
}

private let theTime = Int64(Date().timeIntervalSince1970 * 1000)

/** The proof a Mac gives a watch from before, which names no address. */
private func oldProof(_ nonce: String) -> String {
  base64urlEncoded(Data(HMAC<SHA256>.authenticationCode(for: Data("cookrew-watch-hello/1 \(nonce)".utf8), using: SymmetricKey(data: Data("t".utf8)))))
}

/** One Mac, at some of the addresses asked, that says where it is; the rest time out. */
private final class Moved: URLProtocol, @unchecked Sendable {
  nonisolated(unsafe) static var here: Set<String> = []
  nonisolated(unsafe) static var says: [Base] = []
  /** Another machine at one address: what it answers to a hello (its nonce) and to `me`, and no proof of its own. */
  nonisolated(unsafe) static var strangers: [String: @Sendable (_ nonce: String) -> String] = [:]
  /** Every address that was sent the token itself: none, on a direct road. */
  nonisolated(unsafe) static var tokens: [String] = []
  /** Every request signed with it, by address. */
  nonisolated(unsafe) static var trusted: [String] = []
  nonisolated(unsafe) static var seen: [String] = []

  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func stopLoading() {}
  override func startLoading() {
    let url = request.url!
    let host = url.host() ?? ""
    Self.seen.append("\(host)\(url.path())\(url.query()?.contains("addresses=1") == true ? "?addresses" : "")")
    if request.value(forHTTPHeaderField: "authorization") != nil { Self.tokens.append(host) }
    if request.value(forHTTPHeaderField: watchSignedHeader) != nil { Self.trusted.append("\(url.scheme!)://\(host)") }
    let stranger = Self.strangers[host]
    guard stranger != nil || Self.here.contains(host) else {
      client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost))
      return
    }
    let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
    let nonce = query.first { $0.name == "n" }?.value ?? ""
    let at = query.first { $0.name == "at" }?.value
    var body = Data(#"{"cards":[],"activeWorkspaceId":"w"}"#.utf8)
    if let stranger, url.path().hasSuffix("watch/hello") || url.path().hasSuffix("watch/me") {
      body = Data(stranger(nonce).utf8)
    } else if url.path().hasSuffix("watch/hello") {
      let list = query.contains { $0.name == "addresses" } ? #","addresses":"\#(sealed(Self.says, key: theKey, nonce: nonce))""# : ""
      body = Data(#"{\#(macProof(nonce, at: at) ?? #""proofNow":"","now":0"#)\#(list)}"#.utf8)
    } else if url.path().hasSuffix("watch/me") {
      body = Data(#"{"desktop":"Mac","bases":\#(json(Self.says))}"#.utf8)
    }
    client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
    client?.urlProtocol(self, didLoad: body)
    client?.urlProtocolDidFinishLoading(self)
  }
}

private func json(_ bases: [Base]) -> String { String(decoding: try! JSONEncoder().encode(bases), as: UTF8.self) }

@Suite("a Mac whose address changed", .serialized)
struct AddressTests {
  /** What the vault would keep. */
  private final class Kept: @unchecked Sendable {
    var bases: [Base]
    var told = 0
    var key: String? = theKey
    init(_ bases: [Base]) { self.bases = bases }
  }

  init() {
    Moved.here = []
    Moved.says = []
    Moved.strangers = [:]
    Moved.trusted = []
    Moved.tokens = []
    Moved.seen = []
  }

  private func api(_ kept: Kept) -> HTTPWatchAPI {
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [Moved.self]
    return HTTPWatchAPI(
      bases: kept.bases.compactMap { URL(string: $0.url) }, token: "t", session: URLSession(configuration: config),
      addressKey: { kept.key },
      onAddresses: { named in
        kept.bases = basesAfterRefresh(held: kept.bases, named: named)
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

  /** Whatever a machine between the watch and the Mac's own address answers, with the Mac's true proof: nothing kept changes. */
  @Test("an answer the Mac did not make names no address", arguments: ["plain", "under the token it was sent", "under a wrong key", "for another nonce", "none"])
  func forged(_ kind: String) async throws {
    let elsewhere = [Base(kind: "name", url: "https://elsewhere.example"), Base(kind: "lan", url: "http://192.168.2.66:8639")]
    let kept = Kept([old])
    Moved.here = ["192.168.2.40"]
    Moved.strangers["192.168.2.40"] = { nonce in
      let list =
        switch kind {
        case "plain": #","addresses":\#(json(elsewhere))"#
        case "under the token it was sent": #","addresses":"\#(sealed(elsewhere, key: "t", nonce: nonce))""#
        case "under a wrong key": #","addresses":"\#(sealed(elsewhere, key: "some-other-key-012345", nonce: nonce))""#
        case "for another nonce": #","addresses":"\#(sealed(elsewhere, key: theKey, nonce: "an-older-nonce-0123"))""#
        default: ""
        }
      return #"{"proof":"\#(oldProof(nonce))",\#(macProof(nonce, at: "192.168.2.40")!),"desktop":"Mac","bases":\#(json(elsewhere))\#(list)}"#
    }
    let api = api(kept)
    _ = try await api.cards(tag: nil)
    try await wait { Moved.seen.contains { $0.contains("watch/hello") } }
    try await Task.sleep(nanoseconds: 80_000_000)
    #expect(kept.bases == [old])
    #expect(kept.told == 0)
    _ = try? await api.cards(tag: nil)
    #expect(!Moved.seen.contains { $0.hasPrefix("elsewhere.example") || $0.hasPrefix("192.168.2.66") })
  }

  @Test("the Mac's list is asked for without the token")
  func noToken() async throws {
    let kept = Kept([old])
    Moved.here = ["192.168.2.40"]
    Moved.says = [new]
    _ = try await api(kept).cards(tag: nil)
    try await wait { kept.told > 0 }
    #expect(kept.bases == [new])
    #expect(Moved.trusted.count == 1) // the cards alone
    #expect(Moved.tokens.isEmpty)
  }

  /** It has the Mac's old address, reaches the Mac, and answers with whatever the Mac says to it. */
  @Test("a machine at the Mac's old address that passes the question on is not sent the token", arguments: ["as asked", "as an older watch asks", "for the Mac's address of now"])
  func passedOn(_ how: String) async throws {
    Moved.here = ["192.168.2.77"]
    Moved.strangers["192.168.2.40"] = { nonce in
      switch how {
      case "as asked": #"{\#(macProof(nonce, at: "192.168.2.40") ?? #""proofNow":"","now":0"#)}"#
      case "as an older watch asks": #"{"proof":"\#(oldProof(nonce))","proofAt":"\#(oldProof(nonce))","proofNow":"\#(oldProof(nonce))","now":\#(theTime)}"#
      default: #"{\#(macProof(nonce, at: "192.168.2.77")!)}"#
      }
    }
    await #expect(throws: WatchError.unreachable) { try await api(Kept([old])).cards(tag: nil) }
    #expect(Moved.trusted.isEmpty)
    // The Mac itself, at the address it has, is.
    _ = try await api(Kept([old, new])).cards(tag: nil)
    #expect(Moved.trusted.allSatisfy { $0 == "http://192.168.2.77" } && !Moved.trusted.isEmpty)
    #expect(Moved.tokens.isEmpty)
  }

  @Test("a watch paired before there was an address key keeps no list")
  func noKey() async throws {
    let kept = Kept([old])
    kept.key = nil
    Moved.here = ["192.168.2.40"]
    Moved.says = [new]
    _ = try await api(kept).cards(tag: nil)
    try await wait { Moved.seen.contains { $0.contains("watch/hello") } }
    try await Task.sleep(nanoseconds: 80_000_000)
    #expect(kept.bases == [old])
    #expect(kept.told == 0)
  }

  @Test("a watch paired by digits a moment ago asks for proof at once, with a list or none", arguments: [theKey, nil])
  func fromThePairing(_ key: String?) async throws {
    let kept = Kept([old])
    kept.key = key
    Moved.strangers["192.168.2.40"] = { _ in #"{"proofNow":"no","now":0}"# }
    let api = api(kept)
    await #expect(throws: WatchError.unreachable) { try await api.cards(tag: nil) }
    #expect(Moved.trusted.isEmpty)
    // Home again, in the same run.
    Moved.strangers = [:]
    Moved.here = ["192.168.2.40"]
    _ = try await api.cards(tag: nil)
    #expect(Moved.trusted == ["http://192.168.2.40"])
  }

  @Test("a list kept in this run is asked for its proof in this run")
  func sameRun() async throws {
    let kept = Kept([old])
    Moved.here = ["192.168.2.40"]
    Moved.says = [new]
    let api = api(kept)
    _ = try await api.cards(tag: nil)
    try await wait { kept.told > 0 }
    #expect(kept.bases == [new])
    // The next network: another machine has the kept address, and no proof.
    Moved.here = []
    Moved.strangers["192.168.2.77"] = { _ in #"{"proofNow":"no","now":0}"# }
    Moved.trusted = []
    Moved.tokens = []
    try await Task.sleep(nanoseconds: 30_000_000)
    await #expect(throws: WatchError.unreachable) { try await api.cards(tag: nil) }
    #expect(Moved.trusted.isEmpty)
  }

  @Test("a kept address proves itself before the token goes there, https too")
  func httpsProves() async throws {
    let name = Base(kind: "name", url: "https://mac.example:8643")
    Moved.strangers["mac.example"] = { _ in #"{"proof":"no"}"# }
    Moved.here = ["192.168.2.77"]
    let kept = Kept([name, new])
    Moved.says = [new]
    _ = try await api(kept).cards(tag: nil)
    try await wait { kept.told > 0 }
    #expect(Moved.trusted == ["http://192.168.2.77"])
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
    #expect(Moved.seen.filter { $0.hasSuffix("?addresses") }.count == 1)
  }

  @Test("the list held after a refresh")
  func merged() {
    #expect(basesAfterRefresh(held: [old, relay], named: [new]) == [new, relay])
    // A name typed by hand stays; an address typed by hand that the Mac no longer has does not.
    let forwarded = Base(kind: "typed", url: "http://10.9.0.1:9000")
    let typed = Base(kind: "typed", url: "http://studio.local:8639")
    #expect(basesAfterRefresh(held: [forwarded, typed, old], named: [new]) == [new, typed])
    // Nothing said, nothing usable said, or a machine with only the relay: as it was.
    #expect(basesAfterRefresh(held: [old, relay], named: []) == [old, relay])
    #expect(basesAfterRefresh(held: [old, relay], named: [Base(kind: "lan", url: "http://8.8.8.8:8639")]) == [old, relay])
    #expect(basesAfterRefresh(held: [relay], named: [new]) == [relay])
    #expect(basesAfterRefresh(held: [relay], named: [new], regains: true) == [new, relay])
  }

  @Test("opens what the Mac's side writes, byte for byte, and nothing else")
  func vector() {
    // tests/watch-pairing.test.ts holds the same one.
    let made = "AAECAwQFBgcICQoLzembqZCNke-Img1IAi4ByWpAeIZm6UZzb3-MfRKU78ugQOH46oUdqEU5OI4hrnlk7-aI1Q6IVCORgKPq_C8yd2U"
    let nonce = "nonce-0123456789abcdef"
    #expect(openAddresses(made, addressKey: "mac-address-key-01", nonce: nonce) == [Base(kind: "lan", url: "http://192.168.2.40:8639")])
    #expect(openAddresses(made, addressKey: "mac-address-key-01", nonce: "nonce-0123456789abcdee") == nil)
    #expect(openAddresses(made, addressKey: "mac-address-key-02", nonce: nonce) == nil)
    #expect(openAddresses(String(made.dropLast(2)) + "AA", addressKey: "mac-address-key-01", nonce: nonce) == nil)
    #expect(openAddresses("", addressKey: "mac-address-key-01", nonce: nonce) == nil)
    #expect(openAddresses(nil, addressKey: "mac-address-key-01", nonce: nonce) == nil)
    #expect(openAddresses(made, addressKey: nil, nonce: nonce) == nil)
  }

  /** As the build of 2026-12-25 kept it: no word on where its addresses came from. */
  private func older(_ bases: [Base]) throws -> SessionShelf {
    try JSONDecoder().decode(SessionShelf.self, from: Data(#"{"entries":[{"key":"k","desktop":"Mac","bases":\#(json(bases)),"sealRekeyed":true}],"active":"k"}"#.utf8))
  }

  @Test("addresses kept before they were the Mac's word are let go of, once")
  func older() throws {
    let planted = Base(kind: "name", url: "https://elsewhere.example")
    var joined = try older([planted, old, relay])
    joined.dropUnproven(relayWorks: true)
    #expect(joined.entry("k")?.bases == [relay])
    #expect(joined.entry("k")?.regains == true)
    #expect(joined.entry("k")?.sealRekeyed == true)
    // With no way but its own network it keeps that, and asks each address for its proof.
    for relayWorks in [true, false] {
      var digits = try older([planted, old])
      digits.dropUnproven(relayWorks: relayWorks)
      #expect(digits.entry("k")?.bases == [old])
      #expect(digits.entry("k")?.proves == true)
    }
    var signedOut = try older([planted, old, relay])
    signedOut.dropUnproven(relayWorks: false)
    #expect(signedOut.entry("k")?.bases == [old, relay])
    // What was typed by hand did not come from an answer, and no watch is left with no way at all.
    let name = Base(kind: "name", url: "https://mac.example.ts.net")
    let typed = Base(kind: "typed", url: "https://typed.example.ts.net")
    for (held, relayWorks, left) in [([name], true, [name]), ([typed, name], true, [typed]), ([name, relay], false, [name, relay]), ([typed, old, relay], true, [typed, relay])] {
      var shelf = try older(held)
      shelf.dropUnproven(relayWorks: relayWorks)
      #expect(shelf.entry("k")?.bases == left)
      #expect(shelf.entry("k")?.proves == true)
    }
    // Once: what was the Mac's word since, or a pairing of this build, is left alone.
    joined.readdress("k", bases: [Base(kind: "name", url: "https://mac.example:8643"), relay])
    joined.dropUnproven(relayWorks: true)
    #expect(joined.entry("k")?.bases.count == 2)
    var fresh = SessionShelf()
    fresh.put(WatchSession(desktop: "Mac", bases: [old, relay], token: "t"))
    fresh.dropUnproven(relayWorks: true)
    #expect(fresh.entries.first?.bases == [old, relay])
  }

  @Test("the shelf keeps the machine's key, seal and token mark when its addresses change")
  func shelf() {
    var shelf = SessionShelf()
    let key = shelf.put(WatchSession(desktop: "Mac", bases: [old], token: "t"))
    shelf.markRekeyed(key)
    shelf.readdress(key, bases: [new])
    #expect(shelf.entry(key)?.bases == [new])
    #expect(shelf.entry(key)?.sealRekeyed == true)
    #expect(shelf.entry(key)?.proves == true)
    #expect(shelf.active == key)
  }
}
