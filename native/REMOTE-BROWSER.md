# 远程浏览器卡：A 串流（H.264）vs B 原生 web view + cookie 复制

owner 12-19 21:25：「同样地用 h.264 优化远程浏览器，之前远程浏览器走原生 app 登录然后 cookies 复制的方案，看看两种方案对比」；23:43「出两份对比方案」。
基线 origin/dev 5e426bee4（0.8.150）。初稿是总控写的 `scratchpad/remote-parity/remote-browser-A-vs-B.md`，这里用实测结果修正了它。
标记：**[实测]** 真机日志或本机跑出来的；**[代码]** 读源码得出的；**[事故]** 提交记录里写下的真机问题；**[推断]** 没测过。

## 两种方案

- **A · 串流（一份会话）**：页面只在 Mac 上那张卡的 headless Chrome 里跑。观看端收到的是画面：JPEG（`Page.startScreencast`），或者同一批帧交给 cast-encoder 再编成 H.264。输入走 cast 通道回到 Mac。
- **B · 原生 web view + cookie 复制（云窗，Kumomado 的设计）**，链路：
  - `src/main/card-signin.ts`：`GET /api/browser/<card>/signin` 返回卡片的网址，加上**这个站点**的 cookie（卡自己的，再补上 sign-in jar 里卡缺的）和这个 origin 的 localStorage。`POST` 把手机上站点持有的 cookie 写回卡的 Chrome（卡没在运行就写进 vault）和 jar。
  - `native/native_pages_phone.go`：手机原生 app 用系统 web view 打开，用的是手机自己的 UA、排版和网络。cookie 在页面加载前设好，localStorage 在文档开始时写入。页面稳定后推回一次，关掉时再推一次。`cardFollows=false`：Mac 的 Chrome 只接收登录状态，不跟着手机的操作走。
  - `src/main/native-card-cookies.ts` 加 `native/app/native_page.go`：桌面 MyGo app 用 WKWebView 显示本机的卡，和卡的 Chrome 双向同步 cookie。桌面上 `cardFollows` 为 true。
  - `signin-jar.ts`、`signin-share.ts`、`signin-jar-sync.ts`：owner 的所有卡共用一份登录 jar，每分钟扫一遍；Mac 之间端到端同步（X25519 加 AES-256-GCM，registry 只存密文）。
  - 门禁（`mobile-api.ts`）：只给 owner 本人，不走明文 relay 线路（`sealed-only`），只给当前站点的 cookie，分区（partitioned）cookie 不给。

## 现在各端用的是哪个 [代码]

| 观看端 | 浏览器卡怎么显示 | 依据 |
|---|---|---|
| 手机原生 app（iOS/Android） | **A（12-20 起默认）**。B 改成页面右下角的显式按钮「Phone browser」（回 A 是「Mac's page」），按卡记住到 app 关闭。签到交接一打开就回 A。见文末「12-20 默认走串流」 | `app/phone_page_choice.go`、`native_pages_phone.go` 的 `cardOptIn`。owner 12-20 02:05「默认走串流」，取代 12-08 的「网页走 cookies 复制」 |
| 桌面 MyGo app 看本机的卡 | **B 的桌面版**（WKWebView） | `native_page.go`。owner 12-07：「desktop 始终使用 webview 渲染，不走回退」 |
| 桌面 MyGo app 看远程 Mac 的卡 | A。0.8.142 起能收 H.264（h264dec） | `REMOTE-H264.md` |
| 网页 console（wasm） | A，**只有 JPEG**（js/wasm 下 `h264dec.Available()==false`）。B 用不了：浏览器里没有能塞 cookie 的 web view | `REMOTE-H264.md`、`core/source/card_cookies.go` |
| agent | 一直是 Mac 上的 Chrome | — |

**浏览器卡的 H.264 编码端已经接好，初稿里「没有完全用上」这一条要改** [代码]：
- 浏览器卡和桌面卡用的是同一个 `castEncoder`：`src/main/index.ts:8943` 的 `shellCastEncoderFor(app) ?? createCastEncoder(...)` 同时传给了 `createBrowserCast` 和 `createLayoutRoute`。所以 0.8.142 起，MyGo 下浏览器卡的 H.264 观看者用的也是 VideoToolbox。
- 码率跟线速（VideoOut 的 aimKbps）在两者共用的 `CastViewer`/`cast-video-out.ts` 里。
- H.264 观看者在时提高源画质：浏览器卡也有，`headless-chrome.ts` 的 `preferSourceQuality` 会把 screencast 改成 q90 重新开始，观看者走后还保持 10 秒。源尺寸是视口乘 scale，H.264 观看者的源宽是 768，JPEG 是 384。
- 缺的是**观看端和测量**，见文末。

## 真机数字 [实测]

来源：`~/.cookrew/logs/cast-stats.jsonl*`，共 1833 条，**时间是 11-24 到 12-08**（初稿写的「12-18 真机统计」不对），全部是浏览器卡，都是 React 网页 console 或手机网页上报的。fps = 帧数 ÷ 统计窗口；输入延迟只算有输入的窗口；表里都是中位数。

| codec | 线路 | 条数 | fps | 输入→画面 p50 | 每帧 KB | kbps | 源宽 |
|---|---|---|---|---|---|---|---|
| h264 | link（直连） | 193 | **16.0** | **53 ms** | 8.1 | 68 | 768 |
| h264 | relay | 1157 | 1.6 | 183–285 ms | 2.5–9.6 | 14–23 | 768 |
| h264 | stun | 228 | 1.2–1.8 | 537–578 ms | 7–10 | 13–16 | 768 |
| jpeg | link | 47 | 6.0 | 33 ms | 27.3 | 137 | 384 |
| jpeg | relay | 84 | 0.4–1.6 | 280–1029 ms | 19–45 | 25–30 | 384 |
| jpeg | stun | 62 | 1.6 | 165 ms | 26.7 | 39 | 384 |

- 12-02 之前的 h264 来自 Electron 版（隐藏窗口里跑 WebCodecs）。12-02 换成 MyGo 后编码窗口成了空 shim，从那以后全部变成 JPEG，直到 0.8.142。
- **12-08 之后一条记录都没有**。只有 React 的 `cast-stats-meter.ts` 会发 `stats`；MyGo 原生 app 和 wasm console 都不发（在 `native/` 里搜 `cast-stats|castStats`，结果为 0），另外手机 app 上的网页 12-08 起改走 B。所以 **0.8.142 的 VideoToolbox 在浏览器卡上实际跑出多少 fps，目前没有数据**。
- 初稿里的「1.8–3.7 Mbit/s」是桌面卡 2560 源、30 fps 时的数。浏览器卡实测码率低得多（68 kbps），因为源只有 768 宽，而且多数时间画面不动。

## 按站点的回写结果 [实测，本机 fixture]

脚本：`scratchpad/remote-parity/cookie-matrix.ts`。用了两个隔离的 headless Chrome：
- 「手机」：iPhone UA，`*.test` 解析到局域网 IP 192.168.2.13；
- 「Mac 卡」：桌面 UA，`*.test` 解析到 127.0.0.1。

服务端看到的是两个不同的 IP。两边之间只调 B 链路里真实的函数：`writeCardSignin`、`readCardSignin`、`siteCookies`、`vaultCookieFrom`、`cookieParamFor`、`READ_STORAGE_SCRIPT`。每个站点各用一对全新的 Chrome，12-19 23:47 跑的，全程 27 秒。

| 站点类型（对应的真实站点） | A：Mac 上登录、Mac 上看 | B 回写：手机登录 → Mac 卡 | B 打开：Mac 卡 → 手机 |
|---|---|---|---|
| 纯 cookie，HttpOnly、Secure、`__Host-`，会话 cookie（GitHub） | 登录 | **登录**（1/1） | **登录** |
| 持久 cookie，Max-Age 30 天（「记住我」） | 登录 | **登录** | **登录** |
| 跨子域登录，Domain=multi.test（阿里云） | 登录 | **登录** | **登录** |
| localStorage 令牌（Telegram Web、很多 SPA） | 登录 | **未登录**（no-token） | **登录**（带过去 1 条 LS） |
| IndexedDB 令牌（Firebase Auth、WhatsApp Web） | 登录 | **未登录** | **未登录** |
| 会话绑定 UA（Cloudflare `cf_clearance`） | 登录 | **未登录**（ua-mismatch） | **未登录** |
| 会话绑定 IP（部分银行、云控制台） | 登录 | **未登录**（ip-mismatch） | **未登录** |

怎么读这张表：
- A 在 7 种站点上全部能登录：只有一份会话，不存在「搬过去」这一步。
- B 的 cookie 本身搬得很完整：各站点都是 1/1，HttpOnly、`__Host-`、会话 cookie、跨子域都没有丢。
- **localStorage 只能单向搬**：Mac → 手机能带（5d5e0df64），手机 → Mac 带不回去，因为 `POST /signin` 只收 cookie。所以把令牌存在 localStorage 的站点，**在手机上登录后，Mac 卡（agent）还是未登录**。这是能改的缺口（见文末）。
- IndexedDB、Service Worker、sessionStorage 两个方向都搬不了。
- 绑 UA 和绑 IP 两行是我按策略写的模型站点，「会失败」是按设计必然的。实测验证的是 B 链路**没有任何补偿手段**：手机 UA 和 IP 不同，cookie 搬过去也会被拒。真实站点有没有、在多大程度上这么绑，**没有拿真实账号测**（Google 的 DBSC、银行风控）[推断]。
- 局限：「手机」这边是 Chrome 装成手机 UA，不是 WebKit。webcookies 插件读写系统 cookie 存储这一步（b5c6a17b7 那种 host-only 误读）不在这次测试范围内。

## 维度对比（修正版）

| 维度 | A 串流（一份 Chrome） | B 原生 web view + cookie 复制 |
|---|---|---|
| 会话一致性 | 只有一份：人和 agent 看的是同一个页面、同一个标签、同一份表单状态 | 两份会话，靠复制对齐。实测 7 种站点里有 3 种回写后 Mac 卡仍是未登录（LS、IDB、UA/IP 绑定，见上表）。注销不会同步（signin-jar：「a sign-out does not travel」）。页面状态不同步（手机上 `cardFollows=false`） |
| 登录：2FA 推送 | 只有一个待确认的登录，不会和别的登录抢 [推断，纯 A 的 2FA 没在真机上跑过] | 出过事故，已修：S24 上的 GitHub 2FA 0.5 秒就失败，因为 Mac 的 Chrome 跟着加载了同一个待确认的登录（efe5fbc26）；host-only cookie 被读成 domain cookie，出现两份 `_gh_sess`（b5c6a17b7）[事故] |
| 12-10 那次 revert | 624d250df 撤掉的是「桌面会话唯一」：那一版只能看画面，Mac 拒收手机的 cookie，**但登录界面还在手机 web view 里**。所以手机上通过的 2FA 到不了 Mac。失败原因是这两半拼在一起，**不能说明纯 A 失败** [事故 + 推断] | — |
| 登录：passkey、钥匙串、短信自动填充 | Mac 上的 headless Chrome 没有平台认证器；browser-signin.ts 让它如实说「没有」，网站就会改用别的验证方式。手机钥匙串用不了 [代码] | 初稿说「最好」，要打个折：钥匙串自动填充、短信验证码能用；但第三方 app 里的 WKWebView 调 WebAuthn，要 app 为该域名声明 associated domains，所以**大多数站点的 passkey 在 app 内的 web view 里用不了** [推断，没测] |
| 风控和验证码 | 网站看到的是 Mac 的 IP 加 headless 指纹；UA 和 Client Hints 已经改成如实上报，但风控严的站点更容易出验证码 [推断] | 网站看到的是真手机，最不像机器人 [推断] |
| 安全 | 凭证不离开 Mac，网络上只传像素和输入 | 会话 cookie（包括 HttpOnly 的）会跨设备传输：发到手机，也通过 jar 在各台 Mac 之间同步。传输都加密、只给 owner。手机丢失或越狱时，系统 cookie 存储里的这些 cookie 就能被直接读到 [代码 + 推断] |
| 手感 | 直连时 H.264 16 fps / 53 ms；走 relay 或 STUN 时 1–2 fps / 0.2–0.6 s [实测，Electron 时期]；0.8.142 之后**没有数据** | 原生滚动、原生输入法、和到 Mac 的网络无关 |
| 排版 | 桌面视口，在手机上看要缩放 | 手机 UA，网站会给移动版 |
| 带宽 | 浏览器卡实测 h264 约 14–68 kbps，画面静止时接近 0 | 网页本身走手机自己的网络 |
| 覆盖哪些端 | 所有端都能看，包括 `file:` 页和回环地址的页面 | 只有原生 app，网页 console 用不了 |
| agent 能不能接手 | 人和 agent 可以在同一页上交替操作 | cookie 型站点：页面稳定后会推一次 cookie，agent 不用等人关页面（初稿说要等，不对）。LS、IDB、绑定型站点：agent 接不了手 |

## 建议

两种都留，按用途分，跟初稿一致。改了两处：登录应该默认走哪种；B 回写之后要检查登录态，用数据说话。

1. **人去登录、做 2FA、过验证码 → 默认走 A**。实测里 B 有 3/7 类站点登不进 Mac 卡，而且出过两次 2FA 事故。A 只有一份会话，这几类问题本来就不存在。7a0d7c1f6 在签到交接时已经关掉了 Mac 这边的 cookie 门；它留下的「Still owed」正是：签到交接中的卡在手机上要走 cast。需要真机验证 A 下的 GitHub 2FA 和 Google 登录（S24 和 iPhone 各一次）。
2. **人只是浏览、阅读 → 走 B**。手感和排版是 A 给不了的，会话不一致的代价也小。
3. **B 回写后检查登录态**（初稿第 2 条，保留）：推回 cookie 之后，在 Mac 卡上看 `/me` 类信号判断是否真的登录了；没登上就提示切到 A。
4. **网页 console 只有 A** → wasm 端接上 WebCodecs，才能收 H.264。
5. 卡片菜单分两个入口：「在手机上打开」和「看 Mac 上这一页」（初稿第 3 条，保留）。

## 这条线的实现

| 改动 | 文件 | 结果 |
|---|---|---|
| **原生端上报 cast stats**：格式和规则照搬 React 的 `cast-stats-meter.ts`。记录帧到达、H.264 解码出图、画出或被 web view 接管时跳过、输入；每 5 秒在线路上发一次 `{t:"stats"}`。线路是 `relay`（经 relay 的桥）或 `port`（本机），codec 收到 vframe 后记为 h264。dpr 和 scale 固定报 1（原生端申请视口时不带 scale）。 | `native/app/cast_stats.go`、`cast.go` | MyGo 桌面 app 和 iOS/Android app 看远程卡的数据会重新写进 `~/.cookrew/logs/cast-stats.jsonl`。下一版发出后，0.8.142 以来 VideoToolbox 在浏览器卡上的 fps 和 inputP50 才第一次有数据。wasm console 也走同一套 Go 代码，构建 wasm 时会带上，[推断，没在 wasm 里跑过]。 |
| **localStorage 从手机写回 Mac**：`POST /api/browser/<card>/signin` 新增可选的 `storage`。Mac 端只接收卡片自己 origin 的数据，大小上限沿用读取方向的（`storageFor`：单项 512 KB，总共 2 MB）。等卡的 Chrome 打开到这个 origin 后再写入（`writeStorageScript`），只设置键，不删除。手机在每次推回 cookie 时，顺带读一次页面的 localStorage，有变化才发。 | `src/main/card-signin.ts`、`mobile-api.ts`、`index.ts`、`native/core/source/card_cookies.go`（`CardStorageSave`）、`native/native_seed.go`（`pushStorage`）、`native_pages_desktop.go` | fixture 实测：localStorage 型站点「手机登录 → Mac 卡」从**未登录**变成**登录**。B 回写的成功率从 3/7 提高到 **4/7**。 |

修完以后重跑矩阵（`STORAGE_BACK=1`，12-19 23:57）：

| 站点类型 | A | B 回写（之前 → 之后） | B 打开 |
|---|---|---|---|
| 纯 cookie / 持久 cookie / 跨子域 | 登录 | 登录 → 登录 | 登录 |
| localStorage 令牌 | 登录 | 未登录 → **登录**（1 cookie + 1 LS） | 登录 |
| IndexedDB 令牌 | 登录 | 未登录 → 未登录 | 未登录 |
| 绑定 UA / 绑定 IP | 登录 | 未登录 → 未登录 | 未登录 |

**没做的和原因**：
- 「签到交接中的卡在手机上走 A」：7a0d7c1f6 的 fail-closed 已被 624d250df 整体 revert，owner 当时选的是云窗（B）。要不要按上面的建议改回 A，由 owner 拍板，这条线不擅自改。
- IndexedDB 回写：要序列化任意结构化数据（Blob、CryptoKey 不能导出），跨引擎（WebKit → Chrome）也不保证兼容。不值得做，这类站点直接用 A。
- wasm console 收 H.264（用 WebCodecs 实现 `h264dec`）：工作量大，单独开一条线做。
- 浏览器卡编码端：不用改。`castEncoder`、aimKbps、`preferSourceQuality` 本来就和桌面卡共用（见上文）。

**需要真机确认**：
- 发版后，看 cast-stats 里 `relayed:true` 且 `phone.codec=h264` 的浏览器卡记录，对照上面 Electron 时期的数据（relay 1.6 fps / 285 ms）。
- 在 iPhone 和 S24 上用 Telegram Web 试：手机上登录后，关掉 web view，看 Mac 卡（agent 用的那个）是否已经登录。
- A 方式下的 GitHub 2FA 和 Google 登录（在 Mac Chrome 的画面里完成）。

## 12-20 默认走串流（owner 02:05 拍板）

上面「没做」里的第一条现在做了：手机上浏览器卡默认 A，B 是显式入口。

**和 624d250df 撤掉的那版有什么不同**。12-10 那版失败的三个原因，这次逐条避开：
- 「只能看画面，要先 Take control」→ 这次 A 不加任何控制门，触摸和键盘直接到 Mac（cast 输入路径本来就没有门，9e1f8fb80 起 castOnly 卡就是这样）。
- 「Mac 拒收这张卡的 cookie」（7a0d7c1f6 的 fail-closed）→ 不恢复。cookie 门照旧开着：人选了 B，B 里的登录照样推回 Mac。
- 「登录界面还在手机 web view 里」→ 签到交接一打开，手机的 web view 立刻关掉（关之前把它的 cookie 推回 Mac），卡片回到 A。不会再出现两个浏览器挂着同一个待确认登录（efe5fbc26 那次 2FA 失败的原因）。

**行为**：
- 手机原生 app：浏览器卡默认显示 Mac 上那份 Chrome 的串流。右下角（「Open in your browser」左边）有「Phone browser」按钮，点了改用手机自己的 web view（B，带 cookie，登录照样推回）；B 里同一个位置是「Mac's page」，点了回 A，并马上关掉手机 web view、推回登录。选择按卡记，app 关掉就忘（下次默认还是 A）。
- 签到交接（`cookrew browser handoff`）：卡在交接中时，左上角提示「Sign in here: this is the Mac's Chrome, and the login stays on the Mac.」。「Phone browser」按钮照样在，给 passkey 用（Mac 上的 headless Chrome 没有平台认证器）。同一次交接里人自己再点 B 不会被收回；交接结束后再开一次新的交接，会再收回到 A。
- `file:` 页、手机够不到的回环地址、castOnly 卡：没有这个按钮（本来就只能 A）。
- 桌面 MyGo app 看本机的卡：不变，还是 WKWebView（owner 12-07）。
- 网页 console：本来就只有 A，不变。

**键盘和密码**：field watch（T4）对浏览器卡在 relay 上同样生效（cast-viewer 的 `watch-fields` 不分线路）。它只报字段的位置和类型，从不读字段内容。这次补上：
- 之前手机键盘条把最后 24 个字符**明文**回显，密码框也是（`p3KeyLayer` 一直传 `"text"`）。现在按页面焦点字段的类型走：密码框回显成圆点，内存里的回显也只存圆点。
- 隐藏输入框按字段类型设置：密码框用 secure 输入（不联想、不学习、不自动纠正，并提供手机的密码自动填充），邮箱、网址、数字、电话、搜索换对应的键盘布局。

**代码**：`native/app/phone_page_choice.go`（选择、交接、按钮、提示），`native_page.go` / `rail_design.go`（三处入口都改走 `nativeWanted`），`browser_layer.go` / `todo_rail.go`（按钮），`p3_keyboard.go`（密码），`core/source/source.go`（`handoffs` 事件），`native_pages_desktop.go`（`OptIn`、`LetGo`），`native_pages_phone.go` / `native_pages_host_desktop.go`（`cardOptIn`）。daemon、TS 都没改。

**需要真机确认**：
- S24 和 iPhone：浏览器卡打开默认是串流；「Phone browser」/「Mac's page」来回切换；切回后 agent 的卡已经登录（cookie 型站点）。
- 走 relay 时在串流里完成 GitHub 2FA、Google 登录：点输入框键盘能自己弹出，输密码时键盘条只显示圆点，iOS 键盘上方出现「密码」自动填充。
- 隐藏输入框切成 secure 时，键盘会不会闪一下或者丢焦点（MyGo 在 traits 变化时会重建输入会话）。
- 交接推送打开卡片时直接是串流，左上角有提示。
- passkey 站点在 B 里能不能用（app 内 WKWebView 调 WebAuthn 需要 associated domains，见上文，预计多数站点用不了）。

## 12-25 窗口里进入另一台机器：它的 coboard 走原生页面，不走串流

owner 12-25：「在a设备中访问b设备，查看coboard还是使用原生视图…目前不是原生视图，而是一个远程浏览器。要类似于手机上访问…代码尽量复用手机端，特别是协议层。」

**之前**：桌面窗口里进入账号下的另一台机器（`p6_machine_guest.go`），它的浏览器卡一律是那台机器 Chrome 的串流，coboard 也是（`awayPages.Shows` 恒为 false）。

**现在**：coboard（`http://127.0.0.1:<端口>/d/<工作区>`，那台机器自己的 Note host）用本窗口的 web view 直接加载，做法和手机的 B 方案是同一套代码：

- 协议层零新增。本机在自己的 127.0.0.1 上起一个服务，把页面的每个请求交给已有的 `source.MacLoopback`（`POST /api/loopback/<端口>` 和 `/live`，`src/main/loopback-forward.ts` / `loopback-live.ts`），走的是桌面到那台机器本来就有的加密会话（`machine-road.ts`），所以那台机器的 `sealed-only` 检查照常通过。
- `phone_loopback.go` 里把手机视图那段提成了 `macPages`，手机的 `phoneView` 和桌面的 `mygoView` 共用；区别只有钥匙 cookie 放在哪（手机是系统唯一的 cookie 库，桌面是这个视图自己的 session）。
- 只有 coboard，只对自己账号的机器（`awayNativeOwn`）。别的浏览器卡的登录态在那台机器的 Chrome 里，仍然串流；room 的沙箱是别人的机器，loopback 是 owner-only，仍然串流。
- 和文件 artifact 一样与本机的卡片隔开：视图挂在那台机器的名下（`<机器>/<卡片>`），不取不回写 cookie，本机 daemon 不知道它，agent 的步骤不会跑进去。
- 那台机器的端口在本机被占用时，页面在本机另一个端口上；转给那台机器的 `Origin` / `Referer` 改回它自己的端口（`asMacOrigin`），否则 Note host 会按「只收本源的写入」拒掉在看板里输入的每条命令。手机上同样受益。

- 页面加载失败（到那台机器的线路断了、钥匙没设上）时退回串流，和改动之前一样，不留一张死页面（`awayPages.GaveWay`）。本机自己的卡不退回，那条规则不变。

**没变的**：手机默认还是串流，「Phone browser」才是这条路；浏览器里的 console 没有 web view，还是串流；桌面的原生 web view 默认只在 macOS 开（`nativeEnabled`），Linux / Windows 上自己的卡和别的机器的卡都还是串流，除非 `COOKREW_NATIVE_BROWSER=1`。

**实测**（Linux，无 WKWebView）：真实的 Note host + 真实的两个 loopback 路由 + Go 客户端（`source.Remote`）+ `macPages`，用 Chrome 代替 web view：不带钥匙 403；带钥匙读到看板和 agent；在页面里输入的任务落到那台机器的表上（端口被占、Origin 改写的那条路）；那台机器上的改动 11 ms 后出现在页面里，无刷新。

**需要真机确认**：两台 Mac（或一台 Mac 进入一台 Linux）上，进入另一台机器后右侧置顶的 coboard 是清晰的页面而不是串流画面；滚动、输入、Accept 都即时；离开那台机器后本机 127.0.0.1 上的服务关闭。
