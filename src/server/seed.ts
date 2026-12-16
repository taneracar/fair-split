import { DAY } from '../core/analysis.ts'
import { decide, toDefinition, type Arm, type Draft } from '../core/experiment.ts'
import { seeded } from '../core/random.ts'
import { Store, type Incoming } from './store.ts'

interface Scenario {
  draft: Draft
  days: number
  usersPerDay: number
  seed: number
  /** What a user in this arm does after exposure. All numbers are made up. */
  behaviour: (arm: Arm, random: () => number) => { name: string; value: number }[]
  /** Share of treatment exposures that never reach us. */
  lostTreatment?: number
}

const when = (random: () => number, chance: number, name: string, value = 1) => (random() < chance ? [{ name, value }] : [])
const money = (random: () => number, centre: number) => Math.round((centre + (random() + random() - 1) * 14) * 100) / 100

export const SCENARIOS: Scenario[] = [
  {
    draft: {
      key: 'free-shipping-50', name: 'Free shipping from $50', hypothesis: 'Lowering the free shipping threshold from $75 to $50 brings more orders without eating the margin.',
      arms: { control: 'Free from $75', treatment: 'Free from $50' }, treatmentShare: 50, traffic: 100, audience: [],
      primary: { event: 'order', label: 'Visitors who order', kind: 'rate', good: 'up', mde: 0.01 },
      guardrails: [{ event: 'margin', label: 'Margin per visitor ($)', kind: 'value', good: 'up', mde: 0.3, tolerance: 0.1 }],
    },
    days: 14, usersPerDay: 1400, seed: 11,
    behaviour: (arm, random) => {
      const treated = arm === 'treatment'
      return random() < (treated ? 0.101 : 0.08)
        ? [{ name: 'order', value: 1 }, { name: 'margin', value: money(random, treated ? 14 : 24) }]
        : []
    },
  },
  {
    draft: {
      key: 'product-video', name: 'Video on the product page', hypothesis: 'A ten second clip of the product in use gets more people to add it to the cart.',
      arms: { control: 'Photos only', treatment: 'Photos and video' }, treatmentShare: 50, traffic: 100, audience: [],
      primary: { event: 'add-to-cart', label: 'Visitors who add to cart', kind: 'rate', good: 'up', mde: 0.015 },
      guardrails: [{ event: 'page-left-early', label: 'Visitors who leave within 5 seconds', kind: 'rate', good: 'down', mde: 0.02, tolerance: 0.02 }],
    },
    days: 14, usersPerDay: 1300, seed: 22,
    behaviour: (arm, random) => [
      ...when(random, arm === 'treatment' ? 0.152 : 0.12, 'add-to-cart'),
      ...when(random, 0.07, 'page-left-early'),
    ],
  },
  {
    draft: {
      key: 'buy-button-wording', name: 'Wording of the buy button', hypothesis: '“Get yours” sounds friendlier than “Buy now” and gets more checkouts started.',
      arms: { control: 'Buy now', treatment: 'Get yours' }, treatmentShare: 50, traffic: 100, audience: [],
      primary: { event: 'checkout-started', label: 'Visitors who start checkout', kind: 'rate', good: 'up', mde: 0.015 },
      guardrails: [],
    },
    // Both arms behave the same. The seed was picked because the classic interval excludes zero on a few days.
    days: 21, usersPerDay: 900, seed: 74,
    behaviour: (_, random) => when(random, 0.09, 'checkout-started'),
  },
  {
    draft: {
      key: 'sticky-cart-bar', name: 'Cart bar that stays on screen', hypothesis: 'Keeping the cart total in view on phones gets more people to checkout.',
      arms: { control: 'Cart icon', treatment: 'Cart bar' }, treatmentShare: 50, traffic: 100, audience: [{ attribute: 'device', op: 'in', values: ['phone'] }],
      primary: { event: 'cart-opened', label: 'Visitors who open the cart', kind: 'rate', good: 'up', mde: 0.015 },
      guardrails: [],
    },
    // The bar crashes on slow phones before the exposure is logged, so the unhappiest users vanish from one side.
    days: 10, usersPerDay: 1500, seed: 44, lostTreatment: 0.09,
    behaviour: (arm, random) => when(random, arm === 'treatment' ? 0.165 : 0.14, 'cart-opened'),
  },
]

/** Runs each scenario through the same code real traffic uses: create, start, decide, ingest. */
export function seedDemo(path: string, scenarios = SCENARIOS): Store {
  const realNow = Date.now()
  let clock: number | null = null
  const store = new Store(path, () => clock ?? Date.now())
  if (store.list().length > 0) return store
  for (const { draft, days, usersPerDay, seed, behaviour, lostTreatment = 0 } of scenarios) {
    const startedAt = realNow - days * DAY
    clock = startedAt
    store.create(draft)
    const definition = toDefinition(store.start(draft.key, 1))
    clock = realNow
    const random = seeded(seed)
    const batch: Incoming[] = []
    for (let i = 0; i < days * usersPerDay; i++) {
      const userId = `${draft.key}-visitor-${i}`
      const { arm, enrolled } = decide(definition, userId, { device: 'phone' })
      const at = Math.floor(startedAt + (i / usersPerDay) * DAY)
      const lost = arm === 'treatment' && random() < lostTreatment
      const actions = behaviour(arm, random)
      if (!enrolled || lost) continue
      batch.push({ type: 'exposure', id: `${userId}-x`, userId, experiment: draft.key, arm, at })
      for (const { name, value } of actions)
        batch.push({ type: 'event', id: `${userId}-${name}`, userId, name, value, at: Math.min(realNow, at + Math.floor(random() * 3_600_000)) })
    }
    const refused = store.ingest(batch).filter((r) => r.status !== 'stored')
    if (refused.length) throw new Error(`Seed data was refused: ${JSON.stringify(refused[0])}`)
  }
  clock = null
  return store
}
