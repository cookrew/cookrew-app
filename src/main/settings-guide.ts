/**
 * A SYSTEM SETTINGS PAGE, opened on the exact switch macOS keeps from the app
 * (notifications, Screen Recording, Accessibility): the app cannot turn these
 * itself, so it takes the person to them.
 *
 * The floating panel that used to stand beside the page (the icon to drag in,
 * the steps, closing itself once the switch was on) was an Electron window;
 * under the MyGo app the daemon's windows draw nothing, so only the page opens.
 */

export type GuidePane = 'notifications' | 'screen' | 'accessibility'

/** electron-builder.yml · appId: the notifications page names the app by it. */
const BUNDLE_ID = 'dev.cookrew.app'

/** Each pane's System Settings address. */
export const SETTINGS_PAGE: Readonly<Record<GuidePane, (bundleId: string) => string>> = {
  notifications: (id) => `x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=${encodeURIComponent(id)}`,
  screen: () => 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  accessibility: () => 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
}

/** Opens the pane's page; a failure is logged, never thrown (nothing waits on it). */
export async function openSettingsPage(pane: GuidePane, openExternal: (url: string) => Promise<void>): Promise<void> {
  try {
    await openExternal(SETTINGS_PAGE[pane](BUNDLE_ID))
  } catch (error) {
    console.error('The System Settings guide could not open:', error)
  }
}
