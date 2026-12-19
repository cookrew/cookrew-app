# 远程浏览器卡「在系统浏览器打开」：FTPS vs DNS 子域名

owner 12-19 21:37：「原生桌面和console也要实现一下在系统浏览器打开的功能，如果是本地文件可以走ftps把文件拿到，或者和coboard一样走DNS，对比一下方案」。owner 23:43 要求出两份对比方案。

初稿：scratchpad/remote-parity/open-in-browser-ftps-vs-dns.md（总控）。这是终稿，由线程 mxul6kf772gz07zgdt8 核实并实现，分支 feat/open-in-browser。
标注：**[码]** 读代码确认；**[测]** 实测；**[推]** 推断，未验证。

## 0. 现状（核实过）

- ↗ 按钮已有三处，校验都走 `m17CanonicalExternalURL`，它是 `src/shared/external-url.ts · canonicalExternalUrl` 的 Go 版本。只放 http、https 和浏览器能渲染的 `file:`（html/pdf/图片/文本等 21 种扩展名），最后调 `mygo.Shell.OpenExternal`。**[码]**
  - 卡头 `p4ExternalButton`：browser_row.go:97。
  - 页面右下 `m17ExternalButton`：browser_layer.go:298、todo_rail.go:265。
- 判断远近只看 `isRemote()`（more_menu.go:40）：source 有 `LaunchSettings` 的就是本机 daemon。**[码]**
- **原生桌面 app 永远只显示自己这台机器**：console_native.go 原话是「the desktop app is never the console」。所以桌面卡里的 `file://` 和 `127.0.0.1` 本来就是本机，交给系统浏览器是对的，桌面不用改。**[码]**
  - 例外是桌面的 guest 模式（p6_machine_guest.go，在桌面里看另一台机器的页面），那里的按钮属于 guest 页面自己。**[推]** 本轮没碰，待核。
- 会出错的是 **console（wasm 网页）和手机 app**：两边都把远程 Mac 卡的 URL 当本机地址打开。**[码]**
  - wasm 的 `OpenExternal` 就是 `window.open(url,"_blank","noopener")`（mygo internal/web/web.go:515）。远程的 `127.0.0.1:5173` 会打开**用户自己电脑**上的端口，`file:///Users/…` 会被浏览器直接拦下，点了没有反应。
  - 手机是 `p4ExternalOpenMode(true, …)`，固定走 bridge，问题一样。
- **console 没有下载入口**：artifact_sheet.go 的 `canSave()` 写死了 `runtime.GOOS != "js"`，保存只能写 `~/Downloads`。**[码]**
- **FTPS 已经有了**（owner 12-10）。**[码]**
  - 位置：src/main/ftp/*，门只绑 127.0.0.1:8621，证书在 ~/.cookrew/ftp-certs；客户端是 native/core/ftps。
  - 外部机器只能通过账号的 seal/2 加密流（kind "ftp"）进来，TLS 端到端。
  - console 已经接好了（console_app.go:330 `remote.FTP` → `Relay.OpenSealed`），手机和 console 打开 Shelf 文件靠的就是它（file_view.go，上限 25 MiB，按 sha256 校验）。
  - **它的目录只有 file artifact**（artifacts-volume.ts：`/<workspace>/<name>`，「Nothing outside the store is ever read」）。随便一个 `file:///path` 它拿不到。
- **coboard 走的不是 DNS**。**[测]** note.cookrew.dev 在公网是 NXDOMAIN（总控用 DoH 实测）。**[码]** coboard 走的是 loopback 转发。
  - Mac 端：loopback-forward.ts 和 loopback-live.ts，`POST /api/loopback/<port>[/live]`。只转发到本机 127.0.0.1，端口 ≥ 1024 且不能是 Cookrew 自己的。只给 owner 的设备，明文 relay 线路上拒绝。请求体上限 20 MiB，超时 30 s，live 路由按 SSE 流式传。
  - 手机端：phone_loopback.go（只编进 android/ios），在手机自己的 127.0.0.1 起一个同端口代理。只认卡片 webview 里的 HttpOnly 密钥 cookie，其他 app 进不来。
  - **不支持 WebSocket**：源码注释写明「HTTP only: a websocket … is not carried yet」，`upgrade` 头在 DROP 列表里被丢掉。
- **真正的「DNS」基础设施其实也有，只是没被 coboard 用**。**[测]** `d.cookrew.dev` 由 registry 自己做权威 DNS，DoH 查到 NS 是 ns1–3.d.cookrew.dev，SOA 的 TTL 是 5。**[码]**
  - `<ip用横线>.<deviceId>.d.cookrew.dev` 解析到 Mac 签名 reach card 里公布过的地址（dns-zone.ts），每台 Mac 有自己的 `*.<deviceId>.d.cookrew.dev` 通配证书（names.ts · wildcardFor）。
  - 用途是让手机用 HTTPS **直连** Mac 的局域网或 Tailscale 地址，不经过 relay。

## 1. 按三种 URL

| URL | 原生桌面（本机） | console 网页 / 手机（远程 Mac） |
|---|---|---|
| 公网 http(s) | 系统浏览器直接打开（已是如此） | 系统浏览器直接打开：公网地址和在哪台机器上打开无关 |
| 远程 Mac 的 `localhost` / `127.0.0.1` / `[::1]` / `*.localhost` | 本机就是那台 Mac，直接开 | 要转发。方案 A 不管这一项，方案 B 管（见下） |
| 远程 Mac 的局域网地址（192.168/10/172.16–31/*.local） | 直接开 | 在同一个局域网里能打开，不在就打不开。只是连不上，没有危害，照常放行，tooltip 提示一句 |
| 远程 Mac 的 `file://` | 直接开（已是如此，只放浏览器能渲染的类型） | 是 file artifact：经 FTPS 拿到字节，**下载到本机**，或在卡里看。不是 artifact：拿不到，按钮置灰并说明原因 |

## 2. 两份方案

### 方案 A：FTPS 取文件（加上已有的 loopback 转发做补充）

- 覆盖面：只管 `file://`，而且只限 file artifact。单个文件可以（PDF、图片、单页 HTML），HTML 里的相对资源、开发服务器都不行。
- console 能不能用：**能**。浏览器早就不支持 `ftp://`，但这条路不靠浏览器的 FTP：wasm 里的 Go `core/ftps` 跑在加密流上，不开任何 socket，console 现在就是这样取 Shelf 文件的。取到的字节用 Blob 交给浏览器下载。
- 要新增的服务：**无**。
- 安全：没有新增入口。FTP 门只绑 loopback，只能经过 seal，只读 store。下载的东西交给浏览器的下载器，不会被执行；Windows 的 ShellExecute 那条红线碰不到，因为不调 OpenPath。
- 开发服务器 Host 校验：不涉及。
- 大文件：卡内预览上限 25 MiB；下载要先整个读进内存（fileBytes 用 bytes.Buffer），几百 MB 会很吃内存 **[推]**。大文件之后要改成流式写 Blob 或 OPFS。
- 缺口：
  1. 不是 artifact 的 `file://` 拿不到。要补，得让 Mac 端先把这个文件「收进 store」变成 artifact（复用 storeFile 和 keep），由 owner 的设备发起，而且只收浏览器能渲染的类型。这扩大了能读的范围，要单独评审，本轮不做。
  2. 远程 localhost 管不了。

### 方案 B：DNS 子域名 + HTTPS 转发（真正「走 DNS」）

console 想在系统浏览器里打开远程 localhost，只有这一条路：网页开不了本机端口，手机那套 loopback 代理在网页里没法用。

有两种做法：

**B1 直连名字（复用 d.cookrew.dev）**。名字形如 `p5173--192-168-2-40.<deviceId>.d.cookrew.dev`，系统浏览器用 HTTPS 直连 Mac 的局域网或 Tailscale 地址。Mac 自己的 HTTPS 监听器（已经用通配证书）按 Host 第一段拿到端口，转发给 127.0.0.1:5173。
- 好处：TLS 终结在 Mac 本身，relay 碰不到明文，符合 12-08「sealed-only」。证书、DNS 现成。
- 改动：
  - registry：dns-zone 要认 `p<port>--` 前缀，只取 IP 部分。
  - daemon：HTTPS 监听器按 SNI 和 Host 分流到 loopback 代理，要加令牌门。
- 覆盖面：浏览器必须直接连得到 Mac（同一个局域网，或者装了 Tailscale）。在外面就打不开。

**B2 公网转发（relay 出口）**。`https://<令牌>.v.cookrew.dev`，加通配 DNS、通配证书，relay 收到后经 seal 流转给 Mac 的 loopback。
- 覆盖面：任何网络都能开。
- 代价：relay 要终结 TLS 才能按 Host 转发，等于明文过 relay，**违反 12-08 sealed-only**。除非 relay 只做 SNI 透传（TCP），证书放在 Mac 上，那就变成 B1 的证书加 relay 的 TCP 隧道 **[推]**。
- 要新增：Cloudflare 通配记录、通配证书、relay 的 HTTP/WS 或 SNI 透传、令牌签发。线上 relay 和 CF 都要改，按规则**只出设计**。

两种做法共同的安全要求：
- **令牌**：Mac 签发短期、一次性的 claim 令牌，绑定 owner、端口、到期时间（≤ 5 分钟）。第一次请求 `/__cookrew/claim?t=` 时种下 HttpOnly、Secure、SameSite=Lax 的 cookie，然后 302 去掉令牌。默认不能分享：cookie 只在这一个浏览器里有，链接转给别人没用。
- **cookie 隔离**：每个「机器+端口」一个子域名，绝不能落在 console.cookrew.dev 或 *.cookrew.dev 的父域 cookie 作用域里。console 的登录态存在 localStorage，加上 auth 的 cookie，都不能让被转发的页面摸到。所以 B2 要用单独的注册域，或者确认 cookrew.dev 上没有 Domain=.cookrew.dev 的 cookie **[待核]**。
- **开发服务器 Host 校验**：vite 默认的 `allowedHosts` 会拒绝陌生的 Host。转发时 Host 改写成 `127.0.0.1:<port>`（upstreamHeaders 已经这么做），但页面里写死的绝对地址 `http://localhost:5173/…` 还是会跳出去。OAuth 回调的域名也对不上。
- **WebSocket**：HMR 要用，loopback 转发现在不支持，B1 和 B2 都得补。
- **大文件**：走流式（live 路由已经是），没有 20 MiB 的整包上限问题；B2 所有流量都绕 relay，费用和延迟都要算进去 **[推]**。

### 对比

| | A FTPS | B1 直连名字 | B2 公网 relay |
|---|---|---|---|
| 远程 file artifact | ✅ 下载 / 卡内看 | ✅（也能用，不过 A 就够了） | ✅ |
| 远程 file 非 artifact | ❌（要先收进 store） | ❌（同左） | ❌（同左） |
| 远程 localhost | ❌ | ✅ 仅同网 / Tailscale | ✅ 任何网络 |
| console 能用 | ✅ | ✅ | ✅ |
| 新服务 | 无 | registry DNS 规则 + daemon 分流 | CF 通配 + 证书 + relay + 令牌 |
| 安全面 | 不变 | 小：TLS 终结在 Mac | 大：违反 sealed-only，除非 SNI 透传 |
| 本轮能独立落地 | ✅ | ❌（要改 registry） | ❌（要改线上） |

## 3. 建议

1. **现在落地（本分支）**：
   - 公网 http(s)：所有表面都交给系统浏览器。
   - 远程 file artifact：↗ 改成打开 artifact sheet，走 FTPS 取字节，console 加上「Save」（浏览器下载）。
   - 远程 localhost 和非 artifact 的 file：按钮置灰，tooltip 说清楚为什么，不再打开错误的本机地址。
   - 桌面（本机）行为一点不变。
2. **下一步选 B1**：现成的 d.cookrew.dev 加 Mac 自己的通配证书，TLS 不出 Mac，安全面最小。先做 HTTP，再补 WS（loopback 转发也要补）。registry 的改动给 owner 看过再上。
3. **B2 先不做**：除非 owner 明确要「在外面用 console 在系统浏览器里开远程 localhost」，而且接受 relay 改成 SNI 透传。
4. **手机**：远程 localhost 可以接近零成本地复用 phone_loopback.go 的 claim-token 变体（手机 app 本来就在本机起代理，系统浏览器拿一次性令牌换 cookie）。放到下一步。

## 4. 本分支实现

- `native/app/open_external_plan.go`：`externalPlan(raw, remote, fileCard)` 把 URL 分成 open、artifact、loopback、remote-file、none 几类，每类带一句说明。只会在 `m17CanonicalExternalURL` 的基础上收紧，绝不放宽，所以 app 和 daemon 的白名单仍然一致。
- ↗ 三个入口都改走它；远程的 file artifact 走 `openArtifact`。
- console 的 Save：`saveBytes` 在 js 下用 Blob 加 `<a download>`，原生照旧写 `~/Downloads`。
- 测试：`open_external_plan_test.go`。
