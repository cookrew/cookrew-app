/**
 * cookrew.dev/install — THE WAYS ONTO A MAC (12-10).
 *
 * Cookrew has no Apple Developer ID yet, so it is not notarized, and macOS stops
 * a copy a browser downloaded until the person allows it once. Hence three ways,
 * the first two of which never meet that check:
 *
 *   one line   curl … install.sh | sh  (site-install-script.ts): curl sets no quarantine
 *   Homebrew   brew install --cask cookrew/tap/cookrew  (github.com/cookrew/homebrew-tap):
 *              the cask lifts brew's quarantine after checking the zip's checksum
 *   dmg        the download, and how to open it the first time
 *
 * A DOCUMENT page, like the rest of the site: no script.
 */
import { local, tr } from './site-lang'
import { esc, page, type Page } from './site-shell'
import { RELEASES_PAGE, macAssets, pickAsset, type Release } from './releases'
import { INSTALL_MACOS_FLOOR } from './site-install-script'

export const INSTALL_COMMAND = 'curl -fsSL https://cookrew.dev/install.sh | sh'
export const BREW_COMMAND = 'brew install --cask cookrew/tap/cookrew'

const block = (text: string): string =>
  `<pre style="margin:0;padding:12px 14px;background:var(--cream-md);border:1px solid var(--hair);font:13px/1.55 var(--font-mono);white-space:pre-wrap;overflow-wrap:anywhere"><code>${esc(text)}</code></pre>`

function section(id: string, title: string, body: string): string {
  return `<section class="card" id="${id}" style="display:flex;flex-direction:column;gap:12px">
<h2 style="margin:0;font:800 22px/1.2 var(--font-display)">${title}</h2>
${body}
</section>`
}

export function installPage(release: Release | null): Page {
  const mac = release ? macAssets(release) : { arm: null, intel: null }
  const win = release ? pickAsset(release, 'windows') : null
  const version = release ? `v${esc(release.version)}` : tr('the latest release', '最新版本')
  const dmg = (asset: { url: string } | null, label: string): string =>
    `<a class="btn" href="${esc(asset?.url ?? release?.url ?? RELEASES_PAGE)}">${label}</a>`
  return page(
    {
      title: tr('Install Cookrew on a Mac', '在 Mac 上安装 Cookrew'),
      kind: 'document',
      path: local('/install'),
      description: tr(
        `Install Cookrew on a Mac in one line, with Homebrew, or from the dmg. Apple silicon and Intel, macOS ${INSTALL_MACOS_FLOOR} or later.`,
        `一行命令、Homebrew 或 dmg 安装 Cookrew。支持 Apple 芯片和 Intel，macOS ${INSTALL_MACOS_FLOOR} 及以上。`
      )
    },
    `<div class="wrap" style="padding-top:44px;padding-bottom:56px;max-width:860px">
<h1>${tr('Install Cookrew on a Mac', '在 Mac 上安装 Cookrew')}</h1>
<p class="lede">${tr(
      `${version} · Apple silicon and Intel · macOS ${INSTALL_MACOS_FLOOR} or later. After the first install Cookrew keeps itself up to date.`,
      `${version} · Apple 芯片和 Intel · macOS ${INSTALL_MACOS_FLOOR} 及以上。装好之后 Cookrew 会自己保持最新。`
    )}</p>
<div style="display:grid;gap:18px;margin-top:28px">
${section('one-line', tr('One line, in Terminal (recommended)', '终端里一行命令（推荐）'), `${block(INSTALL_COMMAND)}
<p style="margin:0;color:var(--muted)">${tr(
      'It picks the build for your Mac, checks the download against the release’s checksum, puts Cookrew in Applications and opens it. Nothing to allow in System Settings. <a href="/install.sh">Read the script</a>.',
      '它会挑选适合你这台 Mac 的版本，用发布的校验值核对下载，装进“应用程序”并打开。不需要去系统设置里放行。<a href="/install.sh">查看脚本</a>。'
    )}</p>`)}
${section('homebrew', 'Homebrew', `${block(BREW_COMMAND)}
<p style="margin:0;color:var(--muted)">${tr(
      'The cask follows each release within about 15 minutes. Cookrew updates itself, so <code>brew upgrade</code> leaves it alone unless you add <code>--greedy</code>.',
      'cask 会在每次发版后约 15 分钟内跟上。Cookrew 会自己更新，所以 <code>brew upgrade</code> 默认不动它，除非加 <code>--greedy</code>。'
    )}</p>`)}
${section('dmg', tr('Download the dmg', '下载 dmg'), `<div style="display:flex;gap:10px;flex-wrap:wrap">${dmg(mac.arm, tr('Apple silicon (M1 and later)', 'Apple 芯片（M1 及以后）'))}${dmg(mac.intel, 'Intel')}</div>
<p style="margin:0;color:var(--muted)">${tr(
      'Not sure which? Apple menu → About This Mac: “Chip” means Apple silicon, “Processor … Intel” means Intel.',
      '不确定选哪个？苹果菜单 → 关于本机：显示“芯片”是 Apple 芯片，显示“处理器 … Intel”是 Intel。'
    )}</p>
<p style="margin:0;font-weight:600">${tr('Opening it the first time', '第一次打开')}</p>
<p style="margin:0;color:var(--muted)">${tr(
      'Cookrew is not yet notarized by Apple, so the first time macOS says it cannot verify it. Drag Cookrew to Applications, then:',
      'Cookrew 还没有经过 Apple 公证，第一次打开时 macOS 会提示无法验证。先把 Cookrew 拖进“应用程序”，然后：'
    )}</p>
<ul style="margin:0;color:var(--muted);padding-left:20px">
<li>${tr('macOS 15 and later: open Cookrew once, press Done, then System Settings → Privacy &amp; Security → <b>Open Anyway</b>.', 'macOS 15 及以上：先打开一次 Cookrew，点“完成”，再到 系统设置 → 隐私与安全性 → <b>仍要打开</b>。')}</li>
<li>${tr('macOS 13 and 14: Control-click Cookrew in Applications → <b>Open</b> → Open.', 'macOS 13 和 14：在“应用程序”里按住 Control 点 Cookrew → <b>打开</b> → 打开。')}</li>
<li>${tr('Or in Terminal:', '或者在终端里：')} <code>xattr -dr com.apple.quarantine /Applications/Cookrew.app</code></li>
</ul>
<p style="margin:0;color:var(--muted)">${tr('Only once: updates install without asking again.', '只需要一次：之后的更新不会再问。')}</p>`)}
</div>
<p style="margin-top:28px;color:var(--muted)">${tr('Windows', 'Windows')}: ${win ? `<a href="${esc(win.url)}">${esc(win.name)}</a>` : `<a href="${RELEASES_PAGE}">${tr('the releases page', '发布页')}</a>`} · ${tr('Every file of every release', '每个版本的全部文件')}: <a href="${RELEASES_PAGE}">GitHub</a></p>
</div>`
  )
}
