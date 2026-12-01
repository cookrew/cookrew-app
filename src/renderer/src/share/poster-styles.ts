// THE POSTER'S OWN STYLESHEET (SharePoster.tsx), as a string.
//
// Printed inside the poster, never loaded globally: the picture is drawn from
// an SVG that carries no app stylesheet, so every rule the poster needs must
// travel inside it. Everything is scoped under .sp-poster and uses only system
// fonts, which an SVG image may still read. Nothing here may scroll or clip: a
// picture has no scroll bar. A string rather than a ?raw import, so the test
// runner and the build read the same text.

export const POSTER_CSS = `.sp-poster {
  --sp-bg: #f6f1e4;
  --sp-sheet: #fffdf7;
  --sp-ink: #2b2620;
  --sp-dim: #8a8072;
  --sp-line: #e6dcc7;
  --sp-you: #efe3c4;
  --sp-you-ink: #3a2f1c;
  --sp-accent: #c8902c;
  --sp-code: #f3ecdc;
  --sp-qr-tile: #fffdf7;
  box-sizing: border-box;
  width: 600px;
  padding: 28px 24px 24px;
  background: var(--sp-bg);
  color: var(--sp-ink);
  font: 15px/1.7 -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", "Segoe UI", system-ui, sans-serif;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
  overflow-wrap: anywhere;
}
.sp-poster *, .sp-poster *::before, .sp-poster *::after { box-sizing: border-box; }

.sp-poster.sp-theme-ink {
  --sp-bg: #ffffff; --sp-sheet: #ffffff; --sp-ink: #111111; --sp-dim: #777777;
  --sp-line: #e4e4e4; --sp-you: #111111; --sp-you-ink: #ffffff; --sp-accent: #111111;
  --sp-code: #f4f4f4; --sp-qr-tile: #ffffff;
}
.sp-poster.sp-theme-mint {
  --sp-bg: #e5f1ea; --sp-sheet: #f7fcf9; --sp-ink: #1f3329; --sp-dim: #6c8577;
  --sp-line: #cfe3d7; --sp-you: #cfe8d9; --sp-you-ink: #1a3a29; --sp-accent: #2f8a5b;
  --sp-code: #e9f4ee; --sp-qr-tile: #f7fcf9;
}
.sp-poster.sp-theme-night {
  --sp-bg: #131218; --sp-sheet: #1c1b22; --sp-ink: #ebe7f0; --sp-dim: #8f8a9b;
  --sp-line: #2e2c37; --sp-you: #3a3350; --sp-you-ink: #f1edff; --sp-accent: #e9b949;
  --sp-code: #25232d; --sp-qr-tile: #ffffff;
}

/* ---- head: who said it, and when ---- */
.sp-head {
  display: flex; align-items: center; gap: 12px;
  padding: 0 4px 18px;
}
.sp-face {
  flex: none; width: 40px; height: 40px; border-radius: 50%;
  display: flex; align-items: center; justify-content: center;
  background: var(--sp-accent); color: var(--sp-sheet);
  font: 700 18px/1 -apple-system, BlinkMacSystemFont, "PingFang SC", system-ui, sans-serif;
}
.sp-who { flex: 1; min-width: 0; display: flex; flex-direction: column; line-height: 1.3; }
.sp-who b { font-size: 16px; font-weight: 650; }
.sp-who span { font-size: 12px; color: var(--sp-dim); }
.sp-head time { flex: none; font-size: 12px; color: var(--sp-dim); }

/* ---- the sheet the conversation is printed on ---- */
.sp-sheet {
  background: var(--sp-sheet);
  border: 1px solid var(--sp-line);
  border-radius: 14px;
  padding: 6px 20px;
}
.sp-turn { padding: 18px 0; border-top: 1px dashed var(--sp-line); }
.sp-turn:first-child { border-top: none; }
.sp-turn-no {
  font: 600 10.5px/1 ui-monospace, "SF Mono", Menlo, monospace;
  letter-spacing: 0.12em; color: var(--sp-dim); margin-bottom: 10px;
}

.sp-you { display: flex; justify-content: flex-end; margin: 0 0 14px; }
.sp-you p {
  margin: 0; max-width: 86%;
  padding: 10px 14px; border-radius: 14px 14px 4px 14px;
  background: var(--sp-you); color: var(--sp-you-ink);
  white-space: pre-wrap;
}
.sp-notice {
  margin: 0 0 14px; text-align: center;
  font-size: 12px; color: var(--sp-dim);
}
.sp-agent { margin: 0 0 14px; }
.sp-agent:last-child, .sp-you:last-child { margin-bottom: 0; }
.sp-agent-head { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
.sp-agent-name { font-size: 12px; font-weight: 650; color: var(--sp-accent); }
.sp-steps {
  font: 500 10.5px/1 ui-monospace, "SF Mono", Menlo, monospace;
  color: var(--sp-dim); border: 1px solid var(--sp-line);
  border-radius: 999px; padding: 3px 8px;
}
.sp-pics { font-size: 12px; color: var(--sp-dim); text-align: right; margin: -8px 0 14px; }

/* ---- the agent's markdown (MarkdownText's elements, nothing else) ---- */
.sp-md > :first-child { margin-top: 0; }
.sp-md > :last-child { margin-bottom: 0; }
.sp-md p { margin: 0 0 10px; }
.sp-md h1, .sp-md h2, .sp-md h3, .sp-md h4, .sp-md h5, .sp-md h6 {
  margin: 16px 0 8px; line-height: 1.35; font-weight: 700;
}
.sp-md h1 { font-size: 20px; }
.sp-md h2 { font-size: 18px; }
.sp-md h3 { font-size: 16px; }
.sp-md h4, .sp-md h5, .sp-md h6 { font-size: 15px; }
.sp-md ul, .sp-md ol { margin: 0 0 10px; padding-left: 22px; }
.sp-md li { margin: 2px 0; }
.sp-md blockquote {
  margin: 0 0 10px; padding: 2px 0 2px 12px;
  border-left: 3px solid var(--sp-line); color: var(--sp-dim);
}
.sp-md hr { border: none; border-top: 1px solid var(--sp-line); margin: 14px 0; }
.sp-md strong { font-weight: 700; }
.sp-md code {
  font: 13px/1.5 ui-monospace, "SF Mono", Menlo, Consolas, monospace;
  background: var(--sp-code); border-radius: 4px; padding: 1px 5px;
}
.sp-md pre {
  margin: 0 0 10px; padding: 10px 12px; border-radius: 8px;
  background: var(--sp-code);
  white-space: pre-wrap; word-break: break-all;
}
.sp-md pre code { background: none; padding: 0; font-size: 12.5px; }
.sp-md .md-table-box, .sp-md .md-table { overflow: visible; margin: 0 0 10px; }
.sp-md table { width: 100%; border-collapse: collapse; font-size: 13px; }
.sp-md th, .sp-md td {
  border: 1px solid var(--sp-line); padding: 5px 8px;
  text-align: left; vertical-align: top;
}
.sp-md th { background: var(--sp-code); font-weight: 650; }

/* ---- foot: the brand, the headline, the way in ---- */
.sp-foot {
  display: flex; align-items: center; gap: 16px;
  margin-top: 20px; padding: 0 4px;
}
.sp-brand { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.sp-brand img { display: block; height: 26px; width: auto; align-self: flex-start; }
.sp-theme-night .sp-brand img { filter: invert(1); }
.sp-headline { margin: 0; font-size: 14px; font-weight: 600; }
.sp-site { margin: 0; font: 500 12px/1.3 ui-monospace, "SF Mono", Menlo, monospace; color: var(--sp-dim); }
.sp-qr {
  flex: none; display: flex; flex-direction: column; align-items: center; gap: 4px;
}
.sp-qr svg {
  display: block; width: 76px; height: 76px;
  background: var(--sp-qr-tile); border-radius: 8px; padding: 4px;
}
.sp-qr span { font-size: 10px; color: var(--sp-dim); }
`
