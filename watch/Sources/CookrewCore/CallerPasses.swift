import Foundation

// THE WATCH'S CALLER PASSES, ONE PER STANDALONE RELAY NODE (the console's twin is
// src/renderer/src/path/relay-caller-pass.ts).
//
// A node has no account store: it admits a caller on a pass the registry signed
// (POST /v2/me/relay-pass { node, role: "caller" } → 201 { pass, exp, node, role,
// origin }), asked for with the watch's account session. The pass, and never the
// session, is what a node is shown (RelayNodeLine.swift).
//
//   minted on demand   the first sealed request to a machine at that node asks
//   reused             until 80% of its life, timed from its arrival by its own
//                      lifetime (exp − iat), never by the registry's clock
//   single flight      one ask per node however many requests wait on it
//   backed off         a 429 or 503 at its retry-after, within reason; any other
//                      5xx or no answer doubles from 5 s to 5 min
//   dropped            when the node refuses it (401), so the next ask mints
//
// What is checked: that the answer is a CALLER pass for THIS node at the origin
// the desktops row named (claims scope `relay`, aud `relay:<node>`, role
// `caller`, exp as the body says, a sane lifetime). The signature is the node's
// to check. A pass is never logged.

/** The registry's answer to one ask, as it came. */
public struct CallerPassAnswer: Sendable {
  public let status: Int
  public let body: Data
  public let retryAfter: String?

  public init(status: Int, body: Data, retryAfter: String?) {
    self.status = status
    self.body = body
    self.retryAfter = retryAfter
  }
}

enum CallerPassTiming {
  static let reuseUntil = 0.8
  static let retryMinMs: Double = 5_000
  static let retryMaxMs: Double = 5 * 60_000
  /** 404: no relays at this registry, or not this node. */
  static let notOfferedMs: Double = 15 * 60_000
  /** 400/403: this watch may not hold a caller pass. */
  static let refusedMs: Double = 30 * 60_000
  /** 401: the account keeper deals with the session. */
  static let unauthenticatedMs: Double = 60_000
  /** A 201 that is not a caller pass for this node. */
  static let unreadableMs: Double = 5 * 60_000
  static let retryAfterMinMs: Double = 1_000
  static let retryAfterMaxMs: Double = 10 * 60_000
  static let lifetimeMinMs: Double = 30_000
  static let lifetimeMaxMs: Double = 60 * 60_000
  /** relay/src/pass.ts · PASS_MAX_BYTES. */
  static let passMax = 8 * 1024
  static let bodyMax = 16 * 1024
}

private let passPattern = try! NSRegularExpression(pattern: "^[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$")

struct HeldPass: Equatable {
  let token: String
  let origin: String
  let usableUntil: Double
}

/** The claims half of a pass, read without checking anything: the node checks the signature. */
private func claimsOf(_ token: String) -> [String: Any]? {
  guard token.utf8.count <= CallerPassTiming.passMax, passPattern.firstMatch(in: token, range: NSRange(token.startIndex..., in: token)) != nil,
    let half = token.split(separator: ".").first
  else { return nil }
  return (try? JSONSerialization.jsonObject(with: base64urlDecoded(String(half)))) as? [String: Any]
}

private func number(_ value: Any?) -> Double? {
  guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
  let double = number.doubleValue
  return double.isFinite ? double : nil
}

/** The 201's body as a caller pass for this node at this origin, or nil. */
func readCallerPass(_ body: Data, node: String, origin: String, receivedAt: Double) -> HeldPass? {
  guard body.count <= CallerPassTiming.bodyMax,
    let said = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any],
    let pass = said["pass"] as? String,
    said["node"] as? String == node, said["role"] as? String == "caller", said["origin"] as? String == origin,
    let claims = claimsOf(pass),
    claims["scope"] as? String == "relay", claims["aud"] as? String == "relay:\(node)", claims["role"] as? String == "caller",
    let iat = number(claims["iat"]), let exp = number(claims["exp"]), number(said["exp"]) == exp
  else { return nil }
  let lifetime = exp - iat
  guard lifetime >= CallerPassTiming.lifetimeMinMs, lifetime <= CallerPassTiming.lifetimeMaxMs else { return nil }
  return HeldPass(token: pass, origin: origin, usableUntil: receivedAt + lifetime * CallerPassTiming.reuseUntil)
}

/** `retry-after` in seconds, as a wait within bounds; nil when there is none to read. */
private func retryAfterMs(_ raw: String?) -> Double? {
  let text = raw?.trimmingCharacters(in: .whitespaces) ?? ""
  guard !text.isEmpty, text.allSatisfy(\.isASCII), text.allSatisfy(\.isNumber), let seconds = Double(text) else { return nil }
  return min(CallerPassTiming.retryAfterMaxMs, max(CallerPassTiming.retryAfterMinMs, seconds * 1000))
}

public actor CallerPasses {
  /** Asks the registry for a caller pass to this node; nil when there is no session to ask with. */
  public typealias Ask = @Sendable (_ node: String) async throws -> CallerPassAnswer?

  private struct Wait {
    let until: Double
    let failures: Int
  }

  private struct Flight {
    let id: Int
    let task: Task<String?, Never>
  }

  private let ask: Ask
  private let now: @Sendable () -> Double
  private let random: @Sendable () -> Double
  private var held: [String: HeldPass] = [:]
  private var waits: [String: Wait] = [:]
  private var flights: [String: Flight] = [:]
  private var flightCount = 0
  /** Bumped by clear: an answer to an ask made before is not kept. */
  private var generation = 0

  public init(ask: @escaping Ask, now: @escaping @Sendable () -> Double = nowMs, random: @escaping @Sendable () -> Double = { Double.random(in: 0 ..< 1) }) {
    self.ask = ask
    self.now = now
    self.random = random
  }

  /** A pass for this node at this origin: the one held while it is young, else a new one; nil when none can be had now. */
  public func get(node: String, origin: String) async -> String? {
    if let young = held[node], young.origin == origin, now() < young.usableUntil { return young.token }
    if let flying = flights[node] { return await flying.task.value }
    if let wait = waits[node], now() < wait.until { return nil }
    flightCount += 1
    let flight = Flight(id: flightCount, task: Task { await self.mint(node: node, origin: origin) })
    flights[node] = flight
    let token = await flight.task.value
    if flights[node]?.id == flight.id { flights[node] = nil }
    return token
  }

  /** The node refused this pass: let it go (a pass held since is kept). */
  public func drop(node: String, pass: String) {
    if held[node]?.token == pass { held[node] = nil }
  }

  /** Forget every pass and every wait: signed out. */
  public func clear() {
    generation += 1
    held = [:]
    waits = [:]
    flights = [:]
  }

  private func mint(node: String, origin: String) async -> String? {
    let asked = generation
    do {
      // Signed out: nothing asked, and nothing to wait for.
      guard let answer = try await ask(node) else { return nil }
      guard asked == generation else { return nil }
      return take(node: node, origin: origin, answer: answer)
    } catch {
      if asked == generation { backoff(node) }
      return nil
    }
  }

  private func take(node: String, origin: String, answer: CallerPassAnswer) -> String? {
    guard answer.status == 201 else {
      switch answer.status {
      case 404: block(node, CallerPassTiming.notOfferedMs)
      case 400, 403: block(node, CallerPassTiming.refusedMs)
      case 401: block(node, CallerPassTiming.unauthenticatedMs)
      case 429, 503:
        if let wait = retryAfterMs(answer.retryAfter) { block(node, wait) } else { backoff(node) }
      default: backoff(node)
      }
      return nil
    }
    guard let pass = readCallerPass(answer.body, node: node, origin: origin, receivedAt: now()) else {
      block(node, CallerPassTiming.unreadableMs)
      return nil
    }
    held[node] = pass
    waits[node] = nil
    return pass.token
  }

  private func block(_ node: String, _ ms: Double, failures: Int = 0) {
    waits[node] = Wait(until: now() + ms, failures: failures)
  }

  private func backoff(_ node: String) {
    let failures = (waits[node]?.failures ?? 0) + 1
    let base = min(CallerPassTiming.retryMaxMs, CallerPassTiming.retryMinMs * pow(2, Double(failures - 1)))
    // Jitter over the top half: a fleet of watches must not ask in one wave.
    block(node, (base / 2 + random() * (base / 2)).rounded(), failures: failures)
  }
}
