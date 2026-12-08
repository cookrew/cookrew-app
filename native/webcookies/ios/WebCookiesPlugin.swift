import WebKit

// The web views' cookies on iOS (native/webcookies): MyGo 0.10 has none on phones.
// The app's web views use the default website data store; set takes cookies as JSON
// for one page address, list answers that address's cookies with their attributes.
final class WebCookiesPlugin: MyGoPlugin {
    func call(_ method: String, _ args: [String: Any], _ reply: @escaping PluginReply) {
        let store = WKWebsiteDataStore.default().httpCookieStore
        guard let urlText = args["url"] as? String, let url = URL(string: urlText), let host = url.host?.lowercased() else {
            reply(.failure(PluginFailure("Failed", "no url")))
            return
        }
        switch method {
        case "set":
            let cookies = (args["cookies"] as? [[String: Any]] ?? []).compactMap { c -> HTTPCookie? in
                guard let name = c["name"] as? String, let value = c["value"] as? String else { return nil }
                let domain = (c["domain"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? host
                var p: [HTTPCookiePropertyKey: Any] = [.name: name, .value: value, .domain: domain, .path: (c["path"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "/"]
                if let expires = c["expires"] as? Double, expires > 0 { p[.expires] = Date(timeIntervalSince1970: expires) }
                if c["secure"] as? Bool == true { p[.secure] = "TRUE" }
                if c["httpOnly"] as? Bool == true { p[HTTPCookiePropertyKey("HttpOnly")] = "TRUE" }
                if let same = c["sameSite"] as? String, !same.isEmpty { p[.sameSitePolicy] = same.lowercased() }
                return HTTPCookie(properties: p)
            }
            let group = DispatchGroup()
            for cookie in cookies {
                group.enter()
                store.setCookie(cookie) { group.leave() }
            }
            group.notify(queue: .main) { reply(.success(["set": cookies.count])) }
        case "list":
            store.getAllCookies { all in
                let mine = all.filter { c in
                    let d = c.domain.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "."))
                    return host == d || host.hasSuffix("." + d)
                }
                let out: [[String: Any]] = mine.map { c in
                    var o: [String: Any] = ["name": c.name, "value": c.value, "domain": c.domain, "path": c.path, "secure": c.isSecure, "httpOnly": c.isHTTPOnly]
                    if let e = c.expiresDate { o["expires"] = e.timeIntervalSince1970 }
                    if let s = c.sameSitePolicy { o["sameSite"] = s.rawValue }
                    return o
                }
                reply(.success(["cookies": out]))
            }
        default:
            reply(.failure(PluginFailure("NoMethod", method)))
        }
    }
}
