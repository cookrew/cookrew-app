package dev.mygo

import android.webkit.CookieManager
import android.webkit.WebStorage
import androidx.webkit.CookieManagerCompat
import androidx.webkit.WebViewFeature
import org.json.JSONArray
import org.json.JSONObject

// The web views' cookies on Android (native/webcookies): MyGo 0.10 has none on phones.
// set takes Set-Cookie lines for one page address; list answers the page's cookies as
// Set-Cookie lines with their attributes (androidx.webkit getCookieInfo), or, on a
// WebView without it, as name=value pairs; clear leaves no site's cookies or storage.
class WebCookiesPlugin : MyGoPlugin {
    override fun call(method: String, args: JSONObject, reply: PluginReply) {
        val cm = CookieManager.getInstance()
        cm.setAcceptCookie(true)
        // Sign-out: every site's cookies, and the page storage of every origin. Called on the UI
        // thread, where both must be.
        if (method == "clear") {
            WebStorage.getInstance().deleteAllData()
            cm.removeAllCookies {
                cm.flush()
                reply.success(JSONObject().put("cleared", true))
            }
            return
        }
        val url = args.optString("url")
        if (url.isEmpty()) {
            reply.failure(PluginFailure("Failed", "no url"))
            return
        }
        when (method) {
            "set" -> {
                val lines = args.optJSONArray("lines") ?: JSONArray()
                if (lines.length() == 0) {
                    reply.success(JSONObject().put("set", 0))
                    return
                }
                var left = lines.length()
                var set = 0
                for (i in 0 until lines.length()) {
                    cm.setCookie(url, lines.getString(i)) { ok ->
                        if (ok) set += 1
                        left -= 1
                        if (left == 0) {
                            cm.flush()
                            reply.success(JSONObject().put("set", set))
                        }
                    }
                }
            }
            "list" -> {
                val out = JSONArray()
                if (WebViewFeature.isFeatureSupported(WebViewFeature.GET_COOKIE_INFO)) {
                    for (line in CookieManagerCompat.getCookieInfo(cm, url)) out.put(line)
                    reply.success(JSONObject().put("lines", out).put("full", true))
                } else {
                    (cm.getCookie(url) ?: "").split(";").map { it.trim() }.filter { it.contains("=") }.forEach { out.put(it) }
                    reply.success(JSONObject().put("lines", out).put("full", false))
                }
            }
            else -> reply.failure(PluginFailure("NoMethod", method))
        }
    }
}
