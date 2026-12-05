/**
 * Cookrew's own herdr session, isolated from the user's — tmux's `-L cookrew`.
 *
 * Its own module, which loads nothing: cookrewd's entry reads it before a single
 * main-process module is evaluated (daemon/entry.ts · the self-host guard), and
 * herdr-host-multiplexer.ts, where it used to live, loads a dozen.
 */
export const HERDR_SESSION = 'cookrew'
