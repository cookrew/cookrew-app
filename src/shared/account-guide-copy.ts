import type { AccountVia } from './ai-account'

/** The AI account guide: the first run's tool check, the Routing panel and the launch nudge (shared/ai-account.ts). */
export const ACCOUNT_COPY = {
  HEAD: 'Connect an AI account',
  LEDE: 'Agents need an AI account to run on. Pick any way below; you can add more later under Routing.',
  READY: (via: AccountVia): string =>
    ({
      claude: 'Ready: Claude Code is signed in.',
      codex: 'Ready: Codex is signed in.',
      endpoint: 'Ready: agents run on your own endpoint.',
      magpie: 'Ready: new agents go through Magpie.'
    })[via],
  SUBSCRIPTION: 'Claude or ChatGPT subscription',
  SUBSCRIPTION_DOES: 'Sign in with the plan you already pay for. A browser page opens; come back here when it says you are signed in.',
  SUBSCRIPTION_NONE: 'Install Claude Code or Codex above first, or install Magpie.',
  API_KEY: 'API key',
  API_KEY_DOES: 'In Magpie’s settings choose Providers › Add, pick the vendor and paste its key there. Magpie keeps it; it never passes through a terminal or Cookrew.',
  ENDPOINT: 'Your own endpoint',
  REMOTE: 'Another computer’s Magpie',
  REMOTE_DOES: 'Use the accounts, quota and routing groups of a Magpie on another of your computers, over an encrypted link: see Your computers. Nobody copies or types a key.',
  REMOTE_OPEN: 'Open Magpie settings',
  NEEDS_MAGPIE: 'Needs Magpie on this computer.',
  INSTALL_MAGPIE: 'Install Magpie',
  STOPPED_MAGPIE: 'Magpie is installed but not running.',
  START_MAGPIE: 'Start Magpie',
  OPEN: 'Set up',
  CLOSE: 'Close',
  DEFAULT_HEAD: 'One step left: the model new agents use',
  DEFAULT_DOES: 'Magpie has models now. Pick the one new agents go to; a routing group follows the quota for you.',
  DEFAULT_PICK: 'Choose a model',
  NUDGE: 'No AI account yet, so agents have nothing to run on.',
  NUDGE_GO: 'Set one up',
  NUDGE_LATER: 'Not now'
} as const

export const REMOTE_COPY = {
  ADDRESS: 'Address',
  ADDRESS_HINT: '192.168.1.20 or mac.tailnet.ts.net',
  ADDRESS_WHERE: 'On the other computer, Routing › Share with my devices shows its address and makes the key.',
  NAME: 'Name',
  NAME_HINT: 'office',
  NAME_NOTE: 'Its models show up as name/model, such as office/claude-opus.',
  CONNECT: 'Connect',
  CANCEL: 'Cancel',
  PASTE: 'Now paste the key into the Setup terminal right after key= and press Enter.'
} as const

export const SHARE_COPY = {
  HEAD: 'Share with my devices',
  LEDE: 'Let your other computers use this Magpie: its accounts, quota and routing groups. Each device gets its own key with a daily cap.',
  OFF_NETWORK: 'Magpie here answers only this computer. In Magpie, open Settings › Gateway and share it on the network, then check again.',
  CHECK: 'Check again',
  ADDRESSES: 'Other devices reach it at',
  NO_ADDRESS: 'No LAN or tailnet address found on this computer.',
  PLAIN: 'Plain http only on this computer’s own tailnet address, as Tailscale reports it, which is encrypted underneath. Every other address is given as https: turn on https in Magpie first (Settings › Gateway, or `magpie https on`) and give the other computer Magpie’s CA. Your other computers need neither: Your computers connects them over an encrypted link.',
  PLAIN_REMOTE: (id: string, host: string): string => `“${id}” is reached by plain http at ${host}, off a tailnet: its key and every request cross that network unencrypted. Give it its tailnet address, or https, in Magpie’s settings.`,
  PLAIN_HEAD: 'A Remote magpie on plain http',
  LOOPBACK_HEAD: 'A tunnel to another computer’s Magpie',
  LOOPBACK: (id: string, port: number): string => `“${id}” is reached at 127.0.0.1:${port}, a tunnel made by hand. While the tunnel is down, a program that takes that port receives every request Magpie sends there. Take it out, and connect that computer by its own address in Magpie’s settings.`,
  LOOPBACK_REMOVE: (id: string): string => `Take out ${id}`,
  /**
   * Cookrew's own sealed link is not a hand-made tunnel. The key never sits on
   * the port — main keeps it and puts it on each request — so this is a calmer
   * sentence, and there is no "take out" button: removing the provider would cut
   * the connection itself. The way to end it is Stop using, in Your computers.
   */
  MANAGED_HEAD: 'A sealed link to another computer’s Magpie',
  MANAGED: (id: string, port: number): string => `“${id}” goes through Cookrew’s own sealed link at 127.0.0.1:${port}. The key stays in Cookrew and is never written to that port; if the link is not running, a program that takes the port receives the requests, not the key. End it with Stop using in Your computers.`,
  DEVICE: 'Device name',
  DEVICE_HINT: 'laptop',
  DAILY: 'Daily cap (USD)',
  ISSUE: 'Make a key',
  ISSUING: 'Making…',
  KEY_ONCE: 'Copy this key now: it is shown once. It works only after you press Done. On the other computer, open Routing › Add › Another computer’s Magpie.',
  COPY: 'Copy key',
  COPIED: 'Copied',
  DONE: 'Done: turn it on',
  REVOKE: 'Revoke',
  NONE: 'No device has a key yet.',
  UNAVAILABLE: 'Sharing needs Magpie on this computer.',
  SWITCHED_OFF: 'Existing device keys still work. Revoke a key to cut off that device. To make a new one, turn on Magpie and Magpie remote in Launch settings.',
  /** A key being made when something went wrong (share-intents.ts): it warns until cleared by hand. */
  PENDING_HEAD: 'A key may have been left behind',
  PENDING: (device: string, at: string): string => `Making a key for “${device}” did not finish (${at}). Magpie may hold a key of that name that nobody was given. Revoke and check takes back every key of that name and looks for a key still being made.`,
  PENDING_RESOLVE: 'Revoke and check',
  PENDING_RESOLVING: 'Checking…',
  PENDING_LEFT: (left: number): string => `${left} key(s) of that name could not be revoked. Try again, or revoke them in Magpie.`,
  PENDING_LIVE: (live: number): string => `${live} Magpie command(s) still making that key are running. Wait for them to end, then check again.`,
  PENDING_CLEAR: 'Clear warning',
  PENDING_CLEAR_NOTE: 'Clearing is offered once a revoke left no key of that name and no command was still making one. A request already inside Magpie could still finish after the check: that window is the known limit.'
} as const

/** The two Magpie switches: Launch settings and the first-run guide alike (routing/MagpieSwitches.tsx). */
export const SWITCH_COPY = {
  HEAD: 'Magpie',
  USE: 'Use Magpie',
  USE_NOTE: 'Route agents’ models through Magpie: one place for every subscription, API key and routing group. Off: every agent runs on its own sign-in, and Cookrew shows no Magpie way in.',
  REMOTE: 'Use another computer’s Magpie (Magpie remote)',
  REMOTE_NOTE: 'Connect a Magpie running on another computer you own and use its accounts, or share this one with your devices, each with its own key and daily cap.',
  REMOTE_NEEDS: 'Turn on Magpie first.',
  /** Launch settings' rows: the state now in one line, the full note under Details. */
  USE_ON: 'Agents’ models go through Magpie: every subscription, key and routing group in one place.',
  USE_OFF: 'Every agent runs on its own sign-in.',
  REMOTE_SHORT: 'Use another computer’s Magpie',
  REMOTE_ON: 'Use the models on another computer you own, or share this one’s, each with its own key and daily cap.',
  SETTINGS: 'Magpie settings',
  SETTINGS_NOTE: 'Accounts, keys, routing groups and Remote magpie, in a browser card here.',
  OPEN: 'Open',
  PINNED: (name: string): string => `Set by ${name} when Cookrew started.`,
  CONFIGURE: 'Open Magpie settings',
  CONFIGURING: 'Opening…',
  CONFIGURE_NOTE: 'Magpie’s own settings page opens in a browser card here: accounts, keys, routing groups and Remote magpie.',
  NOT_INSTALLED: 'Magpie is not installed yet.',
  LIVE: 'Applies at once: the next agent and this screen follow it.'
} as const
