import Foundation

// A STANDALONE RELAY NODE, AS THE WATCH MAY TAKE ONE (the console's twin is
// src/renderer/src/path/relay-node-origin.ts).
//
// The registry names, in each row of GET /v2/me/desktops, the nodes the Mac
// holds a line at: `nodes: [{ id, origin }]`. An origin is taken only when it is
// an exact https origin with nothing a URL parser would have to tidy up: no path,
// query, fragment, credentials, default port spelled out, capitals or a trailing
// dot. Plain http only on a loopback name, a test's node. Anything else is no
// node at all, never a guess at one.

/** One node a machine holds a line at. */
public struct RelayNode: Equatable, Sendable {
  public let id: String
  public let origin: String

  public init(id: String, origin: String) {
    self.id = id
    self.origin = origin
  }
}

/** Longer than any host name can make an origin. */
private let originMax = 256
private let nodeIdPattern = try! NSRegularExpression(pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
private let hostPattern = try! NSRegularExpression(pattern: "^[a-z0-9.-]+$")
private let loopbackPattern = try! NSRegularExpression(pattern: "^(localhost|[a-z0-9-]+\\.localhost|127\\.0\\.0\\.1)$")
private let machineIdPattern = try! NSRegularExpression(pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")

private func matches(_ pattern: NSRegularExpression, _ text: String) -> Bool {
  pattern.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil
}

/** The origin exactly as given when it is one a node may have; nil otherwise. */
public func readNodeOrigin(_ value: String) -> String? {
  guard !value.isEmpty, value.utf8.count <= originMax, let parts = URLComponents(string: value) else { return nil }
  guard let scheme = parts.scheme, let host = parts.percentEncodedHost, matches(hostPattern, host), !host.hasSuffix(".") else { return nil }
  guard parts.percentEncodedUser == nil, parts.percentEncodedPassword == nil, parts.percentEncodedPath.isEmpty,
    parts.percentEncodedQuery == nil, parts.percentEncodedFragment == nil
  else { return nil }
  guard scheme == "https" || (scheme == "http" && matches(loopbackPattern, host)) else { return nil }
  let canonical = "\(scheme)://\(host)" + (parts.port.map { ":\($0)" } ?? "")
  let defaultPort = scheme == "https" ? 443 : 80
  return canonical == value && parts.port != defaultPort ? value : nil
}

func isRelayNodeId(_ value: String) -> Bool {
  matches(nodeIdPattern, value)
}

func isMachineId(_ value: String) -> Bool {
  matches(machineIdPattern, value)
}

/** The machine a relay road names (`…/api/m/<machine id>`), lower-cased; nil when it names none. */
public func relayMachineId(_ base: URL) -> String? {
  let parts = base.path(percentEncoded: true).split(separator: "/")
  guard let at = parts.lastIndex(of: "m"), at >= 1, parts[at - 1] == "api", parts.indices.contains(at + 1), at + 2 == parts.count else { return nil }
  let id = parts[at + 1].lowercased()
  return isMachineId(id) ? id : nil
}

/** One entry of a row's `nodes`, read so that a wrong type drops the entry, never the row. */
struct RelayNodeEntry: Decodable {
  let node: RelayNode?

  private enum Keys: String, CodingKey { case id, origin }

  init(from decoder: Decoder) throws {
    let entry = try? decoder.container(keyedBy: Keys.self)
    let id = (try? entry?.decodeIfPresent(String.self, forKey: .id)) ?? nil
    let origin = (try? entry?.decodeIfPresent(String.self, forKey: .origin)) ?? nil
    guard let id, isRelayNodeId(id), let origin, let exact = readNodeOrigin(origin) else {
      node = nil
      return
    }
    node = RelayNode(id: id, origin: exact)
  }
}
