import { createContext, use, useEffect, useState, type ReactNode } from 'react'
import type { Arm } from '../core/experiment.ts'
import type { SplitClient } from './client.ts'

const Context = createContext<SplitClient | null>(null)

export function useSplitClient(): SplitClient {
  const client = use(Context)
  if (!client) throw new Error('Wrap the app in <SplitProvider>.')
  return client
}

/** Shows `loading` until the definitions are in or have timed out, so nobody sees one arm flash into the other. */
export function SplitProvider({ client, loading, children, flushEveryMs = 3000 }: { client: SplitClient; loading: ReactNode; children: ReactNode; flushEveryMs?: number }) {
  const [ready, setReady] = useState<SplitClient | null>(null)
  useEffect(() => {
    let current = true
    void client.load().then(() => { if (current) setReady(client) })
    const send = () => { void client.flush() }
    const onHide = () => { if (document.visibilityState === 'hidden') send() }
    const timer = setInterval(send, flushEveryMs)
    document.addEventListener('visibilitychange', onHide)
    return () => {
      current = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onHide)
      send()
    }
  }, [client, flushEveryMs])
  return <Context value={client}>{ready === client ? children : loading}</Context>
}

/** Returns the arm and logs the exposure once the component is on the page. */
export function useArm(key: string): Arm {
  const client = useSplitClient()
  useEffect(() => client.expose(key), [client, key])
  return client.decide(key).arm
}
