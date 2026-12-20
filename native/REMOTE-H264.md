# 远程桌面硬件 H.264（feat/remote-h264）

目标：Cookrew 桌面卡的远程画面追平 Alma（WebRTC + 硬件 H.264，约 30 fps）。基线 origin/dev 1ead469f8（0.8.138）。
上一条画面线的差距清单：`wip/remote-desk-view` 的 scratchpad/remote-parity/view-and-touch.md（第 3、4、6、7 条由这条线接手）。

## 这条线之前

- 0.8（MyGo）下 cookrewd 没有页面可以跑 WebCodecs：`cast-encoder-window.ts` 的隐藏窗口在 shim 里什么也不加载，`supported` 永远是 false，**所有观看者（桌面卡和浏览器卡）都只拿 JPEG**。
- 桌面卡每帧起一次 `/usr/sbin/screencapture`：整屏 Retina JPEG 落盘、读回、解码、缩放到 1920、q70 再编码（≈135 ms 采集 + ≈42 ms 缩放）。
- 原生观看端（MyGo 桌面 app 看远程 Mac、手机 app）没有 h264 解码器，也从不声明 `codecs`；而且 relay 桥的 `v` 事件（H.264 分片专用）在 `bridge_line.go` 里被直接丢掉。

## 做了什么

| 层 | 改动 | 文件 |
|---|---|---|
| 编码 | app 用 VideoToolbox 做 `$shell:h264`：硬件编码优先，开 low-latency rate control，失败依次退到「只要硬件」「只低延迟」「随便」。语义与 `cast-encoder-script.ts` 一致：左上角画布、region/skipSame、Annex B、关键帧带 SPS/PPS、每次调用一个 AU。JPEG 直接按解码器原始像素拷进画布（vImagePermute，不做色彩转换：CGContextDrawImage/vImage 转换器每帧 4–450 ms 抖动）。 | `native/core/shell/h264*.go` |
| 编码接线 | `cast-encoder.ts` 抽出 `EncoderBackend`：页面后端行为不变，新增 `shellBackend`；daemon 在 MyGo + macOS 下用它（`shellCastEncoderFor`）。会话上限仍是 4，app 侧另有 8 的硬上限。 | `src/main/cast-encoder.ts`、`index.ts` |
| 码率自适应 | 会话多了 `rate(bitrate, fps)`。VideoOut 按测得线速的 70% 设码率（上限是开流时的值，下限 250 kbps；低于 1 Mbps 时 15 fps），每秒最多改一次、变化不足 20% 不改；重连回到开流值。cast-stats 新增 `video.aimKbps`。 | `cast-video-out.ts`、`cast-viewer.ts`、`cast-stats-log.ts` |
| Retina 清晰度 | PixelInstance 实现 `preferSourceQuality`：有 H.264 观看者时桌面卡源帧按 2560 长边、q90 采集（JPEG 观看者单独时照旧 1920/q70）。 | `pixel-instance.ts`、`screen-device.ts`、`shell-image.ts` |
| 采集 | app 用 ScreenCaptureKit 做 `$shell:stream`：常驻 SCStream，GPU 端缩放到目标尺寸，30 fps 上限，只保留「complete」帧，按 seq 回答「最新帧 / same」。每个区域一条流，最多 4 条，3 秒没人问自动停。桌面卡（显示器区域）在能流的时候节奏改为 33/50/16 ms。 | `native/core/shell/stream*.go`、`src/main/shell-stream.ts`、`screen-device.ts` |
| 兜底 | 锁屏（CGSession 字典）、没有录屏授权（只用 `CGPreflightScreenCaptureAccess`，**不弹框**）、macOS < 12.3、SCK 不回答/拒绝/中途停止：一律 `stream-unavailable: …`，当帧改走 screencapture（能截锁屏，远程解锁要用）。锁屏 1.5 s 后再试，12.3 以下永不再试，其余 15 s。窗口卡（`window://`）始终走 `screencapture -l`（被遮挡也能截）。ScreenCaptureKit 运行时 dlopen，不链接（app 下限 12.0，cgo 不允许 `-weak_framework`）。 | 同上 |
| 原生观看端 | 新包 `h264dec`：VideoToolbox 解码（macOS + iOS 共用，iOS cgo 交叉编译过）。bridge 收 `v` 事件、vframe 的 base64 先解成字节；`CastRemote` 区分走 relay 的线路。castView 在远程线路上声明 `codecs: h264`，规则照搬 `cast-video-decoder.ts`：每片都 vack，缺口/无关键帧的 delta 发 vkey（2 s 内不重复），连续 3 次失败发 `codecs: false` 回 JPEG。本机线路不声明（和 React 一样）。 | `native/core/h264dec/`、`core/source/bridge_line.go`、`app/cast_video.go`、`app/cast.go` |

## 数字

测量机 M1 Pro，测量时其他线把负载顶到 48–78，绝对耗时偏大，看相对值。

| 指标 | 之前 | 之后 | 来源 |
|---|---|---|---|
| MyGo 下能收 H.264 的观看者 | 0（全部 JPEG） | console 网页 / 手机网页（WebCodecs）、MyGo 桌面 app 看远程 Mac、iOS app | 代码路径；`TestH264RoundTripThroughTheNativeDecoder` |
| 每帧字节，滚动（真实 UI 截图 2880×2400，每帧滚 24 px） | JPEG q70/1920：306 KB | H.264 2560 源、4 Mbps：15 KB（≈1/20） | `COOKREW_H264_REPORT=scroll` |
| 每帧字节，打字（每帧多一个字形） | 311 KB | p50 1.5 KB，均值 7.7 KB | `COOKREW_H264_REPORT=typing` |
| 30 fps 所需带宽 | 73 Mbit/s（所以以前只能 1–4 fps） | 1.8–3.7 Mbit/s（4 Mbps 档以内） | 同上 |
| 每帧 CPU | 缩放成 1920/q70 JPEG：33 ms | 源帧仍要出 JPEG（screencapture 路径是 2560/q90 缩放；SCK 路径是 GPU 缩放 + 只编 JPEG），**另加** H.264 21 ms/观看者（解 JPEG ≈8 ms、硬件编码 ≈9 ms）。画面静止时 SCK 回答 same，两项都是 0 | 同上；`cenc.ms` 分段计时 |
| 硬件编码器 | — | 是（mode = low-latency + require-hardware），首帧约 80 ms | `TestH264Report`、分段计时 |
| 采集单帧 | screencapture ≈135 ms | SCK：最新帧已在内存，问一次只差 JPEG 编码 + IPC | **未真机测（屏幕锁着）** |
| 桌面卡帧率上限 | 0.8.138：≈4 fps | 能流时节奏 30 fps（33 ms），静止时 0 编码（answer = same） | pixel 节奏 + 单测 |
| 输入→画面 | 真机 p50 541 ms（0.8.136）；0.8.138 估 ≈250 ms | 估：落地 16 ms + 最新帧（≤33 ms）+ JPEG/编码 ≈30 ms + 传输 ≈ 100 ms 以内，**未真机测** | — |

## 没做 / 留给后续

- **真机验证全部待做**：测量时 Mac 一直锁屏（`CGSSessionScreenIsLocked`），SCK 正确地报了 locked 并回落，没有任何系统弹框；但解锁状态下 SCStream 的实际帧率、隐私指示器、macOS 15+ 是否出现「绕过隐私窗口选择器」的月度确认，都没在 app 里跑过。发版后看 `~/.cookrew/logs/cast-stats.jsonl` 里桌面卡的 `fps`、`inputP50`、`video.aimKbps`、`video.encodeP50`。
- 窗口卡（`window://`）仍是 screencapture -l：SCK 的 desktopIndependentWindow 能做，但窗口的 roi 裁剪和「被遮挡也要截」的语义要单独验，没在这条线做。
- 零拷贝：SCK 帧现在先编 JPEG 再给 H.264 编码器解回来（≈8 ms + 带宽），下一步可以让 `$shell:h264 encode` 直接引用流里的 CVPixelBuffer（IOSurface → VT，不过 JPEG）。
- console 的 wasm 版（slim/console-wasm）里的 native app 没有解码器：`h264dec` 在 js/wasm 下 `Available() == false`，照旧 JPEG。要接 WebCodecs（syscall/js）。
- Android 原生 app：`h264dec_android.go` 用 NDK 的 MediaCodec 解码，画面按字节读出（`yuv.go`：优先用输出格式里的 image-data，否则按 colour format + stride/slice-height），连续解不出画面即报失败，视图照旧退回 JPEG。
- **Windows**：没有现成的硬件编码路径（Electron Windows 版靠隐藏窗口的 WebCodecs，MyGo Windows 版没有页面），`$shell:h264` 在 Windows 上回答 unsupported，观看者保持 JPEG，行为不变。要做就用 Media Foundation 的 H.264 MFT（硬件编码器经 `MFT_ENUM_FLAG_HARDWARE`），采集用 DXGI Desktop Duplication。Linux 同样保持 JPEG（可选 VA-API）。
- 声音（Alma 可带系统声音）：没做。
