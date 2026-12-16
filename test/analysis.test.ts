import fc from 'fast-check'
import { describe, expect, test } from 'vitest'
import { dailyLooks, DAY, judge, type ExposedUser, type MetricEvent, type MetricResult } from '../src/core/analysis.ts'
import type { Guardrail, Metric } from '../src/core/experiment.ts'
import type { Comparison } from '../src/core/stats.ts'

const orders: Metric = { event: 'order', label: 'Orders', kind: 'rate', good: 'up', mde: 0.02 }
const spend: Metric = { event: 'order', label: 'Spend', kind: 'value', good: 'up', mde: 1 }
const user = (userId: string, arm: ExposedUser['arm'], at: number): ExposedUser => ({ userId, arm, at })
const event = (userId: string, at: number, value = 1, name = 'order'): MetricEvent => ({ userId, at, value, name })

describe('daily looks', () => {
  test('only counts what happened after the first exposure', () => {
    const [look] = dailyLooks([user('a', 'control', 100)], [event('a', 99), event('b', 200)], orders, 0, DAY)
    expect(look!.arms.control).toEqual({ users: 1, sum: 0, sumSquares: 0, active: 0 })
  })

  test('an event in the same millisecond as the exposure counts', () => {
    expect(dailyLooks([user('a', 'control', 100)], [event('a', 100)], orders, 0, DAY)[0]!.arms.control.sum).toBe(1)
  })

  test('a rate counts each person once, a value adds up', () => {
    const users = [user('a', 'treatment', 0)]
    const events = [event('a', 1, 10), event('a', 2, 5), event('a', 3, 99, 'other')]
    expect(dailyLooks(users, events, orders, 0, DAY)[0]!.arms.treatment).toEqual({ users: 1, sum: 1, sumSquares: 1, active: 1 })
    expect(dailyLooks(users, events, spend, 0, DAY)[0]!.arms.treatment).toEqual({ users: 1, sum: 15, sumSquares: 225, active: 1 })
  })

  test('each day sees only what had happened by then, and nothing after the end', () => {
    const users = [user('a', 'control', 1), user('b', 'control', DAY + 1), user('c', 'control', 2 * DAY + 5)]
    const looks = dailyLooks(users, [event('a', DAY + 2), event('b', 2 * DAY + 2)], orders, 0, 2 * DAY + 1)
    expect(looks.map((l) => [l.day, l.arms.control.users, l.arms.control.sum])).toEqual([[1, 1, 0], [2, 2, 1], [3, 2, 1]])
  })

  test('the running totals match adding everything up at the end', () => {
    const rows = fc.array(fc.record({ who: fc.nat(8), at: fc.nat(5 * DAY), value: fc.integer({ min: -20, max: 50 }) }), { maxLength: 40 })
    fc.assert(fc.property(rows, fc.array(fc.nat(5 * DAY), { minLength: 9, maxLength: 9 }), (events, starts) => {
      const users = starts.map((at, i) => user(`u${i}`, i % 2 ? 'treatment' : 'control', at))
      const last = dailyLooks(users, events.map((e) => event(`u${e.who}`, e.at, e.value)), spend, 0, 5 * DAY).at(-1)!
      const totals = users.map((u, i) => events.filter((e) => e.who === i && e.at >= u.at).reduce((s, e) => s + e.value, 0))
      for (const [arm, parity] of [['control', 0], ['treatment', 1]] as const) {
        const mine = totals.filter((_, i) => i % 2 === parity)
        expect(last.arms[arm].sum).toBe(mine.reduce((s, v) => s + v, 0))
        expect(last.arms[arm].sumSquares).toBe(mine.reduce((s, v) => s + v * v, 0))
      }
    }))
  })

  test('stays silent on small groups', () => {
    const users = Array.from({ length: 398 }, (_, i) => user(`u${i}`, i % 2 ? 'treatment' : 'control', 0))
    const events = users.slice(0, 200).map((u) => event(u.userId, 1))
    expect(dailyLooks(users, events, orders, 0, DAY)[0]!.comparison).toBeNull()
    users.push(user('x', 'control', 0), user('y', 'treatment', 0))
    expect(dailyLooks(users, events, orders, 0, DAY)[0]!.comparison).not.toBeNull()
  })
})

describe('verdict', () => {
  const fine = { control: 5000, treatment: 5000, p: 1 }
  const result = <M extends Metric>(metric: M, range: [number, number] | null): MetricResult<M> => {
    const arm = { users: 5000, sum: 500, sumSquares: 500, active: 500 }
    const interval = range && { low: range[0], high: range[1], p: 0.5 }
    const comparison: Comparison | null = interval && { diff: (interval.low + interval.high) / 2, classic: interval, sequential: interval }
    const latest = { day: 5, arms: { control: arm, treatment: arm }, comparison }
    return { metric, looks: [latest], latest }
  }
  const errors: Guardrail = { event: 'error', label: 'Errors', kind: 'rate', good: 'down', mde: 0.01, tolerance: 0.005 }
  const code = (main: [number, number] | null, guard?: [number, number] | null, split = fine) =>
    judge(split, result(orders, main), guard === undefined ? [] : [result(errors, guard)]).code

  test('nobody yet', () => expect(code(null, undefined, { control: 0, treatment: 0, p: 1 })).toBe('no-data'))
  test('not enough yet', () => expect(code(null)).toBe('collecting'))
  test('a clear win', () => expect(code([0.01, 0.03])).toBe('wins'))
  test('a clear loss', () => expect(code([-0.03, -0.01])).toBe('loses'))
  test('a broken split beats everything, a win included', () => expect(code([0.01, 0.03], undefined, { ...fine, p: 0.0009 })).toBe('bad-split'))
  test('a win with a harmed guardrail is not a win', () => expect(code([0.01, 0.03], [0.001, 0.02])).toBe('guardrail-harm'))
  test('a guardrail that improved is fine', () => expect(code([0.01, 0.03], [-0.02, -0.001])).toBe('wins'))
  test('a guardrail that might still exceed its tolerance keeps it running', () => {
    expect(code([0.01, 0.03], [-0.004, 0.006])).toBe('guardrail-open')
    expect(code([0.01, 0.03], [-0.004, 0.004])).toBe('wins')
    expect(code([0.01, 0.03], null)).toBe('guardrail-open')
  })
  test('a guardrail can raise the alarm before the main metric has enough data', () => expect(code(null, [0.001, 0.02])).toBe('guardrail-harm'))
  test('too small to matter is different from not knowing', () => {
    expect(code([-0.015, 0.015])).toBe('no-difference')
    expect(code([-0.015, 0.025])).toBe('undecided')
    expect(code([-0.025, 0.015])).toBe('undecided')
  })
  test('for a metric that should fall, down is a win', () => {
    const fall: Metric = { ...orders, good: 'down' }
    expect(judge(fine, result(fall, [-0.03, -0.01]), []).code).toBe('wins')
    expect(judge(fine, result(fall, [0.01, 0.03]), []).code).toBe('loses')
  })
})
