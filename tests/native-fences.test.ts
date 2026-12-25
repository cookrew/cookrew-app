// THE NATIVE FENCES RUN ON LINUX, WHERE A RUNNER ALWAYS COMES, AND HOLD NOTHING.
import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const file = readFileSync('.github/workflows/native-fences.yml', 'utf8')

const FENCES: Record<string, string[]> = {
  'native/app': [
    'TestTranscriptFootHoldsStillWhilePinned',
    'TestTranscriptScrollsUpFromTheFoot',
    'TestTranscriptKeyboardKeepsTheFoot',
    'TestPhoneKeyboardLiftsTheFeedOffTheEnd',
    'TestPhoneKeyboardKeepsTheFeedEnd',
    'TestKeepFootY',
    'TestOfflineWithBackgroundWorkSaysItsWatch',
    'TestTheDefaultLooksWordsReadInBothSchemes',
    'TestCodeAndPrimaryButtonsReadInBothSchemes',
    'TestAnItemsInitialReadsOnItsTintInTheDark'
  ],
  'native/core/source': ['TestRemoteReplySeenConfirmsTheNamedIdentity', 'TestRemoteReplySeenConfirmsAnUuidlessRead', 'TestRemoteReplySeenRequiresTheCheckpointReceipt']
}

const go = (dir: string): string =>
  readdirSync(dir)
    .filter((f) => f.endsWith('_test.go'))
    .map((f) => readFileSync(dir + '/' + f, 'utf8'))
    .join('\n')

describe('native-fences.yml', () => {
  it('is a workflow of its own, on an Ubuntu runner, with no write and no release', () => {
    expect(file).toContain('  contents: read')
    expect(file).not.toContain('contents: write')
    expect(file).not.toContain('release.yml')
    expect(file).toContain('branches: [dev]')
    expect(file).toMatch(/fences:\n    runs-on: ubuntu-latest/)
  })

  it('names tests that exist, each in the package its step runs', () => {
    for (const [pkg, names] of Object.entries(FENCES)) {
      const text = go(pkg)
      for (const name of names) {
        // ./core/source runs its three by their common head.
        expect(file, 'workflow names ' + name).toContain(pkg === 'native/app' ? name : name.slice(0, 'TestRemoteReplySeen'.length))
        expect(text, name + ' in ' + pkg).toContain('func ' + name + '(')
      }
    }
  })
})
