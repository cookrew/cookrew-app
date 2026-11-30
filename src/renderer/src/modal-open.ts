/**
 * A native modal dialog is up (UnlockDialog.tsx, NewDeviceSheet.tsx). It owns
 * Escape: a window listener acting on it would close what stands behind the
 * dialog, and its preventDefault would stop the dialog's own cancel. Asked of
 * the page rather than of the key's target, because focus falls to the body
 * when the dialog's controls disable themselves.
 */
export const modalOpen = (): boolean => typeof document !== 'undefined' && document.querySelector('dialog:modal') !== null
