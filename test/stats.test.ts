import fc from 'fast-check'
import { describe, expect, test } from 'vitest'
import { compare, erfc, splitP, twoSidedP, variance, type ArmStats } from '../src/core/stats.ts'
import { emptyCounts, simulate, type PeekingSetup } from '../src/core/peeking.ts'

const rate = (users: number, hits: number): ArmStats => ({ users, sum: hits, sumSquares: hits, active: hits })

describe('known values', () => {
  test('erfc and p-values match published tables', () => {
    expect(erfc(0)).toBeCloseTo(1, 6)
    expect(erfc(1)).toBeCloseTo(0.1572992, 6)
    expect(erfc(-1)).toBeCloseTo(1.8427008, 6)
    expect(twoSidedP(1.959964)).toBeCloseTo(0.05, 6)
    expect(twoSidedP(-2.575829)).toBeCloseTo(0.01, 6)
  })

  test('variance matches the textbook formula', () => {
    const values = [2, 4, 4, 4, 5, 5, 7, 9]
    const sum = values.reduce((a, b) => a + b)
    const sumSquares = values.reduce((a, b) => a + b * b, 0)
    expect(variance({ users: 8, sum, sumSquares, active: 8 })).toBeCloseTo(32 / 7, 10)
  })

  test('the classic interval for 100/1000 against 130/1000', () => {
    const c = compare(rate(1000, 100), rate(1000, 130), 0.02)!
    expect(c.diff).toBeCloseTo(0.03, 10)
    // se = sqrt(.1*.9/999 + .13*.87/999) = 0.0142652; diff ± 1.96 se
    expect(c.classic.low).toBeCloseTo(0.00204, 4)
    expect(c.classic.high).toBeCloseTo(0.05796, 4)
    expect(c.classic.p).toBeCloseTo(0.0355, 3)
  })

  test('split check: 5,000 and 5,200 is normal, 5,000 and 5,500 is not', () => {
    expect(splitP(5000, 5200, 50)).toBeCloseTo(0.0477, 3)
    expect(splitP(5000, 5500, 50)).toBeLessThan(1e-5)
    expect(splitP(9000, 1000, 10)).toBe(1)
    expect(splitP(0, 0, 50)).toBe(1)
  })
})

describe('sequential interval', () => {
  const arms = fc.record({
    n: fc.integer({ min: 50, max: 50_000 }), m: fc.integer({ min: 50, max: 50_000 }),
    a: fc.double({ min: 0.02, max: 0.98, noNaN: true }), b: fc.double({ min: 0.02, max: 0.98, noNaN: true }),
    tau: fc.double({ min: 0.002, max: 0.2, noNaN: true }),
  }).map(({ n, m, a, b, tau }) => ({ c: rate(n, Math.max(1, Math.min(n - 1, Math.round(n * a)))), t: rate(m, Math.max(1, Math.min(m - 1, Math.round(m * b)))), tau }))

  test('is never narrower than the classic one', () => {
    fc.assert(fc.property(arms, ({ c, t, tau }) => {
      const r = compare(c, t, tau)!
      expect(r.sequential.low).toBeLessThan(r.classic.low)
      expect(r.sequential.high).toBeGreaterThan(r.classic.high)
    }))
  })

  test('excludes zero exactly when its p-value is below 0.05', () => {
    fc.assert(fc.property(arms, ({ c, t, tau }) => {
      const { low, high, p } = compare(c, t, tau)!.sequential
      fc.pre(Math.abs(p - 0.05) > 1e-9)
      expect(low > 0 || high < 0).toBe(p < 0.05)
    }))
  })

  test('swapping the arms mirrors it', () => {
    fc.assert(fc.property(arms, ({ c, t, tau }) => {
      const one = compare(c, t, tau)!
      const two = compare(t, c, tau)!
      expect(two.sequential.low).toBeCloseTo(-one.sequential.high, 10)
      expect(two.sequential.p).toBeCloseTo(one.sequential.p, 10)
    }))
  })

  test('has nothing to say without variation', () => {
    expect(compare(rate(1000, 0), rate(1000, 0), 0.02)).toBeNull()
    expect(compare(rate(1, 0), rate(1000, 10), 0.02)).toBeNull()
  })
})

describe('simulated experiments', () => {
  const setup: PeekingSetup = { experiments: 1500, looks: 20, usersPerLook: 400, baseline: 0.1, effect: 0, mde: 0.02, seed: 7 }

  test('daily checks break the classic test and not the sequential one', () => {
    const r = simulate(setup, emptyCounts(setup.looks), setup.experiments)
    expect(r.classicOnce / r.done).toBeGreaterThan(0.03)
    expect(r.classicOnce / r.done).toBeLessThan(0.07)
    expect(r.classic.at(-1)! / r.done).toBeGreaterThan(0.18)
    expect(r.sequential.at(-1)! / r.done).toBeLessThan(0.05)
  })

  test('the sequential test still finds a real effect most of the time', () => {
    const r = simulate({ ...setup, effect: 0.02 }, emptyCounts(setup.looks), 400)
    expect(r.sequential.at(-1)! / r.done).toBeGreaterThan(0.75)
  })

  test('running in slices gives the same counts as running at once', () => {
    let sliced = emptyCounts(setup.looks)
    for (let i = 0; i < 4; i++) sliced = simulate(setup, sliced, 25)
    expect(sliced).toEqual(simulate(setup, emptyCounts(setup.looks), 100))
  })
})
