import fc from 'fast-check'
import { describe, expect, test } from 'vitest'
import { bucket, murmur3 } from '../src/core/hash.ts'
import { armOf, decide, inTraffic, type Definition } from '../src/core/experiment.ts'

const definition = (patch: Partial<Definition> = {}): Definition =>
  ({ key: 'new-header', status: 'running', fallback: 'control', treatmentShare: 50, traffic: 100, audience: [], ...patch })
const ids = Array.from({ length: 20_000 }, (_, i) => `user-${i}`)

describe('hash', () => {
  // Published MurmurHash3 x86_32 vectors.
  test.each([
    ['', 0, 0], ['', 1, 0x514e28b7], ['a', 0x9747b28c, 0x7fa09ea6], ['aa', 0x9747b28c, 0x5d211726], ['aaa', 0x9747b28c, 0x283e0130],
    ['aaaa', 0x9747b28c, 0x5a97808a], ['abc', 0, 0xb3dd93fa], ['Hello, world!', 0x9747b28c, 0x24884cba], ['ππππππππ', 0x9747b28c, 0xd58063c1],
  ])('murmur3(%j, %i)', (text, seed, expected) => expect(murmur3(text, seed)).toBe(expected))

  test('buckets stay in [0, 100)', () => {
    fc.assert(fc.property(fc.string(), fc.string(), (a, b) => { const n = bucket(a, b); return n >= 0 && n < 100 }))
  })
})

describe('assignment', () => {
  test('the same user always gets the same answer', () => {
    fc.assert(fc.property(fc.uuid(), fc.integer({ min: 1, max: 99 }), (id, treatmentShare) => {
      expect(decide(definition({ treatmentShare }), id)).toEqual(decide(definition({ treatmentShare }), id))
    }))
  })

  test('raising traffic never removes or moves anybody', () => {
    fc.assert(fc.property(fc.uuid(), fc.nat(100), fc.nat(100), (id, a, b) => {
      const before = decide(definition({ traffic: Math.min(a, b) }), id)
      const after = decide(definition({ traffic: Math.max(a, b) }), id)
      if (before.enrolled) expect(after).toEqual(before)
    }))
  })

  test.each([10, 50, 80])('a %i% share comes out at about that', (treatmentShare) => {
    const treated = ids.filter((id) => armOf(definition({ treatmentShare }), id) === 'treatment').length
    expect(Math.abs(treated / ids.length - treatmentShare / 100)).toBeLessThan(0.012)
  })

  test('a 10% ramp still splits evenly, because traffic and arm use separate hashes', () => {
    const enrolled = ids.filter((id) => inTraffic(definition({ traffic: 10 }), id))
    const treated = enrolled.filter((id) => armOf(definition(), id) === 'treatment').length
    expect(enrolled.length).toBeGreaterThan(1800)
    expect(Math.abs(treated / enrolled.length - 0.5)).toBeLessThan(0.04)
  })

  test('two experiments split independently', () => {
    const both = ids.filter((id) => armOf(definition(), id) === 'treatment' && armOf(definition({ key: 'other' }), id) === 'treatment').length
    expect(Math.abs(both / ids.length - 0.25)).toBeLessThan(0.012)
  })
})

describe('who is in', () => {
  test('when it is not running everybody gets the fallback and nobody is enrolled', () => {
    for (const status of ['draft', 'stopped'] as const)
      expect(decide(definition({ status, fallback: 'treatment' }), 'ann')).toEqual({ arm: 'treatment', enrolled: false, reason: 'not-running' })
  })

  test('audience rules must all match', () => {
    const d = definition({ audience: [{ attribute: 'device', op: 'in', values: ['phone'] }, { attribute: 'country', op: 'not-in', values: ['CA'] }] })
    expect(decide(d, 'ann', { device: 'phone', country: 'US' }).enrolled).toBe(true)
    expect(decide(d, 'ann', { device: 'phone', country: 'CA' })).toEqual({ arm: 'control', enrolled: false, reason: 'audience' })
    expect(decide(d, 'ann', { device: 'laptop', country: 'US' }).reason).toBe('audience')
  })

  test('an unknown attribute never matches, not even not-in', () => {
    const d = definition({ audience: [{ attribute: 'country', op: 'not-in', values: ['CA'] }] })
    expect(decide(d, 'ann').reason).toBe('audience')
  })

  test('zero traffic enrols nobody', () => expect(ids.some((id) => decide(definition({ traffic: 0 }), id).enrolled)).toBe(false))
})
