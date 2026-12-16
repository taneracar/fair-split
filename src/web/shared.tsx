import { useCallback, useEffect, useState } from 'react'
import type { Verdict, VerdictCode } from '../core/analysis.ts'
import type { Metric } from '../core/experiment.ts'

export async function call<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api${path}`, body === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  const data = await response.json().catch(() => ({ error: `The server answered ${response.status}.` }))
  if (!response.ok) throw new Error(data.error)
  return data as T
}

export function useLoad<T>(path: string) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [round, setRound] = useState(0)
  const reload = useCallback(() => setRound((r) => r + 1), [])
  useEffect(() => {
    let current = true
    call<T>(path).then(
      (d) => { if (current) { setData(d); setError(null) } },
      (e: Error) => { if (current) setError(e.message) },
    )
    return () => { current = false }
  }, [path, round])
  return { data, error, reload }
}

const TONE: Record<VerdictCode, [tone: string, icon: string]> = {
  wins: ['good', '✓'],
  'guardrail-harm': ['bad', '✕'],
  loses: ['bad', '✕'],
  'bad-split': ['warn', '!'],
  'no-difference': ['flat', '='],
  'guardrail-open': ['flat', '…'],
  undecided: ['flat', '…'],
  collecting: ['flat', '…'],
  'no-data': ['flat', '–'],
}

export function VerdictMark({ verdict }: { verdict: Verdict }) {
  const [tone, icon] = TONE[verdict.code]
  return <span className={`mark ${tone}`}><span className="icon" aria-hidden="true">{icon}</span>{verdict.title}</span>
}

export const count = (n: number) => n.toLocaleString('en-US')
export const percent = (n: number, digits = 1) => `${(n * 100).toFixed(digits)}%`

export const level = (metric: Metric, n: number) => (metric.kind === 'rate' ? percent(n) : n.toFixed(2))
/** Differences between percentages are points, not percent. */
export function change(metric: Metric, n: number, unit = true): string {
  const sign = n > 0 ? '+' : n < 0 ? '−' : ''
  return metric.kind === 'rate' ? `${sign}${Math.abs(n * 100).toFixed(1)}${unit ? ' pts' : ''}` : `${sign}${Math.abs(n).toFixed(2)}`
}
export const pValue = (p: number) => (p < 0.001 ? 'under 0.001' : p.toFixed(3))
