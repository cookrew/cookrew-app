export const consoleNoteConnect = (api) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><meta name="cookrew-api" content="${api}">
<title>Connect Cookrew Note</title><script type="module" src="/note-connect.js"></script>
<style>body{margin:4rem auto;padding:0 1.25rem;max-width:37rem;font:1rem/1.6 system-ui;color-scheme:light dark}</style></head>
<body><main><h1>Connect Cookrew Note</h1><p id="status" role="status">Checking your Console session…</p><a id="console" href="/" hidden>Open Console</a></main></body></html>`
