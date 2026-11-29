/**
 * WHAT THE BUILD WROTE INTO THE BUNDLE (relay/build.mjs): the version from
 * relay/package.json and the text of LICENSES.txt. Run from source (the tests),
 * neither is defined and the fallbacks say so rather than pretending.
 */

declare const __RELAY_VERSION__: string | undefined
declare const __RELAY_LICENSES__: string | undefined

export const RELAY_VERSION: string = typeof __RELAY_VERSION__ === 'string' ? __RELAY_VERSION__ : '0.0.0-source'

export const RELAY_LICENSES: string =
  typeof __RELAY_LICENSES__ === 'string'
    ? __RELAY_LICENSES__
    : 'This copy of cookrew-relay was not built: LICENSES.txt is embedded by relay/build.mjs.\n'
