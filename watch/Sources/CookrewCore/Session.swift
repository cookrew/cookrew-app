import CryptoKit
import Foundation
import Security

/** A Mac this watch is paired with: where it is, and the token it gave. */
public struct WatchSession: Equatable, Sendable {
  public let desktop: String
  public let bases: [Base]
  public let token: String
  /** The Mac's key and words from the claim, when it can seal with this watch (WatchSeal.swift). */
  public let seal: SealPeer?
  /** A sealed session to this Mac has opened once: its relay road is sealed only, from then on. */
  public let sealPinned: Bool
  /** What the claim just answered, not believed until the owner says the words match. Never kept. */
  public let offer: SealOffer?
  /** The claim's token was traded for one inside the sealed session (HTTPWatchAPI · tradeToken). */
  public let sealRekeyed: Bool
  /** What the Mac's lists of its addresses are made with (openAddresses). Never sent; nil when the pairing brought none. */
  public let addressKey: String?

  public init(desktop: String, bases: [Base], token: String, seal: SealPeer? = nil, sealPinned: Bool = false, offer: SealOffer? = nil, sealRekeyed: Bool = false, addressKey: String? = nil) {
    self.addressKey = addressKey
    self.sealRekeyed = sealRekeyed
    self.desktop = desktop
    self.bases = bases
    self.token = token
    self.seal = seal
    self.sealPinned = sealPinned
    self.offer = offer
  }

  /**
   * The same session, with the Mac the owner matched (nil: kept as it was). A matched Mac is pinned at once:
   * its key was checked here by the owner's own eyes, so a refusal of its relay road ("not let in", which a
   * relay can say as well as the Mac) is a failure from now on, never a reason to go plain.
   */
  public func matched(_ peer: SealPeer?) -> WatchSession {
    WatchSession(desktop: desktop, bases: bases, token: token, seal: peer, sealPinned: peer != nil, offer: nil, addressKey: addressKey)
  }

  public var urls: [URL] { bases.compactMap { URL(string: $0.url) } }
}

/** Which machine a session is for: its relay id, or, paired by six digits, its name. */
public func sessionKey(_ session: WatchSession) -> String {
  pairedMachineId(session.bases) ?? "here:\(session.desktop)"
}

/**
 * THE MACHINES THIS WATCH HOLDS A KEY FOR, and the one it is in. A code from
 * another machine adds it: the watch used to keep one, so pairing a second one
 * gave up the first. The tokens are not here; the vault keeps each in the
 * Keychain under its key.
 */
public struct SessionShelf: Codable, Equatable, Sendable {
  public struct Entry: Codable, Equatable, Sendable {
    public let key: String
    public let desktop: String
    public let bases: [Base]
    /** Absent in what a watch from before sealing kept: it reads as no seal. */
    public var seal: SealPeer?
    public var sealPinned: Bool?
    public var sealRekeyed: Bool?
    /** True in all this build keeps. Absent in what a build kept that took addresses from any answer (dropUnproven). */
    public var proves: Bool?
    /** It had direct roads and let go of them (dropUnproven): it takes the Mac's list though it has none now. */
    public var regains: Bool?
  }

  public private(set) var entries: [Entry] = []
  public private(set) var active: String?

  public init() {}

  public var keys: [String] { entries.map(\.key) }

  /** A session paired just now: added, or in its own place if the machine was held, and gone into. */
  @discardableResult public mutating func put(_ session: WatchSession, goIn: Bool = true) -> String {
    let key = sessionKey(session)
    // Pinned stays pinned: a pairing again with no matched seal (none offered, an answer stripped of it, words not
    // matched) keeps the Mac and the pin held. Only a newly matched, different Mac key starts the pin over.
    let was = entries.first { $0.key == key }
    let seal = session.seal ?? was?.seal
    let samePeer = session.seal == nil || session.seal?.x == was?.seal?.x
    let pinned = session.sealPinned || (was?.sealPinned == true && samePeer)
    // A new claim is a new token, the claim's: it is traded again.
    let entry = Entry(key: key, desktop: session.desktop, bases: session.bases, seal: seal, sealPinned: pinned, sealRekeyed: session.sealRekeyed, proves: true)
    if let at = entries.firstIndex(where: { $0.key == key }) { entries[at] = entry } else { entries.append(entry) }
    if goIn || active == nil { active = key }
    return key
  }

  public mutating func activate(_ key: String) -> Bool {
    guard entries.contains(where: { $0.key == key }) else { return false }
    active = key
    return true
  }

  /** Forgotten: if it was the one in use, the next held machine is. */
  public mutating func remove(_ key: String) {
    entries.removeAll { $0.key == key }
    if active == key || !entries.contains(where: { $0.key == active }) { active = entries.first?.key }
  }

  public func entry(_ key: String?) -> Entry? { entries.first { $0.key == key } }

  public mutating func markRekeyed(_ key: String) {
    guard let at = entries.firstIndex(where: { $0.key == key }) else { return }
    entries[at].sealRekeyed = true
  }

  /**
   * WHAT AN OLDER BUILD KEPT is let go of, once. For a day a watch kept whatever addresses an answer named, so an
   * address of its cannot be told from one the Mac never had. A machine the relay reaches keeps the relay alone and
   * hears its addresses again at the first contact (regains). One paired by six digits has no other way, so it keeps its
   * addresses on the owner's own network; a public one goes. What was typed by hand stays, and so does everything
   * where nothing usable would be left: whatever stays has to prove itself, as every address does.
   */
  public mutating func dropUnproven(relayWorks: Bool) {
    entries = entries.map { was in
      guard was.proves == nil else { return was }
      let relay = was.bases.filter { $0.kind == "relay" }
      let typed = was.bases.filter { $0.kind == "typed" }
      let near = was.bases.filter { $0.kind != "relay" && $0.kind != "typed" && $0.url.hasPrefix("http://") }
      let direct = relay.isEmpty || !relayWorks ? typed + near : typed
      let bases = direct.isEmpty && (relay.isEmpty || !relayWorks) ? was.bases : direct + relay
      return Entry(key: was.key, desktop: was.desktop, bases: bases, seal: was.seal, sealPinned: was.sealPinned, sealRekeyed: was.sealRekeyed, proves: true, regains: bases.count < was.bases.count)
    }
  }

  /** This machine said where it is now. The key stays, whatever name it goes by. */
  public mutating func readdress(_ key: String, bases: [Base]) {
    guard let at = entries.firstIndex(where: { $0.key == key }) else { return }
    let was = entries[at]
    entries[at] = Entry(key: was.key, desktop: was.desktop, bases: bases, seal: was.seal, sealPinned: was.sealPinned, sealRekeyed: was.sealRekeyed, proves: true)
  }

  /** This machine's relay road went sealed: from now on it is sealed only. */
  public mutating func markSealed(_ key: String) {
    guard let at = entries.firstIndex(where: { $0.key == key }), entries[at].seal != nil else { return }
    entries[at].sealPinned = true
  }
}

/** An address that stays on the owner's own network or tailnet: the only place plain HTTP may go. */
func isPrivateHost(_ host: String) -> Bool {
  if host.hasSuffix(".local") || host == "localhost" { return true }
  // Four numbers and nothing else: 10.1.2.3.evil.com is a public name.
  let labels = host.split(separator: ".", omittingEmptySubsequences: false)
  let parts = labels.compactMap { Int($0) }
  guard labels.count == 4, parts.count == 4, parts.allSatisfy({ (0...255).contains($0) }) else { return false }
  switch (parts[0], parts[1]) {
  case (10, _), (127, _), (192, 168): return true
  case (172, 16...31): return true
  case (100, 64...127): return true // Tailscale's range, which is encrypted under the HTTP.
  default: return false
  }
}

/**
 * What a Mac signs to prove it holds this token, is the machine at `host`, the address it was asked at, and takes
 * signed requests there (src/main/watch-pairing.ts · watchProofNow); `now` is its time, to sign them by. It signs for
 * no address but the one it was asked on, so a machine that has the Mac's old address and passes the question on gets
 * nothing it can answer with; and no older form is taken, so nobody can talk the watch into sending its token.
 */
public func helloProof(token: String, nonce: String, host: String, now: Int64) -> String {
  base64urlEncoded(Data(HMAC<SHA256>.authenticationCode(for: Data("cookrew-watch-hello/3 \(nonce) \(host) \(now)".utf8), using: SymmetricKey(data: Data(token.utf8)))))
}

/** Where a signed request carries its signature (src/main/watch-signed.ts). */
let watchSignedHeader = "x-cookrew-watch-signed"

/**
 * A REQUEST SIGNED WITH THE TOKEN, WHICH ITSELF STAYS HERE. On a direct road every request used to carry it, in the
 * clear on plain HTTP: heard once, it was somebody else's for good. The signature is for this request, at this
 * address, once, for a few minutes (src/main/watch-signed.ts · signedMac, byte for byte).
 */
func requestSignature(token: String, method: String, target: String, host: String, milliseconds: Int64, nonce: String, body: Data) -> String {
  let digest = base64urlEncoded(Data(SHA256.hash(data: body)))
  let words = ["cookrew-watch-request/1", method, target, host, String(milliseconds), nonce, digest].joined(separator: "\n")
  let mac = base64urlEncoded(Data(HMAC<SHA256>.authenticationCode(for: Data(words.utf8), using: SymmetricKey(data: Data(token.utf8)))))
  return "1 \(milliseconds) \(nonce) \(digest) \(mac) \(host)"
}

/**
 * A key for one claim: the Mac seals the token and the address key to it (src/main/watch-pairing.ts · claimSealer), so
 * nobody who listens at the pairing, the relay included, has them. An older Mac sends them open, as it always did.
 */
struct ClaimKey {
  let key: Curve25519.KeyAgreement.PrivateKey
  init(_ key: Curve25519.KeyAgreement.PrivateKey = .init()) { self.key = key }

  var field: String { base64urlEncoded(key.publicKey.rawRepresentation) }

  /** What the claim carries: the code, this key, and the watch's own when it can seal. */
  func body(code: String, device: WatchDevice?) -> [String: Any] {
    ["code": code, "ek": field].merging(device?.sealFields ?? [:]) { first, _ in first }
  }

  func reply(_ data: Data) throws -> ClaimReply {
    guard var said = try JSONSerialization.jsonObject(with: data) as? [String: Any], let ek = said["ek"] as? String, let sealed = said["secrets"] as? String else {
      return try JSONDecoder().decode(ClaimReply.self, from: data)
    }
    let shared = try key.sharedSecretFromKeyAgreement(with: .init(rawRepresentation: base64urlDecoded(ek)))
    let secret = shared.withUnsafeBytes { HMAC<SHA256>.authenticationCode(for: Data("cookrew-watch-claim/1 \(field) \(ek)".utf8), using: SymmetricKey(data: Data($0))) }
    let opened = try AES.GCM.open(.init(combined: base64urlDecoded(sealed)), using: SymmetricKey(data: Data(secret)))
    guard let secrets = try JSONSerialization.jsonObject(with: opened) as? [String: Any] else { throw WatchError.unreachable }
    said.merge(secrets) { _, inside in inside }
    return try JSONDecoder().decode(ClaimReply.self, from: try JSONSerialization.data(withJSONObject: said))
  }
}

/**
 * The Mac's own list of its addresses, or nil: only the Mac this watch was paired with can have made it, for this
 * nonce (src/main/watch-pairing.ts · sealAddresses). The token would not do as its key: every request hands that to
 * the machine it goes to. An answer without a list, one that does not open, or a watch with no address key: nothing.
 */
func openAddresses(_ sealed: String?, addressKey: String?, nonce: String) -> [Base]? {
  guard let addressKey, addressKey.count >= 16 else { return nil }
  let key = HMAC<SHA256>.authenticationCode(for: Data("cookrew-watch-addresses/1 \(nonce)".utf8), using: SymmetricKey(data: Data(addressKey.utf8)))
  guard let sealed, let box = try? AES.GCM.SealedBox(combined: base64urlDecoded(sealed)),
    let text = try? AES.GCM.open(box, using: SymmetricKey(data: Data(key)))
  else { return nil }
  return try? JSONDecoder().decode([Base].self, from: text)
}

/** The token never goes in the clear to an address on the open internet. */
func mayCarryToken(_ url: URL) -> Bool {
  url.scheme == "https" || (url.scheme == "http" && isPrivateHost(url.host() ?? ""))
}

/**
 * Every way to the Mac, most private first: a name with a real certificate, then
 * what was typed, then the rest; nothing twice, nothing that would carry the
 * token in the clear past the owner's own network.
 */
public func basesAfterClaim(typed: Base, named: [Base]) -> [Base] {
  var seen = Set<String>()
  let secure = named.filter { $0.url.hasPrefix("https://") }
  let others = named.filter { !$0.url.hasPrefix("https://") }
  return (secure + [typed] + others).filter { base in
    guard let url = URL(string: base.url), mayCarryToken(url) else { return false }
    return seen.insert(base.url).inserted
  }
}

/**
 * Every way to a Mac found through the account. The relay goes last: away from
 * home it is the only road that answers, and at home the cards need not cross
 * cookrew.dev at all.
 */
public func basesAfterJoin(relay: URL, named: [Base]) -> [Base] {
  let usable = named.filter { base in URL(string: base.url).map(mayCarryToken) ?? false }
  let secure = usable.filter { $0.url.hasPrefix("https://") }
  let others = usable.filter { !$0.url.hasPrefix("https://") }
  return secure + others + [Base(kind: "relay", url: relay.absoluteString)]
}

/**
 * Every way to a paired Mac once it has said where it is now (HTTPWatchAPI · refreshAddresses): `named`, its own
 * list, in place of the direct roads held. A name typed by hand stays; an address the Mac no longer has goes, since
 * on the next network it is somebody else's. A pairing with no direct road (a machine entered with the account's
 * pass) gains none, unless it let go of some (`regains`), and the relay stays last.
 */
public func basesAfterRefresh(held: [Base], named: [Base], regains: Bool = false) -> [Base] {
  let direct = held.filter { $0.kind != "relay" }
  let usable = named.filter { base in base.kind != "relay" && URL(string: base.url).map(mayCarryToken) ?? false }
  guard regains || !direct.isEmpty, !usable.isEmpty else { return held }
  let typed = direct.filter { base in
    base.kind == "typed" && !isAddress(URL(string: base.url)?.host() ?? "") && !usable.contains { $0.url == base.url }
  }
  let secure = usable.filter { $0.url.hasPrefix("https://") }
  let others = usable.filter { !$0.url.hasPrefix("https://") }
  return secure + others + typed + held.filter { $0.kind == "relay" }
}

/** Four numbers, or IPv6: an address, not a name. */
private func isAddress(_ host: String) -> Bool {
  host.contains(":") || host.split(separator: ".").allSatisfy { Int($0) != nil }
}

/** What is typed into the address row, as a base URL; a bare IP is the companion's plain port. */
public func baseURL(typed: String) -> URL? {
  let text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
  guard !text.isEmpty else { return nil }
  let spelled = text.contains("://") ? text : text.contains(":") ? "http://\(text)" : "http://\(text):8639"
  return URL(string: spelled).flatMap { mayCarryToken($0) ? $0 : nil }
}

/** The token in the Keychain; the addresses, which are no secret, beside it. */
public struct SessionVault: Sendable {
  private let service = "dev.cookrew.watch"
  private let meta = "dev.cookrew.watch.session"

  public init() {}

  private func query(_ account: String) -> [String: Any] {
    [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
  }

  private func read(_ account: String) -> Data? {
    var found: CFTypeRef?
    var ask = query(account)
    ask[kSecReturnData as String] = true
    guard SecItemCopyMatching(ask as CFDictionary, &found) == errSecSuccess else { return nil }
    return found as? Data
  }

  private func write(_ data: Data, to account: String) {
    // Update first: a failed write must not cost the secret already kept.
    let value = [kSecValueData as String: data]
    if SecItemUpdate(query(account) as CFDictionary, value as CFDictionary) == errSecItemNotFound {
      var add = query(account)
      add[kSecValueData as String] = data
      add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
      SecItemAdd(add as CFDictionary, nil)
    }
  }

  /** This watch's account session, when it has joined one. */
  public func loadAccount() -> WatchAccount? {
    read("account").flatMap { try? JSONDecoder().decode(WatchAccount.self, from: $0) }
  }

  public func saveAccount(_ account: WatchAccount) {
    if let data = try? JSONEncoder().encode(account) { write(data, to: "account") }
  }

  public func clearAccount() {
    SecItemDelete(query("account") as CFDictionary)
  }

  /** Who this watch is, made once and kept through a Forget. */
  public func device() -> WatchDevice {
    if let kept = read("device").flatMap({ try? JSONDecoder().decode(WatchDevice.self, from: $0) }) { return kept }
    return newDevice()
  }

  /** A new identity, for when the account has refused the old one. */
  @discardableResult public func newDevice() -> WatchDevice {
    let made = WatchDevice()
    if let data = try? JSONEncoder().encode(made) { write(data, to: "device") }
    return made
  }

  private let shelfKey = "dev.cookrew.watch.shelf"

  private func token(_ key: String) -> String? {
    read("token:\(key)").flatMap { String(data: $0, encoding: .utf8) }
  }

  /** The address key held beside the token now, whoever kept it last. */
  public func addressKey(_ key: String) -> String? {
    read("addresses:\(key)").flatMap { String(data: $0, encoding: .utf8) }
  }

  private func keep(addressKey: String?, for key: String) {
    if let addressKey { write(Data(addressKey.utf8), to: "addresses:\(key)") } else { SecItemDelete(query("addresses:\(key)") as CFDictionary) }
  }

  private func store(_ shelf: SessionShelf) {
    UserDefaults.standard.set(try? JSONEncoder().encode(shelf), forKey: shelfKey)
  }

  /** The machines held. A watch from before there could be several has its one carried over. */
  public func shelf() -> SessionShelf {
    if let data = UserDefaults.standard.data(forKey: shelfKey), var shelf = try? JSONDecoder().decode(SessionShelf.self, from: data) {
      if shelf.entries.contains(where: { $0.proves == nil }) {
        shelf.dropUnproven(relayWorks: loadAccount() != nil)
        store(shelf)
      }
      return shelf
    }
    var shelf = SessionShelf()
    if let data = read("token"), let token = String(data: data, encoding: .utf8),
      let stored = UserDefaults.standard.data(forKey: meta), let saved = try? JSONDecoder().decode(Saved.self, from: stored)
    {
      let session = WatchSession(desktop: saved.desktop, bases: saved.bases, token: token)
      write(Data(token.utf8), to: "token:\(shelf.put(session))")
      store(shelf)
      SecItemDelete(query("token") as CFDictionary)
      UserDefaults.standard.removeObject(forKey: meta)
    }
    return shelf
  }

  public func session(_ key: String?) -> WatchSession? {
    guard let entry = shelf().entry(key), let token = token(entry.key) else { return nil }
    return WatchSession(desktop: entry.desktop, bases: entry.bases, token: token, seal: entry.seal, sealPinned: entry.sealPinned ?? false, sealRekeyed: entry.sealRekeyed ?? false, addressKey: addressKey(entry.key))
  }

  /** The sealed session gave this machine's watch a new token and address key: kept, and the claim's are gone. */
  public func traded(_ key: String, token: String, addressKey: String?) {
    keep(addressKey: addressKey, for: key)
    var shelf = shelf()
    shelf.markRekeyed(key)
    write(Data(token.utf8), to: "token:\(key)")
    store(shelf)
  }

  /** The machine said where it is now (openAddresses): kept, and every way to it from now on. */
  public func readdressed(_ key: String, named: [Base]) -> [Base] {
    var shelf = shelf()
    guard let entry = shelf.entry(key) else { return [] }
    let bases = basesAfterRefresh(held: entry.bases, named: named, regains: entry.regains == true)
    if bases != entry.bases {
      shelf.readdress(key, bases: bases)
      store(shelf)
    }
    return bases
  }

  /** Kept the moment the first sealed session to this machine opens (WatchSealer's onPinned). */
  public func markSealed(_ key: String) {
    var shelf = shelf()
    shelf.markSealed(key)
    store(shelf)
  }

  /** The machine the watch is in. */
  public func load() -> WatchSession? {
    session(shelf().active)
  }

  /** A machine paired just now: added beside the others, and gone into. */
  public func save(_ session: WatchSession, goIn: Bool = true) {
    var shelf = shelf()
    let key = shelf.put(session, goIn: goIn)
    write(Data(session.token.utf8), to: "token:\(key)")
    keep(addressKey: session.addressKey, for: key)
    store(shelf)
  }

  /** Into another held machine. */
  public func activate(_ key: String) -> WatchSession? {
    var shelf = shelf()
    guard shelf.activate(key) else { return nil }
    store(shelf)
    return session(key)
  }

  /** One machine let go of; the next held one is in use, if there is one. */
  public func forget(_ key: String) {
    var shelf = shelf()
    shelf.remove(key)
    SecItemDelete(query("token:\(key)") as CFDictionary)
    keep(addressKey: nil, for: key)
    store(shelf)
  }

  /** Every machine let go of. */
  public func clear() {
    for key in shelf().keys {
      SecItemDelete(query("token:\(key)") as CFDictionary)
      keep(addressKey: nil, for: key)
    }
    UserDefaults.standard.removeObject(forKey: shelfKey)
    SecItemDelete(query("token") as CFDictionary)
    UserDefaults.standard.removeObject(forKey: meta)
  }

  private struct Saved: Codable {
    let desktop: String
    let bases: [Base]
  }
}
