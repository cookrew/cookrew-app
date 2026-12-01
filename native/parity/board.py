#!/usr/bin/env python3
# The MyGo port's progress board, for a Cookrew browser card: the ledger
# (PORTING.md) cut into task cards (board_cards.py), with who has claimed
# each (the canvas note "MyGo 任务认领": one line per card, "M07 名字 状态").
#
#   python3 native/parity/board.py OUT.html [workspace.json]
import html, json, re, sys, time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from board_cards import CARDS  # noqa: E402

NOTE = "MyGo 任务认领"
ledger = (HERE.parent / "PORTING.md").read_text()
items = [(m[2].removesuffix(".tsx"), m[1], int(m[3]))
         for m in re.finditer(r"- \[(x|~| |-)\] `([^`]+)` \((\d+)\)", ledger)]
live = [i for i in items if i[1] != "-"]

def card_of(path):
    for c in CARDS:
        if path in c["parts"]:
            return c["id"]
    best = None
    for c in CARDS:
        for p in c["parts"]:
            if p.endswith("/") and path.startswith(p) and (best is None or len(p) > best[1]):
                best = (c["id"], len(p))
    return best[0] if best else None

claims = {}
if len(sys.argv) > 2:
    ws = json.loads(Path(sys.argv[2]).read_text())
    for n in ws.get("nodes", []):
        if n.get("kind") == "note" and n.get("name") == NOTE:
            for line in n.get("content", "").splitlines():
                m = re.match(r"\s*[-*]?\s*(M\d\d)\s+(.+)", line)
                if m and m[2].strip() and not m[2].strip().startswith("("):
                    claims[m[1]] = m[2].split("—")[0].strip()

per = {c["id"]: {"x": 0, "~": 0, " ": 0, "parts": []} for c in CARDS}
loose = []
for path, st, n in live:
    cid = card_of(path)
    if cid is None:
        if st != "x":
            loose.append((path, st, n))
        continue
    per[cid][st] += n
    per[cid]["parts"].append((path, st, n))

tot = {k: sum(n for _, s, n in live if s == k) for k in "x~ "}
all_ = sum(tot.values())
pct = lambda a: f"{100 * a / all_:.1f}%"
e = html.escape

def bar(d):
    t = d["x"] + d["~"] + d[" "] or 1
    return (f'<div class="bar"><i class="x" style="width:{100*d["x"]/t:.1f}%"></i>'
            f'<i class="p" style="width:{100*d["~"]/t:.1f}%"></i></div>')

rows, cards = [], []
for c in CARDS:
    d = per[c["id"]]
    left = d["~"] + d[" "]
    claim = claims.get(c["id"], "") or c.get("lane", "")
    if "status" in c:  # a card with no ledger rows (packaging, release): its state is set by hand
        state = {"done": "done", "doing": "claimed"}.get(c["status"], "open")
        left = 0 if state == "done" else 1
    else:
        state = "done" if left == 0 else ("claimed" if claim else "open")
    rows.append(f'<tr class="{state}"><td><b>{c["id"]}</b></td><td>{e(c["title"])}</td><td>{e(claim or "—")}</td>'
                f'<td>{e(c["owner"])}</td><td class="n">{d["x"]}</td><td class="n">{d["~"]}</td><td class="n">{d[" "]}</td>'
                f'<td>{bar(d)}</td></tr>')
    parts = "".join(f'<li class="s{"xpt"["x~ ".index(s)]}">{e(p)} <small>{n}</small></li>'
                    for p, s, n in sorted(d["parts"], key=lambda r: ("x~ ".index(r[1]) * -1, -r[2])))
    deps = "、".join(c["deps"]) or "无"
    cards.append(f'''<section class="card {state}" id="{c["id"]}"><header><b>{c["id"]}</b> {e(c["title"])}
<span class="tag">{ {"open": "待认领", "claimed": "已认领", "done": "完成"}[state] }</span></header>
<p class="who">建议：<b>{e(c["owner"])}</b> · 认领：<b>{e(claim or "—")}</b> · 依赖：{e(deps)} · 剩 {left} 行</p>
<p class="done">完成标准：{e(c["done"])}</p>{bar(d)}<ul>{parts}</ul></section>''')

loose_html = "".join(f"<li>{e(p)} <small>{n}</small></li>" for p, s, n in loose) or "<li>无</li>"
page = f'''<!doctype html><meta charset="utf-8"><title>MyGo 重写进度</title>
<style>
body{{margin:0;background:#f4efe4;color:#1d1a16;font:14px/1.5 -apple-system,"PingFang SC",sans-serif}}
main{{max-width:1180px;margin:auto;padding:24px}} h1{{font:600 26px "Iowan Old Style",serif;margin:0 0 4px}}
.sub{{color:#6f675b;margin:0 0 18px}} .kpis{{display:flex;gap:10px;margin-bottom:18px}}
.kpi{{background:#fbf8f1;border:1px solid #d8cfbd;border-radius:10px;padding:10px 14px;flex:1}}
.kpi b{{display:block;font:600 22px ui-monospace,Menlo,monospace}} .kpi small{{color:#6f675b}}
.bar{{height:8px;background:#e6dfcf;border-radius:4px;overflow:hidden;display:flex;min-width:90px}}
.bar i{{display:block;height:100%}} .bar .x{{background:#2a7d4f}} .bar .p{{background:#d9a441}}
table{{width:100%;border-collapse:collapse;background:#fbf8f1;border:1px solid #d8cfbd;border-radius:10px;overflow:hidden}}
th,td{{padding:7px 10px;border-bottom:1px solid #e6dfcf;text-align:left;vertical-align:middle}} th{{font:600 11px ui-monospace,monospace;color:#6f675b;text-transform:uppercase}}
td.n{{text-align:right;font-family:ui-monospace,monospace}} tr.claimed td:nth-child(3){{color:#a8692b;font-weight:600}} tr.done{{opacity:.5}}
h2{{font:600 18px "Iowan Old Style",serif;margin:26px 0 10px}}
.grid{{display:grid;grid-template-columns:repeat(auto-fill,minmax(360px,1fr));gap:12px}}
.card{{background:#fbf8f1;border:1px solid #d8cfbd;border-radius:12px;padding:12px 14px}} .card.claimed{{border-color:#a8692b}} .card.done{{opacity:.55}}
.card header{{font-weight:600}} .tag{{float:right;font:11px ui-monospace,monospace;padding:1px 7px;border-radius:9px;background:#e6dfcf}}
.card.claimed .tag{{background:#f3d9a5}} .who,.done{{margin:6px 0;font-size:12.5px;color:#4a443a}}
ul{{margin:8px 0 0;padding:0;list-style:none;font:12px ui-monospace,Menlo,monospace;columns:2}} li small{{color:#8d8577}}
li.sx{{color:#2a7d4f}} li.sp{{color:#a8692b}} .rules li{{columns:1}} ol{{padding-left:20px}} code{{background:#ebe3d3;padding:0 4px;border-radius:3px}}
</style><main>
<h1>Cookrew → MyGo 重写进度</h1>
<p class="sub">分支 <code>feat/mygo-native</code>（worktree <code>~/workspace/cookrew-wt/mygo-native</code>，未 push）· 生成于 {time.strftime("%Y-%m-%d %H:%M")} · 数据：<code>native/PORTING.md</code></p>
<div class="kpis"><div class="kpi"><b>{pct(tot["x"])}</b><small>完成 · {tot["x"]} 行</small></div>
<div class="kpi"><b>{pct(tot["~"])}</b><small>部分 · {tot["~"]} 行</small></div>
<div class="kpi"><b>{pct(tot[" "])}</b><small>未做 · {tot[" "]} 行</small></div>
<div class="kpi"><b>{sum(1 for c in CARDS if c["id"] not in claims)}</b><small>待认领任务卡 / {len(CARDS)}</small></div></div>
<table><tr><th>卡</th><th>内容</th><th>认领</th><th>建议</th><th>完成</th><th>部分</th><th>未做</th><th>进度</th></tr>{"".join(rows)}</table>
<h2>怎么接单</h2><ol>
<li>在画布上的 note <b>「{NOTE}」</b> 里把自己的名字写在卡号后面：<code>M07 Fullview UX 进行中</code>。一张卡一个人；做完改成 <code>完成</code>。</li>
<li>从最新的 <code>feat/mygo-native</code> 开自己的 worktree 和分支 <code>mygo/M07-…</code>，别直接在 mygo-native 里改。每个 worktree 自己 <code>npm ci</code>。</li>
<li>新代码放新文件（<code>native/app/&lt;区域&gt;_*.go</code>、<code>native/core/source/&lt;区域&gt;.go</code>）。<code>store.go</code> / <code>view.go</code> 只加一个字段、一行调用，减少合并冲突。</li>
<li>数据走两端：桌面 owner link 的 IPC 通道（看 <code>src/preload/index.ts</code>），console 走 <code>remote-api.ts</code> 的 HTTP 路由。两端都要实现 Source 接口。</li>
<li>纯逻辑（文案、格式、计算）照搬 TS，并在 <code>native/parity/oracle/*.mjs</code> 拿 TS 当 oracle 跑几百个随机用例对比；界面能对照的跑像素 parity。</li>
<li>测试：<code>COOKREW_NATIVE_E2E=1 go test -race ./...</code>，看 go test 自己的退出码再提交。测试里的 daemon 必须用 <code>core/daemon.Isolated</code>，绝不连正在用的 app。</li>
<li>做完在 <code>PORTING.md</code> 把对应组件标 <code>[x]</code>/<code>[~]</code>，然后 <code>cookrew ask "Mygo Refactor" "M07 完成，分支 mygo/M07-…"</code>，由我合进 feat/mygo-native。</li></ol>
<h2>任务卡</h2><div class="grid">{"".join(cards)}</div>
<h2>未归卡的组件</h2><ul>{loose_html}</ul></main>'''
Path(sys.argv[1]).write_text(page)
print(f"{sys.argv[1]}: {len(CARDS)} cards, {len(claims)} claimed, {len(loose)} loose, done {pct(tot['x'])}")
