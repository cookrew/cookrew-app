const status = document.getElementById('status')
const returnLink = document.getElementById('console')
const challenge = location.hash.slice(1)
history.replaceState(null, '', location.pathname)

try {
  if (!/^[A-Za-z0-9_-]{43}$/.test(challenge)) throw new Error('Open this page from Save in Cookrew Note.')
  const session = JSON.parse(localStorage.getItem('cr_console_session') ?? 'null')
  if (typeof session?.token !== 'string' || session.exp <= Date.now()) {
    throw new Error('Open Console and sign in or let it refresh your session, then return to Note and choose Continue with Cookrew Console again.')
  }
  const api = document.querySelector('meta[name="cookrew-api"]').content
  const expected = new URL(api)
  expected.hostname = expected.hostname.replace(/^api\./, 'note.')
  const response = await fetch(`${api}/v2/me/note-handoff`, {
    method: 'POST', credentials: 'omit', redirect: 'error',
    headers: { authorization: `Bearer ${session.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ challenge }), signal: AbortSignal.timeout(10_000)
  })
  if (!response.ok) throw new Error('Console could not connect its session. Open Console first, then retry from Note.')
  const { url } = await response.json()
  const back = new URL(url)
  if (back.origin !== expected.origin || back.pathname !== '/' || back.search || !/^#note=[A-Za-z0-9_-]{43}$/.test(back.hash)) throw new Error('The Note address was not recognized.')
  location.replace(back.href)
} catch (error) {
  status.textContent = error instanceof Error ? error.message : 'Could not connect to Note.'
  returnLink.hidden = false
}
