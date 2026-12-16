import { useMemo, useState } from 'react'
import { SplitClient } from '../client/client.ts'
import { SplitProvider, useArm, useSplitClient } from '../client/react.tsx'
import type { Arm } from '../core/experiment.ts'

const KEY = 'free-shipping-50'
const THRESHOLD = { control: 75, treatment: 50 }
const ITEMS = [{ name: 'Canvas tote', price: 28 }, { name: 'Enamel mug', price: 16 }, { name: 'Wool socks', price: 14 }]

function visitorId(fresh = false): string {
  const kept = localStorage.getItem('visitor')
  if (kept && !fresh) return kept
  const id = crypto.randomUUID()
  localStorage.setItem('visitor', id)
  return id
}

/** ?force=treatment shows an arm without logging anything. */
function overrides(): Record<string, Arm> {
  const forced = new URLSearchParams(location.search).get('force')
  return forced === 'control' || forced === 'treatment' ? { [KEY]: forced } : {}
}

export function Shop() {
  const [visitor, setVisitor] = useState(() => visitorId())
  const client = useMemo(() => new SplitClient({ userId: visitor, overrides: overrides() }), [visitor])
  return (
    <>
      <h1>Demo shop</h1>
      <p className="lede">This page uses the same client code a real site would. What you do here lands in “Free shipping from $50”.</p>
      <SplitProvider client={client} loading={<p>Loading the shop…</p>}>
        <Cart key={visitor} />
      </SplitProvider>
      <p><button className="quiet" onClick={() => setVisitor(visitorId(true))}>Become a new visitor</button></p>
    </>
  )
}

function Cart() {
  const client = useSplitClient()
  const arm = useArm(KEY)
  const { reason } = client.decide(KEY)
  const [cart, setCart] = useState<number[]>([])
  const [ordered, setOrdered] = useState(false)
  const total = cart.reduce((sum, i) => sum + ITEMS[i]!.price, 0)
  const missing = THRESHOLD[arm] - total
  return (
    <section className="shop" aria-label="Shop">
      <p className="banner">Free shipping from ${THRESHOLD[arm]}</p>
      <ul>
        {ITEMS.map((item, i) => (
          <li key={item.name}><span>{item.name}</span><span>${item.price}</span>
            <button className="quiet" disabled={ordered} aria-label={`Add ${item.name}`} onClick={() => setCart([...cart, i])}>Add</button></li>
        ))}
      </ul>
      <p role="status">
        {ordered ? 'Order placed. Thank you!' : `Cart: $${total}. ${missing > 0 ? `$${missing} more for free shipping.` : 'Shipping is free.'}`}
      </p>
      <button
        disabled={total === 0 || ordered}
        onClick={() => {
          setOrdered(true)
          client.track('order')
          // Made-up margin: 40% of the cart, less $8 when we pay for shipping.
          client.track('margin', Math.round((total * 0.4 - (missing > 0 ? 0 : 8)) * 100) / 100)
          void client.flush()
        }}
      >Place order</button>
      <p className="muted">
        You are in the <strong>{arm}</strong> group{reason === 'override' ? ', forced by the address bar and not counted' : reason === 'assigned' ? '' : `, not counted (${reason})`}.
      </p>
    </section>
  )
}
