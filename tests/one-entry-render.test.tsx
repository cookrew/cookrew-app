import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { ServedTeamCard, type ServedTeam } from '../src/renderer/src/ServedTeamCard'
import { ImportServedSheet } from '../src/renderer/src/ImportServedSheet'
import { renderServedCrewFace, type CrewFace } from '../src/main/served-endpoints'
import type { ServedPaymentRail } from '../src/shared/served-payment-rails'
import { EMPTY_SERVED_PAYMENT_STATUS } from '../src/shared/served-payment-config'
import { MKT_SERVE } from '../src/shared/marketplace-copy'

/**
 * THE ONE-ENTRY SURFACES render, and say the things the ruling requires.
 *
 * The cheapest half of "it is tappable on the card": a surface that throws on
 * first paint wastes a whole QA pass.
 */

const noop = (): void => undefined
const src = (file: string): string =>
  readFileSync(path.join(__dirname, '..', 'src/renderer/src', file), 'utf8')

describe('the save-flow overlays wear the house dress', () => {
  /**
   * The payment sheet and the served-team card reuse the grant surface's gs-*
   * skeleton, whose --cr-* tokens are defined nowhere in this app — every
   * surface wearing them fell back to a foreign dark theme, with the app's
   * own ink invisible on it (the phone screenshot: a near-black sheet whose
   * headings could not be read). cr-sheet re-dresses the skeleton in house
   * materials; these pin the class to the two sheets and the tokens to the
   * treatment.
   */
  const css = (): string =>
    readFileSync(path.join(__dirname, '..', 'src/renderer/src', 'team-fork.css'), 'utf8')

  it('both sheets carry the cr-sheet treatment', () => {
    const servedHtml = renderToStaticMarkup(
      <ServedTeamCard
        team={{
          serviceId: 'svc',
          templateId: 'Crew',
          slug: 'crew',
          access: 'account',
          address: 'http://192.168.1.20:8639/crew',
          transport: 'lan',
          paymentRails: []
        }}
        door="Conductor"
        paymentStatus={EMPTY_SERVED_PAYMENT_STATUS}
        onConfigurePayments={noop}
        onStopped={noop}
        onClose={noop}
      />
    )
    expect(servedHtml).toContain('cr-sheet')
    const importHtml = renderToStaticMarkup(<ImportServedSheet onClose={noop} onImported={noop} />)
    expect(importHtml).toContain('cr-sheet')
  })

  it('the treatment speaks house tokens, not the undefined dark ones', () => {
    const sheet = css()
    const start = sheet.indexOf('.cr-sheet.gs-sheet {')
    expect(start).toBeGreaterThan(-1)
    const block = sheet.slice(start, sheet.indexOf('}', start))
    expect(block).toContain('var(--cream-hi)')
    expect(block).toContain('var(--ink)')
    expect(block).not.toContain('--cr-panel')
  })

  it('the share popover container is cream, no longer the foreign dark panel', () => {
    const styles = readFileSync(
      path.join(__dirname, '..', 'src/renderer/src', 'styles.css'),
      'utf8'
    )
    const start = styles.indexOf('.cr-selbar-share {')
    expect(start).toBeGreaterThan(-1)
    const block = styles.slice(start, styles.indexOf('}', start))
    expect(block).toContain('background: var(--cream-hi)')
    expect(block).toContain('border: 2px solid var(--line)')
    expect(block).toContain('box-shadow: 3px 3px 0 var(--line)')
    expect(block).not.toContain('--cr-panel')
  })

  it('the bar carries no transform — a fixed scrim inside would anchor to it', () => {
    // position: fixed resolves against a transformed ancestor, not the
    // viewport. The payment sheet renders INSIDE the bar; a transform here
    // glued its scrim to the bar instead of covering the screen.
    const styles = readFileSync(
      path.join(__dirname, '..', 'src/renderer/src', 'styles.css'),
      'utf8'
    )
    const base = styles.indexOf('\n.cr-selbar {')
    expect(base).toBeGreaterThan(-1)
    const bar = styles.slice(base, styles.indexOf('}', base))
    expect(bar).not.toContain('transform')
    // …and pin the replacement centering, so deleting it outright fails too.
    expect(bar).toContain('margin-inline: auto')
    expect(bar).toContain('width: fit-content')
  })
})

describe('ServedTeamCard — who is on, on the thing you published', () => {
  const team: ServedTeam = {
    serviceId: 'svc-research-crew',
    templateId: 'Research Crew',
    slug: 'research-crew',
    access: 'paid',
    priceUsd: '2.50',
    paymentRails: ['x402', 'stripe'],
    transport: 'lan' as const,
    address: 'http://192.168.1.20:8639/research-crew'
  }

  it('leads with the address, because that is the thing you hand over', () => {
    const html = renderToStaticMarkup(
      <ServedTeamCard
        team={team}
        door="Conductor"
        paymentStatus={EMPTY_SERVED_PAYMENT_STATUS}
        onConfigurePayments={noop}
        onStopped={noop}
        onClose={noop}
      />
    )
    expect(html).toContain('http://192.168.1.20:8639/research-crew')
    expect(html).toContain('COPY LINK')
    expect(html).toContain('Research Crew is taking calls.')
  })

  it('names the door and the price on one line', () => {
    const html = renderToStaticMarkup(
      <ServedTeamCard
        team={team}
        door="Conductor"
        paymentStatus={EMPTY_SERVED_PAYMENT_STATUS}
        onConfigurePayments={noop}
        onStopped={noop}
        onClose={noop}
      />
    )
    expect(html).toContain('Callers land on Conductor')
    expect(html).toContain('2.50 USD · a seat · USDC · card')
  })

  it('offers STOP SERVING and reassures the owner they can carry on', () => {
    const html = renderToStaticMarkup(
      <ServedTeamCard
        team={team}
        door="Conductor"
        paymentStatus={EMPTY_SERVED_PAYMENT_STATUS}
        onConfigurePayments={noop}
        onStopped={noop}
        onClose={noop}
      />
    )
    expect(html).toContain('STOP SERVING')
    expect(html).toContain('Keep working exactly as you did before')
  })

  it('an existing paid door with no rail offers the same setup sheet', () => {
    const html = renderToStaticMarkup(
      <ServedTeamCard
        team={{ ...team, paymentRails: [] }}
        door="Conductor"
        paymentStatus={EMPTY_SERVED_PAYMENT_STATUS}
        onConfigurePayments={noop}
        onStopped={noop}
        onClose={noop}
      />
    )
    expect(html).toContain('Research Crew needs a way to get paid.')
    expect(html).toContain('A paid door needs at least one way to pay you.')
    expect(html).toContain('Set up ways to get paid')
  })
})

describe('ImportServedSheet — one address, one orch card', () => {
  it('paints, and asks only for the address', () => {
    const html = renderToStaticMarkup(<ImportServedSheet onClose={noop} onImported={noop} />)
    expect(html).toContain('Import a team')
    expect(html).toContain('LOOK UP')
    expect(html).toContain('Paste the address')
  })

  it('the primary is disabled until something is pasted', () => {
    expect(renderToStaticMarkup(<ImportServedSheet onClose={noop} onImported={noop} />)).toContain(
      'disabled'
    )
  })
})

describe('served caller face — the page tells a caller what they can actually do', () => {
  const face = (
    access: CrewFace['access'],
    paymentRails: readonly ServedPaymentRail[]
  ): CrewFace => ({
    name: 'Research Crew',
    serviceId: 'svc-research-crew',
    slug: 'research-crew',
    address: 'http://192.168.1.20:8639/research-crew',
    version: 1,
    access,
    ...(access === 'paid' ? { priceUsd: '2.50' } : {}),
    door: 'Conductor',
    agents: 4,
    paymentRails
  })

  it('a paid face with no rails makes no promise of price or payment methods', () => {
    const html = renderServedCrewFace(face('paid', []), false)
    expect(html).toContain('This crew is not taking new callers right now.')
    expect(html).not.toContain('Choose any payment method')
    expect(html).not.toContain('2.50 USD to start')
  })

  it('an account face sends the caller through + IMPORT with a copy-ready address', () => {
    const html = renderServedCrewFace(face('account', []), false)
    expect(html).toContain('+ IMPORT')
    expect(html).toContain('http://192.168.1.20:8639/research-crew')
    expect(html).toContain('signs you in when it starts')
    expect(html).toContain('Conductor')
    expect(html).not.toContain('one tap')
  })

  it('a paid face with live rails explains that the card asks for payment at start', () => {
    const html = renderServedCrewFace(face('paid', ['x402']), false)
    expect(html).toContain('2.50 USD to start')
    expect(html).toContain('Pay with USDC on Base')
    expect(html).toContain('+ IMPORT')
    expect(html).toContain('takes the payment once, before anything is placed')
  })
})

describe('save and fork are separate product acts', () => {
  it('keeps FORK TEAM pure while retaining passive serving state', () => {
    const fork = src('TeamForkPicker.tsx')
    expect(fork).toContain('teamFork(spec)')
    expect(fork).toContain('TAKING CALLS ·')
    expect(fork).toContain('<span className="cr-chip cr-serving-badge"')
    expect(fork).not.toContain('<ShareOnSave')
    expect(fork).not.toContain('<ServedTeamCard')
    expect(fork).not.toContain('<PaymentSettingsSheet')
    expect(fork).not.toContain('.teamSave(')
    expect(fork).not.toContain('.servingServe(')
    expect(fork).not.toContain('SAVE TEAM')
    expect(fork).not.toContain('COPY LINK')
  })
})

describe('the retirements are real, not merely unmounted', () => {
  it('no per-agent export toggle survives on a roster row', () => {
    const row = src('AgentRow.tsx')
    expect(row).not.toContain('<ExportToggle')
    expect(row).not.toContain("from './ExportToggle'")
  })

  it('no crew chip family survives in the dock — the one entry is + IMPORT', () => {
    const dock = src('Dock.tsx')
    expect(dock).not.toContain('crew-chip')
    expect(dock).not.toContain('+ ADD BY LINK')
    expect(dock).toContain('+ IMPORT')
  })
})

describe('the card says who can open the link it just gave you', () => {
  /**
   * The address was handed out with no indication of how far it carries, so a
   * person could copy a 192.168 link and send it to another city. Reach is a
   * fact ABOUT the link, and the moment it matters is the moment it is copied.
   */
  const served = (transport: ServedTeam['transport']): ServedTeam => ({
    serviceId: 'svc-research-crew',
    templateId: 'Research Crew',
    slug: 'research-crew',
    access: 'account',
    address: 'http://192.168.1.20:8639/research-crew',
    transport,
    paymentRails: []
  })

  const render = (transport: ServedTeam['transport']): string =>
    renderToStaticMarkup(
      <ServedTeamCard
        team={served(transport)}
        door="Conductor"
        paymentStatus={EMPTY_SERVED_PAYMENT_STATUS}
        onConfigurePayments={noop}
        onStopped={noop}
        onClose={noop}
      />
    )

  it('a private door says so, and says what would widen it', () => {
    const html = render('lan')
    expect(html).toContain('Only people on this network can open it.')
    expect(html).toContain('turn on Tailscale')
  })

  it('a tailnet door names the tailnet, not the network', () => {
    const html = render('tailnet')
    expect(html).toContain('Only people on your tailnet can open it.')
    expect(html).not.toContain('Only people on this network')
  })

  it('a door anyone can reach needs no explanation beside it', () => {
    const html = render('relay')
    expect(html).toContain('Anyone with the link can open it.')
    expect(html).not.toContain('turn on Tailscale')
  })

  it('a relayed door hands out a name, and nothing about this machine', () => {
    // What a person copies and sends. It must be openable by whoever they send
    // it to, and it must not carry their home network's address to get there.
    const html = renderToStaticMarkup(
      <ServedTeamCard
        team={{
          ...served('relay'),
          slug: 'cookrew-alpha',
          address: 'https://cookrew.dev/@drej/cookrew-alpha'
        }}
        door="Pilot"
        paymentStatus={EMPTY_SERVED_PAYMENT_STATUS}
        onConfigurePayments={noop}
        onStopped={noop}
        onClose={noop}
      />
    )
    expect(html).toContain('https://cookrew.dev/@drej/cookrew-alpha')
    expect(html).toContain('Anyone with the link can open it.')
    expect(html).not.toContain('192.168')
    expect(html).not.toContain('8639')
  })

  it('reach is about reaching, never about being let in', () => {
    // The gate — sign-in, price, the owner's lending limit — is a different
    // sentence in a different place; this line must not imply entitlement.
    for (const transport of ['lan', 'tailnet', 'public', 'relay'] as const) {
      const line = MKT_SERVE[`mkt.serve.reach.${transport}` as const]
      expect(line, transport).not.toMatch(/free|pay|paid|price|sign in|account/i)
    }
  })
})
