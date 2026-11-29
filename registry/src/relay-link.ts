/**
 * The line's halves live in the relay package now (relay/src/link.ts). This
 * name stays so every existing import of it resolves unchanged; new code
 * imports the relay directly.
 */
export * from '../../relay/src/link'
