import { emptyCounts, simulate, type PeekingSetup } from '../core/peeking.ts'

const base: PeekingSetup = { experiments: 2000, looks: 20, usersPerLook: 500, baseline: 0.1, effect: 0, mde: 0.02, seed: 1 }
const pct = (n: number, of: number) => `${((100 * n) / of).toFixed(1)}%`
for (const [title, effect] of [['No real effect (every call is a false alarm)', 0], ['Real effect of +1.5 points on 10%', 0.015]] as const) {
  const r = simulate({ ...base, effect }, emptyCounts(base.looks), base.experiments)
  console.log(`\n${title}: ${r.done} simulated experiments, ${base.looks} looks, ${base.usersPerLook} users per arm per look`)
  console.log(`  classic test, stop at first p < 0.05   ${pct(r.classic.at(-1)!, r.done)}`)
  console.log(`  classic test, one look at the end      ${pct(r.classicOnce, r.done)}`)
  console.log(`  sequential test, stop at first p < 0.05 ${pct(r.sequential.at(-1)!, r.done)}`)
}
