# 远程桌面 · 授权与开通流程：Cookrew 对标 Alma（2026-12-19）

基线：origin/dev b4fe7096e（0.8.135）。分支 remote-grant。

## 实测

- Alma：`alma cu status` 给出 helper 路径和平台；`alma cu doctor` 给出 daemon 版本、accessibility、screen recording
  三行，都是 granted；`alma cu grant` 只弹 AX 框（这次没跑，不弹框）。
- Alma 的权限挂在独立 helper `Alma Computer Use.app`（bundle id com.yetone.alma.computer-use，LSUIElement，
  自带三条 Usage 文案，DR = identifier + Team LY7MVTUDZG）。daemon 常驻（uptime 4.5 天），授权只认它。
- Cookrew：`cookrew remote status`（只读）输出四行：开关 off；屏幕 locked（owner 的 Mac 锁着）；
  Input 说 Accessibility 关着；当前没人在用。
  - 正式包 DR = `anchor apple generic and certificate leaf[subject.OU] = NT8ZMJPJMR`，只锚 Team，不锚 identifier。
  - 屏幕录制由 app 进程起 `/usr/sbin/screencapture` 来查；Accessibility 用 AXIsProcessTrusted，daemon 缓存 5 s。

## 差距清单（按对体验的影响排序）

| # | 差距 | 影响 | 处理 |
|---|---|---|---|
| 1 | 在 Mac 上按 Allow 打开系统设置后，Go 版行不会自己刷新：要按 Check again，或者等别的事件重读 | 高。授权完回来还显示 Off，用户以为没生效 | **已修**：Allow 之后每 2 s 看一次，最多 2 分钟，两项都开了就停；窗口回到前台立刻重读 |
| 2 | 手机端点「Open it on the Mac」后，daemon 30 s 才看一次，看到授权后也不刷新卡片的遮罩 | 高。手机要干等半分钟，还得自己点 Check again | **已修**：前 2 分钟每 2 s 看一次，之后回到 30 s；remote.ready 和 restart-needed 出现时 refreshCards，遮罩自己撤掉 |
| 3 | 没授权的行一上来就写「Already on there? Select it, press −, and add it again.」 | 中。第一次开的人被吓到，以为要删 | **已修**：按 Allow 之前写「Press Allow, then turn on X in the list that opens.」；按过还是 Off 才给出删了重加的办法；按下后的提示从「then Check again」改成「This updates by itself.」 |
| 4 | remote.ready 只进事件日志，不发通知，也不推到手机 | 中。手机人不在页面前就不知道好了 | **没做**：要接 notifier 或 web push，牵扯推送通道，这条线不动；建议交给推送那条线 |
| 5 | 系统里的名字不统一：CFBundleDisplayName = gulpill，文件名和 CFBundleName = Cookrew。文案让人「Turn on Cookrew」，但隐私列表里可能显示 gulpill | 中到高，取决于实测 | **待真机确认**（见下） |
| 6 | 要不要学 Alma 用独立 helper bundle | 低 | **不建议现在做**：Cookrew 的 DR 只锚 Team ID，重签和升级都不会让授权失效；授权失效只发生在改 Team 或换 bundle 路径的时候。helper 的好处是名字稳定、和主 app 的改名解耦（第 5 条），代价是还要加一个进程和一条 IPC。等第 5 条实测后再定 |
| 7 | 授权后要不要重启 | 低 | MyGo 每次都起新的 screencapture 和 osascript 进程去查，needs-restart 基本走不到；保留现有的 restart 行，没改 |
| 8 | 没有 `cookrew remote doctor` / `grant` | 低 | 已有 `cookrew remote status`，作用等同 Alma 的 doctor；grant 必须有人在 Mac 前，CLI 做不了。没做 |
| 9 | settings-guide 浮窗（拖图标进列表）在 MyGo 下没有：daemon 不能开第二个窗口，只能 openExternal | 中 | **没做**：要在 Go app 里画一个浮窗（FEATURE-GAPS B7），工作量大于这一轮 |

## 交给总控的真机确认项

1. System Settings › 隐私与安全 › 屏幕录制和辅助功能列表里，Cookrew 0.8.x 显示成「gulpill」还是「Cookrew」？
   如果是 gulpill，`settingsName` 要改用显示名（shell_identity.go 读 CFBundleDisplayName），或者文案写成「gulpill (Cookrew)」。
2. 在 side 副本里：关掉 Accessibility，按 Allow，在设置里打开，切回 Cookrew。行应该在 2 s 内（或切回前台的那一刻）变成 On，不用按 Check again。
3. 从手机点「Open it on the Mac」，然后在 Mac 上打开屏幕录制：手机上的遮罩应该在约 2 s 内自己撤掉。
4. 首次授权屏幕录制后，MyGo 版到底会不会进 needs-restart（预期不会）。
