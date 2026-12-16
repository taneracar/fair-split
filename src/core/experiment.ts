import { z } from 'zod'
import { bucket } from './hash.ts'

export const ARMS = ['control', 'treatment'] as const
export type Arm = (typeof ARMS)[number]

const slug = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'use lower-case-words-with-dashes').max(60)

export const MetricSchema = z.object({
  event: z.string().min(1).max(60),
  label: z.string().min(1).max(80),
  /** rate: did the user do it at all. value: the sum of the event's value per user, zero included. */
  kind: z.enum(['rate', 'value']),
  good: z.enum(['up', 'down']),
  /** Smallest absolute change worth acting on. Also how wide the sequential test expects effects to be. */
  mde: z.number().positive(),
})
export type Metric = z.infer<typeof MetricSchema>

export const GuardrailSchema = MetricSchema.extend({
  /** How much worse this may get before the change is not worth shipping. Absolute, positive. */
  tolerance: z.number().positive(),
})
export type Guardrail = z.infer<typeof GuardrailSchema>

const RuleSchema = z.object({
  attribute: z.string().min(1),
  op: z.enum(['in', 'not-in']),
  values: z.array(z.string()).min(1),
})

export const DraftSchema = z.object({
  key: slug,
  name: z.string().min(1).max(100),
  hypothesis: z.string().min(1).max(400),
  arms: z.object({ control: z.string().min(1), treatment: z.string().min(1) }),
  /** Share of enrolled users who get the treatment, in percent. */
  treatmentShare: z.number().min(1).max(99).default(50),
  /** Share of matching users enrolled at all, in percent. */
  traffic: z.number().min(0).max(100).default(100),
  audience: z.array(RuleSchema).default([]),
  primary: MetricSchema,
  guardrails: z.array(GuardrailSchema).max(3).default([]),
}).strict()
export type Draft = z.infer<typeof DraftSchema>

export interface Experiment extends Draft {
  status: 'draft' | 'running' | 'stopped'
  /** What everybody gets when the experiment is not running. */
  fallback: Arm
  startedAt: number | null
  stoppedAt: number | null
  revision: number
}

/** The part a browser needs to decide. Hypotheses and metrics stay on the server. */
export type Definition = Pick<Experiment, 'key' | 'status' | 'fallback' | 'treatmentShare' | 'traffic' | 'audience'>

export const toDefinition = ({ key, status, fallback, treatmentShare, traffic, audience }: Experiment): Definition =>
  ({ key, status, fallback, treatmentShare, traffic, audience })

export type Attributes = Record<string, string | undefined>

export interface Decision {
  arm: Arm
  /** Only enrolled users may be logged as exposed. */
  enrolled: boolean
  reason: 'not-running' | 'audience' | 'traffic' | 'assigned' | 'unknown-key' | 'unavailable' | 'override'
}

/** The arm a user belongs to. It does not depend on traffic, so ramping up never moves anybody. */
export const armOf = (d: Pick<Definition, 'key' | 'treatmentShare'>, userId: string): Arm =>
  bucket(`${d.key}/arm`, userId) < d.treatmentShare ? 'treatment' : 'control'

/** Hashed separately from the arm. With one shared hash, the first 10% of traffic would all land in one arm. */
export const inTraffic = (d: Pick<Definition, 'key' | 'traffic'>, userId: string): boolean =>
  bucket(`${d.key}/traffic`, userId) < d.traffic

export function decide(d: Definition, userId: string, attributes: Attributes = {}): Decision {
  if (d.status !== 'running') return { arm: d.fallback, enrolled: false, reason: 'not-running' }
  const matches = d.audience.every(({ attribute, op, values }) => {
    const value = attributes[attribute]
    // An unknown attribute never matches, even for not-in: "not in Canada" is a claim we cannot make.
    if (value === undefined) return false
    return values.includes(value) === (op === 'in')
  })
  if (!matches) return { arm: 'control', enrolled: false, reason: 'audience' }
  if (!inTraffic(d, userId)) return { arm: 'control', enrolled: false, reason: 'traffic' }
  return { arm: armOf(d, userId), enrolled: true, reason: 'assigned' }
}
