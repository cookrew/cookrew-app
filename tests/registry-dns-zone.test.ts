import { describe, expect, it } from 'vitest'
import { DNS_CLASS_IN, DNS_TYPE, RCODE } from '../registry/src/dns-wire'
import { readNameServers } from '../registry/src/dns-glue'
import * as zoneModule from '../registry/src/dns-zone'
import {
  ADDRESS_TTL,
  NEGATIVE_TTL,
  REACH_TTL_MS,
  TXT_TTL,
  addressFromLabel,
  createZone,
  labelForAddress,
  type ReachedDevice,
  type Responder
} from '../registry/src/dns-zone'

/**
 * THE ZONE'S RULES — and above all THE GATE.
 *
 * A name under d.cookrew.dev exists only while a signed-in Mac is publishing
 * that exact address in its current reach card. Every other question here is a
 * different way of asking that one: an address the Mac never published, a Mac
 * we have never heard of, a card that went stale, a zone transfer that would
 * hand over the lot.
 */

const ZONE = 'd.cookrew.dev'
const MAC = 'abcd1234-aaaa-bbbb-cccc-000000000001'
const OTHER = 'abcd1234-aaaa-bbbb-cccc-000000000002'

let clock = 1_757_000_000_000
const cards = new Map<string, ReachedDevice>()
const challenges = new Map<string, string[]>()

const zone = (): Responder =>
  createZone({
    zone: ZONE,
    ns: [
      { host: `ns1.${ZONE}`, address: '203.0.113.10' },
      { host: `ns2.${ZONE}`, address: '203.0.113.11' }
    ],
    reach: { find: (id) => cards.get(id) ?? null },
    challenges: { textsFor: (id) => challenges.get(id) ?? [] },
    changedAt: () => clock,
    now: () => clock
  })

const ask = (name: string, type: number, klass = DNS_CLASS_IN): ReturnType<Responder> =>
  zone()({ name, type, class: klass })

const publish = (id: string, addresses: string[], at = clock): void => {
  cards.set(id, { addresses, at })
}

describe('addresses, gated by the reach card', () => {
  it('answers an IPv4 label the Mac is publishing, and nothing else', () => {
    cards.clear()
    publish(MAC, ['192.168.2.40', '10.0.0.7'])
    const found = ask(`192-168-2-40.${MAC}.${ZONE}`, DNS_TYPE.A)
    expect(found.rcode).toBe(RCODE.NOERROR)
    expect(found.aa).toBe(true)
    expect(found.answers).toEqual([
      { name: `192-168-2-40.${MAC}.${ZONE}`, type: 'A', ttl: ADDRESS_TTL, address: '192.168.2.40' }
    ])

    // The same label under a DIFFERENT Mac is not a name at all.
    const wrong = ask(`192-168-2-40.${OTHER}.${ZONE}`, DNS_TYPE.A)
    expect(wrong.rcode).toBe(RCODE.NXDOMAIN)
    expect(wrong.authority[0]?.type).toBe('SOA')
    expect(wrong.authority[0]?.ttl).toBe(NEGATIVE_TTL)
  })

  it('is not sslip.io: an address this Mac never published does not resolve', () => {
    cards.clear()
    publish(MAC, ['192.168.2.40'])
    for (const label of ['1-2-3-4', '8-8-8-8', '169-254-1-1', '192-168-2-41']) {
      expect(ask(`${label}.${MAC}.${ZONE}`, DNS_TYPE.A).rcode).toBe(RCODE.NXDOMAIN)
    }
  })

  it('answers IPv6 in both spellings, because `--` stands for a run of zeros', () => {
    cards.clear()
    publish(MAC, ['fd7a:115c:a1e0::1234', '::1'])
    const compressed = ask(`fd7a-115c-a1e0--1234.${MAC}.${ZONE}`, DNS_TYPE.AAAA)
    expect(compressed.answers[0]).toMatchObject({ type: 'AAAA', address: 'fd7a:115c:a1e0:0:0:0:0:1234' })
    // Spelled out in full, the same address, and the card still matches by bytes.
    const long = ask(`fd7a-115c-a1e0-0-0-0-0-1234.${MAC}.${ZONE}`, DNS_TYPE.AAAA)
    expect(long.answers[0]).toMatchObject({ type: 'AAAA', address: 'fd7a:115c:a1e0:0:0:0:0:1234' })
    // A leading `--` is `::` at the front.
    expect(ask(`--1.${MAC}.${ZONE}`, DNS_TYPE.AAAA).answers[0]).toMatchObject({ address: '0:0:0:0:0:0:0:1' })
  })

  it('answers NODATA, not NXDOMAIN, when the name exists but the type does not', () => {
    cards.clear()
    publish(MAC, ['192.168.2.40'])
    const wrongType = ask(`192-168-2-40.${MAC}.${ZONE}`, DNS_TYPE.AAAA)
    expect(wrongType.rcode).toBe(RCODE.NOERROR)
    expect(wrongType.answers).toHaveLength(0)
    expect(wrongType.authority[0]?.type).toBe('SOA')
    // And the Mac's own label is an empty non-terminal while it publishes.
    const bare = ask(`${MAC}.${ZONE}`, DNS_TYPE.A)
    expect(bare.rcode).toBe(RCODE.NOERROR)
    expect(bare.answers).toHaveLength(0)
    cards.clear()
    expect(ask(`${MAC}.${ZONE}`, DNS_TYPE.A).rcode).toBe(RCODE.NXDOMAIN)
  })

  it('lets a card go stale rather than pointing at whoever holds that address now', () => {
    cards.clear()
    publish(MAC, ['192.168.2.40'], clock - REACH_TTL_MS + 1000)
    expect(ask(`192-168-2-40.${MAC}.${ZONE}`, DNS_TYPE.A).rcode).toBe(RCODE.NOERROR)
    publish(MAC, ['192.168.2.40'], clock - REACH_TTL_MS - 1000)
    expect(ask(`192-168-2-40.${MAC}.${ZONE}`, DNS_TYPE.A).rcode).toBe(RCODE.NXDOMAIN)
  })

  it('refuses a device label that is not one, without asking the store', () => {
    cards.clear()
    let asked = 0
    const guarded = createZone({
      zone: ZONE,
      ns: [{ host: `ns1.${ZONE}`, address: '203.0.113.10' }],
      reach: {
        find: (id) => {
          asked += 1
          return cards.get(id) ?? null
        }
      },
      challenges: { textsFor: () => [] },
      changedAt: () => clock,
      now: () => clock
    })
    expect(guarded({ name: `192-168-2-40.x.${ZONE}`, type: DNS_TYPE.A, class: 1 }).rcode).toBe(RCODE.NXDOMAIN)
    expect(asked).toBe(0)
  })
})

describe('the challenge name', () => {
  it('answers TXT while an order is in flight, and NXDOMAIN once it is gone', () => {
    challenges.clear()
    expect(ask(`_acme-challenge.${MAC}.${ZONE}`, DNS_TYPE.TXT).rcode).toBe(RCODE.NXDOMAIN)
    challenges.set(MAC, ['a-digest', 'a-second-digest'])
    const found = ask(`_acme-challenge.${MAC}.${ZONE}`, DNS_TYPE.TXT)
    expect(found.rcode).toBe(RCODE.NOERROR)
    expect(found.answers).toHaveLength(2)
    expect(found.answers[0]).toMatchObject({ type: 'TXT', ttl: TXT_TTL, text: 'a-digest' })
    // Another type at a name that exists is NODATA.
    expect(ask(`_acme-challenge.${MAC}.${ZONE}`, DNS_TYPE.A).rcode).toBe(RCODE.NOERROR)
    expect(ask(`_acme-challenge.${MAC}.${ZONE}`, DNS_TYPE.A).answers).toHaveLength(0)
    challenges.clear()
    expect(ask(`_acme-challenge.${MAC}.${ZONE}`, DNS_TYPE.TXT).rcode).toBe(RCODE.NXDOMAIN)
  })

  it('needs no reach card: a Mac proves the name before it has published one', () => {
    cards.clear()
    challenges.set(MAC, ['a-digest'])
    expect(ask(`_acme-challenge.${MAC}.${ZONE}`, DNS_TYPE.TXT).answers).toHaveLength(1)
    challenges.clear()
  })
})

describe('the apex and the name servers', () => {
  it('answers SOA with a serial in seconds and NS from the flags', () => {
    const soa = ask(ZONE, DNS_TYPE.SOA)
    expect(soa.aa).toBe(true)
    expect(soa.answers[0]).toMatchObject({ type: 'SOA', name: ZONE })
    const record = soa.answers[0]
    if (record.type !== 'SOA') throw new Error('expected SOA')
    expect(record.soa.serial).toBe(Math.floor(clock / 1000))
    expect(record.soa.mname).toBe(`ns1.${ZONE}`)
    expect(record.soa.minimum).toBe(NEGATIVE_TTL)

    const ns = ask(ZONE, DNS_TYPE.NS)
    expect(ns.answers.map((r) => (r.type === 'NS' ? r.host : ''))).toEqual([`ns1.${ZONE}`, `ns2.${ZONE}`])
    // Anything else at the apex is NODATA, not NXDOMAIN.
    expect(ask(ZONE, DNS_TYPE.A).rcode).toBe(RCODE.NOERROR)
    expect(ask(ZONE, DNS_TYPE.A).answers).toHaveLength(0)
  })

  it('answers the glue addresses for its own name servers', () => {
    expect(ask(`ns1.${ZONE}`, DNS_TYPE.A).answers[0]).toMatchObject({ type: 'A', address: '203.0.113.10' })
    expect(ask(`ns2.${ZONE}`, DNS_TYPE.A).answers[0]).toMatchObject({ type: 'A', address: '203.0.113.11' })
    expect(ask(`ns1.${ZONE}`, DNS_TYPE.AAAA).answers).toHaveLength(0)
    expect(ask(`ns3.${ZONE}`, DNS_TYPE.A).rcode).toBe(RCODE.NXDOMAIN)
  })
})

describe('what is refused outright', () => {
  it('refuses ANY, AXFR and IXFR — a zone dump is everyone’s addresses at once', () => {
    for (const type of [DNS_TYPE.ANY, DNS_TYPE.AXFR, DNS_TYPE.IXFR]) {
      const out = ask(ZONE, type)
      expect(out.rcode).toBe(RCODE.REFUSED)
      expect(out.aa).toBe(false)
      expect(out.answers).toHaveLength(0)
      expect(out.authority).toHaveLength(0)
    }
  })

  it('refuses a class we do not serve and a name outside the zone', () => {
    expect(ask(ZONE, DNS_TYPE.SOA, 3).rcode).toBe(RCODE.REFUSED)
    // No SOA in a refusal for somebody else's name: we are nobody's resolver.
    const outside = ask('www.google.com', DNS_TYPE.A)
    expect(outside.rcode).toBe(RCODE.REFUSED)
    expect(outside.authority).toHaveLength(0)
    // A near miss is still outside.
    expect(ask('notd.cookrew.dev', DNS_TYPE.A).rcode).toBe(RCODE.REFUSED)
  })

  it('refuses a name with more labels than the zone has shapes', () => {
    cards.clear()
    publish(MAC, ['192.168.2.40'])
    expect(ask(`a.b.192-168-2-40.${MAC}.${ZONE}`, DNS_TYPE.A).rcode).toBe(RCODE.NXDOMAIN)
  })
})

describe('the label mapping, both ways', () => {
  it('round trips every form a reach card can hold', () => {
    expect(labelForAddress('192.168.2.40')).toBe('192-168-2-40')
    expect(labelForAddress('fd7a:115c:a1e0::1234')).toBe('fd7a-115c-a1e0--1234')
    expect(labelForAddress('::1')).toBe('--1')
    expect(labelForAddress('mac.tail1234.ts.net')).toBeNull()
    for (const address of ['192.168.2.40', 'fd7a:115c:a1e0::1234', '::1', '100.101.102.103']) {
      const label = labelForAddress(address)
      expect(label).not.toBeNull()
      expect(addressFromLabel(label!)).not.toBeNull()
    }
    expect(addressFromLabel('a--b--c')).toBeNull()
    expect(addressFromLabel('not-an-address')).toBeNull()
  })
})

/**
 * M2 — THE GLUE, WHICH IS TYPED BY HAND INTO SOMEBODY ELSE'S ZONE.
 *
 * `--dns-ns host=address` accepted any string on the right of the `=`. The
 * zone then answered `ns1.d.cookrew.dev A` from it, found it would not encode
 * as rdata, and returned NODATA — so the delegation was broken in a way
 * nothing said out loud, and the symptom was an intermittent lookup failure
 * that looks like somebody else's resolver. It refuses at boot now, read by
 * the same parser that would have had to serve it.
 */
describe('the name servers a deployment is given', () => {
  it('takes a host and a literal address, one or several', () => {
    expect(readNameServers('ns1.d.cookrew.dev=203.0.113.10')).toEqual([
      { host: 'ns1.d.cookrew.dev', address: '203.0.113.10' }
    ])
    expect(readNameServers('NS1.d.cookrew.dev=203.0.113.10,ns2.d.cookrew.dev=2001:db8::53')).toEqual([
      { host: 'ns1.d.cookrew.dev', address: '203.0.113.10' },
      { host: 'ns2.d.cookrew.dev', address: '2001:db8::53' }
    ])
  })

  it('refuses anything on the right of the = that is not an address', () => {
    for (const spec of [
      '',
      'ns1.d.cookrew.dev',
      'ns1.d.cookrew.dev=',
      'ns1.d.cookrew.dev=ns2.example.com',
      'ns1.d.cookrew.dev=203.0.113.10.',
      'ns1.d.cookrew.dev=203.0.113.010',
      'ns1.d.cookrew.dev=999.1.1.1',
      'ns1.d.cookrew.dev=localhost',
      '=203.0.113.10',
      'ns1=203.0.113.10',
      'ns1.d.cookrew.dev=203.0.113.10,ns2.d.cookrew.dev=nonsense'
    ]) {
      expect(readNameServers(spec)).toBeNull()
    }
  })

  it('agrees with the zone: what boots is exactly what gets served', () => {
    const ns = readNameServers('ns1.d.cookrew.dev=203.0.113.10')!
    const zone = createZone({
      zone: ZONE,
      ns,
      reach: { find: () => null },
      challenges: { textsFor: () => [] },
      changedAt: () => 1_757_000_000_000
    })
    const answer = zone({ name: 'ns1.d.cookrew.dev', type: DNS_TYPE.A, class: DNS_CLASS_IN })
    expect(answer.answers).toHaveLength(1)
    expect(answer.answers[0]).toMatchObject({ type: 'A', address: '203.0.113.10' })
  })
})

describe('the HTTP oracle reads the same zone', () => {
  // GET /v2/names/<host> exists so a phone can tell "the browser refused" from
  // "the name is not answered" with a fact instead of a stopwatch
  // (2026-10-04: a negative DNS answer in 4 ms read as a browser refusal).
  it('says live for a name the zone answers, with the address it would answer', () => {
    const { lookupName } = zoneModule
    const cards = new Map([[MAC, { addresses: ['192.168.1.24'], at: 1_000 }]])
    const respond = createZone({
      zone: ZONE,
      ns: [{ host: `ns1.${ZONE}`, address: '203.0.113.10' }],
      reach: { find: (id) => cards.get(id) ?? null },
      challenges: { textsFor: () => [] },
      changedAt: () => 1_000,
      now: () => 2_000
    })
    expect(lookupName(respond, `192-168-1-24.${MAC}.${ZONE}`)).toEqual({ live: true, address: '192.168.1.24' })
    expect(lookupName(respond, `192-168-1-24.${MAC}.${ZONE}.`)).toEqual({ live: true, address: '192.168.1.24' })
    expect(lookupName(respond, `192-168-1-24.${MAC}.${ZONE}`.toUpperCase())).toEqual({ live: true, address: '192.168.1.24' })
  })

  it('says dead for an address the card does not hold, an unknown device, a stale card, and the apex', () => {
    const { lookupName } = zoneModule
    const cards = new Map([[MAC, { addresses: ['192.168.1.24'], at: 1_000 }]])
    let clock = 2_000
    const respond = createZone({
      zone: ZONE,
      ns: [{ host: `ns1.${ZONE}`, address: '203.0.113.10' }],
      reach: { find: (id) => cards.get(id) ?? null },
      challenges: { textsFor: () => [] },
      changedAt: () => 1_000,
      now: () => clock
    })
    expect(lookupName(respond, `10-0-0-9.${MAC}.${ZONE}`)).toEqual({ live: false })
    expect(lookupName(respond, `192-168-1-24.ffffffff-1111-2222-3333-444444444444.${ZONE}`)).toEqual({ live: false })
    expect(lookupName(respond, ZONE)).toEqual({ live: false })
    expect(lookupName(respond, `192-168-1-24.${MAC}.example.com`)).toEqual({ live: false })
    clock = 1_000 + 24 * 60 * 60 * 1000 + 1
    expect(lookupName(respond, `192-168-1-24.${MAC}.${ZONE}`)).toEqual({ live: false })
  })
})

describe('how long a resolver may keep an address', () => {
  it('long: a name ENCODES its address, so a cached answer can never point at the wrong machine', () => {
    // The old 60 s was written as if the record could go stale ("a Mac
    // changing Wi-Fi must not be wrong for longer"). It cannot: a Mac that
    // changes Wi-Fi gets a NEW name, and 192-168-2-40.<id> answers
    // 192.168.2.40 or nothing, forever. What a short TTL actually did was
    // make every probe a cold lookup — the phone races once a minute, the
    // record expired in between, and a cold chain from the phone's ISP to
    // this zone cost more than the probe's deadline (2026-10-11).
    expect(ADDRESS_TTL).toBeGreaterThanOrEqual(3600)
    // "No" stays short: a name that does not exist yet is about to.
    expect(NEGATIVE_TTL).toBeLessThanOrEqual(60)
  })
})

describe('a port of the Mac (B1: p<port>--<address>.<id>)', () => {
  const { splitForwardLabel } = zoneModule

  it('resolves exactly as its address does, under the same gate', () => {
    cards.clear()
    publish(MAC, ['192.168.2.40', 'fd7a:115c:a1e0::1234', '::1'])
    const v4 = ask(`p5173--192-168-2-40.${MAC}.${ZONE}`, DNS_TYPE.A)
    expect(v4.rcode).toBe(RCODE.NOERROR)
    expect(v4.answers).toEqual([
      { name: `p5173--192-168-2-40.${MAC}.${ZONE}`, type: 'A', ttl: ADDRESS_TTL, address: '192.168.2.40' }
    ])
    const v6 = ask(`p8080--fd7a-115c-a1e0--1234.${MAC}.${ZONE}`, DNS_TYPE.AAAA)
    expect(v6.rcode).toBe(RCODE.NOERROR)
    expect(v6.answers[0]).toMatchObject({ type: 'AAAA', address: 'fd7a:115c:a1e0:0:0:0:0:1234' })
    // An IPv6 label that itself starts with `--`.
    expect(ask(`p5173----1.${MAC}.${ZONE}`, DNS_TYPE.AAAA).rcode).toBe(RCODE.NOERROR)
    // NODATA for the wrong family, like the bare name.
    const wrongType = ask(`p5173--192-168-2-40.${MAC}.${ZONE}`, DNS_TYPE.AAAA)
    expect(wrongType.rcode).toBe(RCODE.NOERROR)
    expect(wrongType.answers).toEqual([])
  })

  it('does not widen the gate: unpublished address, other Mac, stale card', () => {
    cards.clear()
    publish(MAC, ['192.168.2.40'])
    expect(ask(`p5173--192-168-2-41.${MAC}.${ZONE}`, DNS_TYPE.A).rcode).toBe(RCODE.NXDOMAIN)
    expect(ask(`p5173--192-168-2-40.${OTHER}.${ZONE}`, DNS_TYPE.A).rcode).toBe(RCODE.NXDOMAIN)
    publish(MAC, ['192.168.2.40'], clock - REACH_TTL_MS - 1)
    expect(ask(`p5173--192-168-2-40.${MAC}.${ZONE}`, DNS_TYPE.A).rcode).toBe(RCODE.NXDOMAIN)
  })

  it('refuses ports the Mac never forwards and shapes that are not one', () => {
    cards.clear()
    publish(MAC, ['192.168.2.40'])
    for (const label of [
      'p80--192-168-2-40', // below 1024 (and IDNA-reserved at 3–4)
      'p1023--192-168-2-40',
      'p65536--192-168-2-40',
      'p05173--192-168-2-40',
      'p5173-192-168-2-40',
      'p5173--',
      'p5173--p5173--192-168-2-40',
      'x5173--192-168-2-40'
    ]) {
      expect(ask(`${label}.${MAC}.${ZONE}`, DNS_TYPE.A).rcode, label).toBe(RCODE.NXDOMAIN)
    }
    // A port name is one label; two labels under the id is not a name.
    expect(ask(`p5173.192-168-2-40.${MAC}.${ZONE}`, DNS_TYPE.A).rcode).toBe(RCODE.NXDOMAIN)
  })

  it('splits only the shape it promises', () => {
    expect(splitForwardLabel('p5173--192-168-2-40')).toEqual({ port: 5173, address: '192-168-2-40' })
    expect(splitForwardLabel('p65535----1')).toEqual({ port: 65535, address: '--1' })
    expect(splitForwardLabel('192-168-2-40')).toBeNull()
    expect(splitForwardLabel('fd7a--1')).toBeNull()
    // Longest possible label still fits in 63 octets.
    expect(`p65535--${labelForAddress('ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff')}`.length).toBeLessThanOrEqual(63)
  })
})
