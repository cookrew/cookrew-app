import Foundation

// WHICH STANDALONE RELAY NODE EACH MACHINE OF THE ACCOUNT HOLDS A LINE AT, AS
// THE WATCH KNOWS IT (the console's twin is src/renderer/src/path/relay-node-book.ts).
//
// The registry says so in each row of GET /v2/me/desktops (WatchMachine.nodes),
// and the book is replaced whole each time a list is read. A registry older than
// the field sends none: the machine is reached through the registry, as before.
// The first node of the row is the machine's node, unless it failed that machine
// in the last minute (`markUnhealthy`): then the registry carries the machine's
// new sessions meanwhile.
//
// A book that has never heard, or heard more than five minutes ago, asks once
// before it answers, and waits a few seconds at most: a sealed session opened at
// launch should not miss a node only because the list had not come yet.

/**
 * The book as the app keeps it: caller passes asked for with the account session the keeper holds,
 * and the machines list read from the registry when the book has not heard lately.
 */
public func relayNodeBook(registry: RegistryAPI, keeper: RelayPass) -> RelayNodeBook {
  let passes = CallerPasses(ask: { node in try await registry.relayPass(token: await keeper.token(), node: node) })
  return RelayNodeBook(passes: passes, load: { try? await registry.machines(token: await keeper.token()) })
}

public actor RelayNodeBook {
  /** How long a node that failed a machine is passed over for that machine. */
  public static let unhealthyMs: Double = 60_000
  static let staleMs: Double = 5 * 60_000
  /** After a list that did not come: not asked again sooner. */
  static let restMs: Double = 60_000
  static let loadSeconds: TimeInterval = 3

  public nonisolated let passes: CallerPasses
  private let now: @Sendable () -> Double
  private let load: (@Sendable () async -> [WatchMachine]?)?
  /** Machine id → its nodes, in the registry's order. */
  private var book: [String: [RelayNode]] = [:]
  /** `machine\nnode` → until when it is passed over. */
  private var unhealthy: [String: Double] = [:]
  private var loadDue: Double = 0
  private var loading: Task<Void, Never>?
  /** Signed out: no node for anyone, and nothing loaded again. */
  private var forgotten = false

  public init(passes: CallerPasses, now: @escaping @Sendable () -> Double = nowMs, load: (@Sendable () async -> [WatchMachine]?)? = nil) {
    self.passes = passes
    self.now = now
    self.load = load
  }

  /** The registry's machines list: each machine's nodes, replacing what was known. */
  public func note(_ machines: [WatchMachine]) {
    guard !forgotten else { return }
    var next: [String: [RelayNode]] = [:]
    for machine in machines {
      let id = machine.id.lowercased()
      guard isMachineId(id), !machine.nodes.isEmpty, next[id] == nil else { continue }
      next[id] = machine.nodes
    }
    book = next
    loadDue = now() + Self.staleMs
  }

  /** Signed out: no machine's nodes, and no pass, are kept for whoever signs in next. */
  public func forget() async {
    forgotten = true
    book = [:]
    unhealthy = [:]
    loading?.cancel()
    await passes.clear()
  }

  /** The node this machine's new sealed session goes to; nil for the registry. */
  public func node(for machine: String) async -> RelayNode? {
    guard !forgotten else { return nil }
    await refreshIfDue()
    let id = machine.lowercased()
    guard !forgotten, let node = book[id]?.first else { return nil }
    if let until = unhealthy[key(id, node.id)], now() < until { return nil }
    return node
  }

  /** This node failed this machine: the registry carries the machine's new sessions for a minute. */
  public func markUnhealthy(machine: String, node: String) {
    unhealthy[key(machine.lowercased(), node)] = now() + Self.unhealthyMs
  }

  private func key(_ machine: String, _ node: String) -> String {
    "\(machine)\n\(node)"
  }

  private func refreshIfDue() async {
    guard let load, now() >= loadDue else { return }
    if let loading { return await loading.value }
    let task = Task {
      let rows = await within(Self.loadSeconds) { await load() }
      self.loaded(rows)
    }
    loading = task
    await task.value
    loading = nil
  }

  private func loaded(_ rows: [WatchMachine]?) {
    guard let rows else {
      loadDue = now() + Self.restMs
      return
    }
    note(rows)
  }
}
