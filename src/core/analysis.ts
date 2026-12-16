import type { Arm, Experiment, Guardrail, Metric } from './experiment.ts'
import { compare, emptyArm, splitP, type ArmStats, type Comparison } from './stats.ts'

export const DAY = 86_400_000
export const SPLIT_ALPHA = 0.001
export const MIN_USERS = 200
export const MIN_ACTIVE = 20

export interface ExposedUser { userId: string; arm: Arm; at: number }
export interface MetricEvent { userId: string; name: string; value: number; at: number }

export type Arms = Record<Arm, ArmStats>
export interface Look { day: number; arms: Arms; comparison: Comparison | null }

/**
 * Replays the data and records the state at the end of each day since the start.
 * Only events after a user's first exposure count. What they did before cannot be the variant's doing.
 */
export function dailyLooks(users: ExposedUser[], events: MetricEvent[], metric: Metric, startedAt: number, until: number): Look[] {
  const byUser = new Map(users.map((u) => [u.userId, u]))
  const exposures = users.toSorted((a, b) => a.at - b.at)
  const relevant = events
    .filter((e) => e.name === metric.event && e.at <= until && e.at >= (byUser.get(e.userId)?.at ?? Infinity))
    .toSorted((a, b) => a.at - b.at)
  const arms: Arms = { control: emptyArm(), treatment: emptyArm() }
  const totals = new Map<string, number>()
  const looks: Look[] = []
  const days = Math.max(1, Math.ceil((until - startedAt) / DAY))
  let u = 0
  let e = 0
  for (let day = 1; day <= days; day++) {
    const end = Math.min(until, startedAt + day * DAY)
    for (; u < exposures.length && exposures[u]!.at <= end; u++) arms[exposures[u]!.arm].users++
    for (; e < relevant.length && relevant[e]!.at <= end; e++) {
      const { userId, value } = relevant[e]!
      const arm = arms[byUser.get(userId)!.arm]
      const before = totals.get(userId)
      const after = metric.kind === 'rate' ? 1 : (before ?? 0) + value
      if (before === undefined) arm.active++
      arm.sum += after - (before ?? 0)
      arm.sumSquares += after * after - (before ?? 0) ** 2
      totals.set(userId, after)
    }
    const snapshot: Arms = { control: { ...arms.control }, treatment: { ...arms.treatment } }
    looks.push({ day, arms: snapshot, comparison: enough(snapshot) ? compare(snapshot.control, snapshot.treatment, metric.mde) : null })
  }
  return looks
}

/** Both intervals lean on the normal approximation, which is poor on a handful of conversions. */
export const enough = ({ control, treatment }: Arms): boolean =>
  [control, treatment].every((a) => a.users >= MIN_USERS && a.active >= MIN_ACTIVE)

export interface MetricResult<M extends Metric = Metric> { metric: M; looks: Look[]; latest: Look }

export type VerdictCode = 'no-data' | 'bad-split' | 'collecting' | 'guardrail-harm' | 'loses' | 'guardrail-open' | 'wins' | 'no-difference' | 'undecided'
export interface Verdict { code: VerdictCode; title: string; detail: string }

/** The interval seen from "better is positive", so one set of rules covers metrics that should fall. */
function towardsGood(metric: Metric, c: Comparison) {
  const { low, high } = c.sequential
  return metric.good === 'up' ? { low, high } : { low: -high, high: -low }
}

export function judge(split: { control: number; treatment: number; p: number }, primary: MetricResult, guardrails: MetricResult<Guardrail>[]): Verdict {
  if (split.control + split.treatment === 0)
    return { code: 'no-data', title: 'No data yet', detail: 'Nobody has been exposed.' }
  // First, because a broken split makes every number below it meaningless, the good ones included.
  if (split.p < SPLIT_ALPHA)
    return { code: 'bad-split', title: 'Do not read the results', detail: 'The groups are not the size they should be, so some users are missing from one of them. Find out why, fix it, and start again under a new key.' }
  const harmed = guardrails.filter((g) => g.latest.comparison && towardsGood(g.metric, g.latest.comparison).high < 0)
  if (harmed.length)
    return { code: 'guardrail-harm', title: 'Do not ship', detail: `${harmed.map((g) => g.metric.label).join(' and ')} got worse, whatever the main metric says.` }
  if (!primary.latest.comparison)
    return { code: 'collecting', title: 'Too early to say', detail: `Each group needs ${MIN_USERS} users and ${MIN_ACTIVE} who did the thing being measured.` }
  const main = towardsGood(primary.metric, primary.latest.comparison)
  if (main.high < 0)
    return { code: 'loses', title: 'Do not ship', detail: `The treatment made ${primary.metric.label.toLowerCase()} worse.` }
  if (main.low > 0) {
    const open = guardrails.filter((g) => !g.latest.comparison || towardsGood(g.metric, g.latest.comparison).low < -g.metric.tolerance)
    if (open.length)
      return { code: 'guardrail-open', title: 'Ahead, keep running', detail: `The main metric improved, but ${open.map((g) => g.metric.label.toLowerCase()).join(' and ')} could still be worse than you said you would accept.` }
    return { code: 'wins', title: 'Ship it', detail: 'The main metric improved and every guardrail is inside its tolerance.' }
  }
  if (main.low > -primary.metric.mde && main.high < primary.metric.mde)
    return { code: 'no-difference', title: 'No difference worth having', detail: 'Any effect is smaller than the minimum you said would matter. Stop, and keep whichever version is simpler.' }
  return { code: 'undecided', title: 'Keep running', detail: 'The interval still contains both zero and an effect big enough to matter.' }
}

export interface Results {
  split: { control: number; treatment: number; p: number }
  primary: MetricResult
  guardrails: MetricResult<Guardrail>[]
  verdict: Verdict
}

export function analyse(experiment: Experiment, users: ExposedUser[], events: MetricEvent[], now: number): Results {
  const startedAt = experiment.startedAt ?? now
  const until = experiment.stoppedAt ?? now
  const run = <M extends Metric>(metric: M): MetricResult<M> => {
    const looks = dailyLooks(users, events, metric, startedAt, until)
    return { metric, looks, latest: looks.at(-1)! }
  }
  const primary = run(experiment.primary)
  const guardrails = experiment.guardrails.map(run)
  const control = primary.latest.arms.control.users
  const treatment = primary.latest.arms.treatment.users
  const split = { control, treatment, p: splitP(control, treatment, experiment.treatmentShare) }
  return { split, primary, guardrails, verdict: judge(split, primary, guardrails) }
}
