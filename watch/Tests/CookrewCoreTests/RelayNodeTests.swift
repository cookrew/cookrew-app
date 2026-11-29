import Foundation
import Testing
@testable import CookrewCore

// The standalone relay node, as the watch knows it: where it answers, which
// machine holds a line there, and the caller pass it is shown. The console's
// twins are src/renderer/src/path/relay-node-origin.ts, relay-node-book.ts and
// relay-caller-pass.ts.

/** A clock a test moves by hand: milliseconds, as the registry counts. */
final class TestClock: @unchecked Sendable {
  private let lock = NSLock()
  private var ms: Double

  init(_ start: Double = 1_800_000_000_000) {
    ms = start
  }

  func now() -> Double {
    lock.withLock { ms }
  }

  func advance(_ by: Double) {
    lock.withLock { ms += by }
  }
}

/** A caller pass as the registry signs one: only the claims half is read here. */
func callerPass(node: String, iat: Double = 1_800_000_000_000, life: Double = 600_000, role: String = "caller", aud: String? = nil, tag: String = "sig") -> String {
  let claims: [String: Any] = ["scope": "relay", "aud": aud ?? "relay:\(node)", "role": role, "iat": iat, "exp": iat + life]
  return base64urlEncoded(try! JSONSerialization.data(withJSONObject: claims)) + "." + tag
}

/** The registry's 201 for that pass. */
func passReply(node: String, origin: String, pass: String, exp: Double? = nil) -> Data {
  let claims = try! JSONSerialization.jsonObject(with: base64urlDecoded(String(pass.split(separator: ".")[0]))) as! [String: Any]
  let body: [String: Any] = ["pass": pass, "exp": exp ?? (claims["exp"] as! Double), "node": node, "role": "caller", "origin": origin]
  return try! JSONSerialization.data(withJSONObject: body)
}

/** Scripted registry answers to POST /v2/me/relay-pass, counted. */
final class PassDesk: @unchecked Sendable {
  private let lock = NSLock()
  private var script: [Result<CallerPassAnswer, Error>]
  private(set) var asked = 0
  /** Held this long before answering: to show two waiting callers share one ask. */
  var delay: Duration = .zero

  init(_ script: [Result<CallerPassAnswer, Error>]) {
    self.script = script
  }

  func ask(_ node: String) async throws -> CallerPassAnswer? {
    let next: Result<CallerPassAnswer, Error> = lock.withLock {
      asked += 1
      return script.isEmpty ? .failure(URLError(.cannotConnectToHost)) : script.removeFirst()
    }
    if delay != .zero { try? await Task.sleep(for: delay) }
    return try next.get()
  }

  var count: Int { lock.withLock { asked } }
}

private let nodeOrigin = "https://n1.relay.cookrew.dev"
private let macId = "6f1c2a3b-4d5e-4f60-8a9b-0c1d2e3f4a5b"

private func minted(_ pass: String, origin: String = nodeOrigin, node: String = "n1") -> Result<CallerPassAnswer, Error> {
  .success(CallerPassAnswer(status: 201, body: passReply(node: node, origin: origin, pass: pass), retryAfter: nil))
}

private func status(_ code: Int, retryAfter: String? = nil) -> Result<CallerPassAnswer, Error> {
  .success(CallerPassAnswer(status: code, body: Data(), retryAfter: retryAfter))
}

@Suite("a relay node's origin: exact https, nothing tidied up")
struct RelayNodeOriginTests {
  @Test("an exact https origin is taken as it is", arguments: ["https://n1.relay.cookrew.dev", "https://node.example:8443", "http://127.0.0.1:7171", "http://localhost:7171", "http://n1.localhost"])
  func taken(_ origin: String) {
    #expect(readNodeOrigin(origin) == origin)
  }

  @Test("anything else is no node at all", arguments: [
    "", "http://n1.relay.cookrew.dev", "https://n1.relay.cookrew.dev/", "https://n1.relay.cookrew.dev/api", "https://n1.relay.cookrew.dev?x=1",
    "https://n1.relay.cookrew.dev#a", "https://user@n1.relay.cookrew.dev", "https://u:p@n1.relay.cookrew.dev", "https://N1.relay.cookrew.dev",
    "HTTPS://n1.relay.cookrew.dev", "https://n1.relay.cookrew.dev.", "https://n1.relay.cookrew.dev:443", "https://n1.relay.cookrew.dev:",
    "wss://n1.relay.cookrew.dev", "https://", "n1.relay.cookrew.dev", "https://n1%2erelay.cookrew.dev", "https://" + String(repeating: "a", count: 260)
  ])
  func refused(_ origin: String) {
    #expect(readNodeOrigin(origin) == nil)
  }

  @Test("the machine a relay road names, only as a machine id")
  func machineOfABase() {
    #expect(relayMachineId(URL(string: "https://cookrew.dev/api/m/\(macId.uppercased())")!) == macId)
    #expect(relayMachineId(URL(string: "https://cookrew.dev/registry/api/m/\(macId)")!) == macId)
    #expect(relayMachineId(URL(string: "https://cookrew.dev/api/m/mac")!) == nil)
    #expect(relayMachineId(URL(string: "http://192.168.2.40:8639")!) == nil)
  }
}

@Suite("a machine's row names its relay nodes")
struct RelayNodeRowTests {
  @Test("the nodes of a row, each checked, the rest dropped; none is an empty list")
  func decoded() throws {
    let json = """
    [{"id":"\(macId)","name":"Mac","online":true,"nodes":[
      {"id":"n1","origin":"https://n1.relay.cookrew.dev"},
      {"id":"bad id","origin":"https://n2.relay.cookrew.dev"},
      {"id":"n3","origin":"http://n3.relay.cookrew.dev"},
      {"id":"n4","origin":7},
      {"id":"n5","origin":"https://n5.relay.cookrew.dev"}]},
     {"id":"b","name":"Studio","online":false},
     {"id":"c","name":"Old","online":true,"nodes":"none"}]
    """
    let machines = try JSONDecoder().decode([WatchMachine].self, from: Data(json.utf8))
    #expect(machines[0].nodes == [RelayNode(id: "n1", origin: "https://n1.relay.cookrew.dev"), RelayNode(id: "n5", origin: "https://n5.relay.cookrew.dev")])
    #expect(machines[1].nodes.isEmpty)
    #expect(machines[2].nodes.isEmpty)
  }
}

@Suite("caller passes, one per node")
struct CallerPassTests {
  @Test("a pass is used until 80% of its life, timed from its arrival, then a new one is asked for")
  func reusedThenRenewed() async {
    let clock = TestClock()
    let desk = PassDesk([minted(callerPass(node: "n1", tag: "one")), minted(callerPass(node: "n1", tag: "two"))])
    let passes = CallerPasses(ask: { try await desk.ask($0) }, now: clock.now)
    let first = await passes.get(node: "n1", origin: nodeOrigin)
    clock.advance(479_000)
    #expect(await passes.get(node: "n1", origin: nodeOrigin) == first)
    #expect(desk.count == 1)
    clock.advance(2_000)
    let second = await passes.get(node: "n1", origin: nodeOrigin)
    #expect(second != first)
    #expect(second?.hasSuffix(".two") == true)
    #expect(desk.count == 2)
  }

  @Test("many callers waiting on one node share one ask")
  func singleFlight() async {
    let desk = PassDesk([minted(callerPass(node: "n1"))])
    desk.delay = .milliseconds(100)
    let passes = CallerPasses(ask: { try await desk.ask($0) })
    async let a = passes.get(node: "n1", origin: nodeOrigin)
    async let b = passes.get(node: "n1", origin: nodeOrigin)
    async let c = passes.get(node: "n1", origin: nodeOrigin)
    let got = await [a, b, c]
    #expect(Set(got.compactMap { $0 }).count == 1)
    #expect(got.allSatisfy { $0 != nil })
    #expect(desk.count == 1)
  }

  @Test("a 429 waits out its retry-after, then asks again")
  func retryAfter() async {
    let clock = TestClock()
    let desk = PassDesk([status(429, retryAfter: "20"), minted(callerPass(node: "n1"))])
    let passes = CallerPasses(ask: { try await desk.ask($0) }, now: clock.now)
    #expect(await passes.get(node: "n1", origin: nodeOrigin) == nil)
    clock.advance(19_000)
    #expect(await passes.get(node: "n1", origin: nodeOrigin) == nil)
    #expect(desk.count == 1)
    clock.advance(1_500)
    #expect(await passes.get(node: "n1", origin: nodeOrigin) != nil)
    #expect(desk.count == 2)
  }

  @Test("no answer backs off from 5 s, doubling")
  func backoff() async {
    let clock = TestClock()
    let desk = PassDesk([.failure(URLError(.timedOut)), .failure(URLError(.timedOut)), minted(callerPass(node: "n1"))])
    let passes = CallerPasses(ask: { try await desk.ask($0) }, now: clock.now, random: { 1 })
    #expect(await passes.get(node: "n1", origin: nodeOrigin) == nil)
    clock.advance(4_900)
    #expect(await passes.get(node: "n1", origin: nodeOrigin) == nil)
    #expect(desk.count == 1)
    clock.advance(200)
    #expect(await passes.get(node: "n1", origin: nodeOrigin) == nil)
    #expect(desk.count == 2)
    clock.advance(9_900)
    #expect(await passes.get(node: "n1", origin: nodeOrigin) == nil)
    #expect(desk.count == 2)
    clock.advance(200)
    #expect(await passes.get(node: "n1", origin: nodeOrigin) != nil)
    #expect(desk.count == 3)
  }

  @Test("a pass the node refused is let go, so the next ask mints; a pass held since is kept")
  func dropped() async {
    let desk = PassDesk([minted(callerPass(node: "n1", tag: "one")), minted(callerPass(node: "n1", tag: "two"))])
    let passes = CallerPasses(ask: { try await desk.ask($0) })
    let first = await passes.get(node: "n1", origin: nodeOrigin)!
    await passes.drop(node: "n1", pass: first)
    let second = await passes.get(node: "n1", origin: nodeOrigin)!
    await passes.drop(node: "n1", pass: first)
    #expect(await passes.get(node: "n1", origin: nodeOrigin) == second)
    #expect(desk.count == 2)
  }

  @Test("an answer that is not a caller pass for this node, at this origin, is no pass", arguments: [
    passReply(node: "n2", origin: nodeOrigin, pass: callerPass(node: "n1")),
    passReply(node: "n1", origin: "https://elsewhere.example", pass: callerPass(node: "n1")),
    passReply(node: "n1", origin: nodeOrigin, pass: callerPass(node: "n1", role: "machine")),
    passReply(node: "n1", origin: nodeOrigin, pass: callerPass(node: "n1", aud: "relay:n2")),
    passReply(node: "n1", origin: nodeOrigin, pass: callerPass(node: "n1"), exp: 5),
    passReply(node: "n1", origin: nodeOrigin, pass: callerPass(node: "n1", life: 5_000)),
    passReply(node: "n1", origin: nodeOrigin, pass: callerPass(node: "n1", life: 2 * 60 * 60_000)),
    Data(#"{"pass":"not a pass","node":"n1","role":"caller","origin":"https://n1.relay.cookrew.dev","exp":1}"#.utf8),
    Data("[]".utf8)
  ])
  func unreadable(_ body: Data) async {
    let desk = PassDesk([.success(CallerPassAnswer(status: 201, body: body, retryAfter: nil))])
    let passes = CallerPasses(ask: { try await desk.ask($0) })
    #expect(await passes.get(node: "n1", origin: nodeOrigin) == nil)
  }

  @Test("signed out: no pass, and none of the old ones kept")
  func cleared() async {
    let desk = PassDesk([minted(callerPass(node: "n1", tag: "one")), minted(callerPass(node: "n1", tag: "two"))])
    let passes = CallerPasses(ask: { try await desk.ask($0) })
    let first = await passes.get(node: "n1", origin: nodeOrigin)
    await passes.clear()
    #expect(await passes.get(node: "n1", origin: nodeOrigin) != first)
    #expect(desk.count == 2)
  }
}

@Suite("which node each machine holds a line at")
struct RelayNodeBookTests {
  private let node = RelayNode(id: "n1", origin: nodeOrigin)
  private func mac(_ nodes: [RelayNode]) -> WatchMachine {
    WatchMachine(id: macId.uppercased(), name: "Mac", online: true, workspaces: [], nodes: nodes)
  }

  @Test("the first node of the row; none for a machine with none")
  func picked() async {
    let book = RelayNodeBook(passes: CallerPasses(ask: { _ in nil }))
    await book.note([mac([node, RelayNode(id: "n2", origin: "https://n2.relay.cookrew.dev")])])
    #expect(await book.node(for: macId) == node)
    #expect(await book.node(for: "7f1c2a3b-4d5e-4f60-8a9b-0c1d2e3f4a5b") == nil)
    await book.note([mac([])])
    #expect(await book.node(for: macId) == nil)
  }

  @Test("a node that failed a machine is passed over for that machine for a minute")
  func unhealthy() async {
    let clock = TestClock()
    let book = RelayNodeBook(passes: CallerPasses(ask: { _ in nil }), now: clock.now)
    await book.note([mac([node])])
    await book.markUnhealthy(machine: macId.uppercased(), node: "n1")
    #expect(await book.node(for: macId) == nil)
    clock.advance(59_000)
    #expect(await book.node(for: macId) == nil)
    clock.advance(1_500)
    #expect(await book.node(for: macId) == node)
  }

  @Test("a book that never heard asks the registry first, once")
  func loads() async {
    let loads = PassDesk([])
    let book = RelayNodeBook(passes: CallerPasses(ask: { _ in nil }), load: { [node] in
      _ = try? await loads.ask("rows")
      return [WatchMachine(id: macId, name: "Mac", online: true, workspaces: [], nodes: [node])]
    })
    #expect(await book.node(for: macId) == node)
    #expect(await book.node(for: macId) == node)
    #expect(loads.count == 1)
  }

  @Test("forgotten (signed out): no machine's nodes, nothing loaded again")
  func forgotten() async {
    let book = RelayNodeBook(passes: CallerPasses(ask: { _ in nil }), load: { [node] in [WatchMachine(id: macId, name: "Mac", online: true, workspaces: [], nodes: [node])] })
    #expect(await book.node(for: macId) == node)
    await book.forget()
    #expect(await book.node(for: macId) == nil)
  }
}
