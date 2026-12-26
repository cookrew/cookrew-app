/**
 * THE WORDS OF THE MACHINE'S OWN PATHS: every segment the daemon's source spells out between the
 * slashes of an `/api/…` path (src/main, in strings and in patterns alike), the two of the page's
 * own files, and the sealed line's (`/~seal/…`, canvas-seal-terminus.ts: most of what a phone or
 * another machine sends rides it). A route's label (route-ledger.ts) says a path segment only when
 * it is one of these.
 *
 * The rule is the list and not a shape, because a shape cannot tell a verb from a name: a role, a
 * workspace's slug or a file can be a plain lowercase word too, and a readout that says it has said
 * something of the person's. A word that is missing here costs readability alone: a new route's own
 * word is said as `:id` until it is added.
 */
export const ROUTE_WORDS: ReadonlySet<string> = new Set(
  [
  'access account activity admit agents api apply apps artifact artifacts ask assert assets attachments auth beacon begin blocks board book brief browse',
  'browser call cancel capabilities card cards challenge check claim clip code collab command commit connections control crew-swap cutoff cwd d decide',
  'default delete diff dirs dispatch dispatches done doors end events file files fleet forget fork forward frame ftp g gauges generate git grants guides',
  'handback handoffs health heap hello here hitl host icon image import inbox index input invite issue item jump lanes latest launch launch-check layout',
  'list listen live loopback loose m machine machines markers marks mcp me menu messages models moved moved-clear new nodes note notes notifications',
  'offer open output page pair pairing part paste patch pay pending phone pins plan posts presets primary profile query raw reach recover rekey rename',
  'reply-seen resize restart restore reveal review role roles room roots route route-share rtc sandbox-share sandboxes save say search secrets seen send',
  'serve serving sessions settings setup-line share shared-mcp shots signin simple skin socket-bridge sources sous speak start state status stop strays',
  'stream switch table take take-back team teams telemetry templates terminal terminal-session terminals threads thumb thumbs trace translate trust tune',
  'tuning turns undo unlock unlock-grants unpair use wake wall wasm watch workspace workspaces',
  '~seal down finish up version',
  ].flatMap((line) => line.split(' '))
)
