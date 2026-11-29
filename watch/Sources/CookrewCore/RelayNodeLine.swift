import Foundation

// ONE SEALED SESSION'S LINE THROUGH A STANDALONE RELAY NODE (the console's twin is
// src/renderer/src/path/relay-node-line.ts).
//
// Every request of the session (hello, finish, up, down) goes to
// `<node origin>/api/m/<machine>/~seal/…`, with the caller pass in
// `x-cookrew-session` and nothing else of the account's: no Authorization, no
// cookie, no redirect followed. Only ~seal/ routes are carried; anything else is
// refused here before it leaves.
//
// WHAT COUNTS AGAINST THE NODE: no answer, a redirect, any 5xx, its own 403s
// (`sealed-only`, `bad_origin`), its own 404 (`not_found`, after which the pass is
// let go: it may predate this machine joining the account), and a 401 on a pass
// minted afresh after a first 401. Then the line throws `RelayNodeFailed` and the
// node is passed over for this machine for a minute (RelayNodeBook). Anything
// else is the Mac's answer, carried through, refusals too.
//
// Before the session is open, WatchSealer takes `RelayNodeFailed` as "the
// registry, once" (WatchSeal.swift). Part-way, it is a failed request like any
// other; the session's own recovery ends it, and the next one opens at the registry.

/** The node did not carry this request, so nothing of it reached the Mac through the node. */
public struct RelayNodeFailed: Error, Equatable {}

private let nodeRefusals: Set<String> = ["sealed-only", "bad_origin"]
/** Headers a node never sees: the account session's, whatever a caller put there. */
private let neverToANode: Set<String> = [relaySessionHeader, "authorization", "cookie"]
private let wordMax = 16 * 1024

struct RelayNodeLine: Seal2Line {
  let node: RelayNode
  let machine: String
  let book: RelayNodeBook
  let http: URLSession

  private var prefix: String { "\(node.origin)/api/m/\(machine)" }

  /** The session's requests, each at the node. */
  var route: Seal2Route {
    let prefix = prefix
    return Seal2Route(url: { URL(string: "\(prefix)\($0)")! }, headers: [:], line: self)
  }

  private struct Heard {
    let status: Int
    let body: Data
    let stream: URLSession.AsyncBytes?
  }

  private enum Try {
    case answer(Heard)
    case passRefused
    case failed(dropPass: Bool)
  }

  func data(for request: URLRequest) async throws -> (Data, Int) {
    let heard = try await carry(request) { request in
      let (data, response) = try await http.data(for: request, delegate: noRedirects)
      return Heard(status: (response as? HTTPURLResponse)?.statusCode ?? 0, body: data, stream: nil)
    }
    return (heard.body, heard.status)
  }

  func down(for request: URLRequest) async throws -> (URLSession.AsyncBytes?, Int) {
    let heard = try await carry(request) { request in
      let (bytes, response) = try await http.bytes(for: request, delegate: noRedirects)
      let status = (response as? HTTPURLResponse)?.statusCode ?? 0
      if status == 200 { return Heard(status: status, body: Data(), stream: bytes) }
      // Not the line down: only its words are wanted, and only so many.
      var body = Data()
      for try await byte in bytes {
        body.append(byte)
        if body.count >= wordMax { break }
      }
      return Heard(status: status, body: body, stream: nil)
    }
    return (heard.stream, heard.status)
  }

  /** One request at the node, its pass renewed once on a 401. */
  private func carry(_ request: URLRequest, _ send: (URLRequest) async throws -> Heard) async throws -> Heard {
    guard let url = request.url?.absoluteString, url.hasPrefix("\(prefix)/~seal/") else { throw RelayNodeFailed() }
    // No pass to be had: nothing went to the node, and nothing is held against it.
    guard let pass = await book.passes.get(node: node.id, origin: node.origin) else { throw RelayNodeFailed() }
    switch try await attempt(request, pass: pass, send) {
    case let .answer(heard):
      return heard
    case let .failed(dropPass):
      if dropPass { await book.passes.drop(node: node.id, pass: pass) }
      return try await failed()
    case .passRefused:
      await book.passes.drop(node: node.id, pass: pass)
    }
    guard let again = await book.passes.get(node: node.id, origin: node.origin) else { return try await failed() }
    switch try await attempt(request, pass: again, send) {
    case let .answer(heard):
      return heard
    case let .failed(dropPass):
      if dropPass { await book.passes.drop(node: node.id, pass: again) }
      return try await failed()
    case .passRefused:
      await book.passes.drop(node: node.id, pass: again)
      return try await failed()
    }
  }

  private func failed() async throws -> Heard {
    await book.markUnhealthy(machine: machine, node: node.id)
    throw RelayNodeFailed()
  }

  private func attempt(_ request: URLRequest, pass: String, _ send: (URLRequest) async throws -> Heard) async throws -> Try {
    var ask = request
    ask.httpShouldHandleCookies = false
    for name in (request.allHTTPHeaderFields ?? [:]).keys where neverToANode.contains(name.lowercased()) {
      ask.setValue(nil, forHTTPHeaderField: name)
    }
    // Last: nothing a caller passed may stand in for the pass.
    ask.setValue(pass, forHTTPHeaderField: relaySessionHeader)
    let heard: Heard
    do {
      heard = try await send(ask)
    } catch {
      // Let go on purpose (the session closing): not the node's failing.
      if error is CancellationError || (error as? URLError)?.code == .cancelled || Task.isCancelled { throw error }
      return .failed(dropPass: false)
    }
    if heard.status == 401 { return .passRefused }
    if heard.status == 0 || (300 ..< 400).contains(heard.status) || heard.status >= 500 { return .failed(dropPass: false) }
    let word = ((try? JSONSerialization.jsonObject(with: heard.body)) as? [String: Any])?["error"] as? String
    if heard.status == 403, let word, nodeRefusals.contains(word) { return .failed(dropPass: false) }
    if heard.status == 404, word == "not_found" { return .failed(dropPass: true) }
    return .answer(heard)
  }
}
