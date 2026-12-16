import { enough } from './analysis.ts'
import { compare, emptyArm } from './stats.ts'
import { seeded } from './random.ts'

export interface PeekingSetup {
  experiments: number
  looks: number
  usersPerLook: number
  baseline: number
  /** True absolute effect. Zero means both arms are identical, so every "winner" is a false alarm. */
  effect: number
  mde: number
  seed: number
}

export interface PeekingCounts {
  done: number
  /** How many experiments had been called by look k, stopping at the first significant one. */
  classic: number[]
  sequential: number[]
  /** Significant at the last look only: the classic test used the way it was designed. */
  classicOnce: number
}

export const emptyCounts = (looks: number): PeekingCounts =>
  ({ done: 0, classic: Array(looks).fill(0), sequential: Array(looks).fill(0), classicOnce: 0 })

/** Runs `count` more experiments and returns new totals, so a page can do it in slices. */
export function simulate(setup: PeekingSetup, from: PeekingCounts, count: number): PeekingCounts {
  const out: PeekingCounts = { ...from, classic: [...from.classic], sequential: [...from.sequential] }
  for (let n = 0; n < count; n++) {
    const random = seeded(Math.imul(setup.seed + out.done, 0x9e3779b1))
    const arms = { control: emptyArm(), treatment: emptyArm() }
    const rates = { control: setup.baseline, treatment: setup.baseline + setup.effect }
    let classicAt = -1
    let sequentialAt = -1
    let lastP = 1
    for (let look = 0; look < setup.looks; look++) {
      for (const arm of ['control', 'treatment'] as const) {
        let hits = 0
        for (let i = 0; i < setup.usersPerLook; i++) if (random() < rates[arm]) hits++
        const a = arms[arm]
        a.users += setup.usersPerLook
        a.sum += hits
        a.sumSquares += hits
        a.active += hits
      }
      const c = enough(arms) ? compare(arms.control, arms.treatment, setup.mde) : null
      lastP = c?.classic.p ?? 1
      if (classicAt < 0 && c && c.classic.p < 0.05) classicAt = look
      if (sequentialAt < 0 && c && c.sequential.p < 0.05) sequentialAt = look
    }
    for (let k = 0; k < setup.looks; k++) {
      if (classicAt >= 0 && classicAt <= k) out.classic[k]!++
      if (sequentialAt >= 0 && sequentialAt <= k) out.sequential[k]!++
    }
    if (lastP < 0.05) out.classicOnce++
    out.done++
  }
  return out
}
