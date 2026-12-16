import { useState, type FormEvent } from 'react'
import { SPLIT_ALPHA, type MetricResult, type Results } from '../core/analysis.ts'
import type { Arm, Experiment, Guardrail, Metric } from '../core/experiment.ts'
import { mean } from '../core/stats.ts'
import type { AuditEntry } from '../server/store.ts'
import { IntervalChart } from './IntervalChart.tsx'
import { call, change, count, level, pValue, percent, useLoad, VerdictMark } from './shared.tsx'

type Page = { experiment: Experiment; results: Results; audit: AuditEntry[] }

export function Detail({ id }: { id: string }) {
  const { data, error, reload } = useLoad<Page>(`/experiments/${id}`)
  if (error) return <p role="alert">{error}</p>
  if (!data) return <p>Loading…</p>
  const { experiment, results, audit } = data
  const broken = results.verdict.code === 'bad-split'
  return (
    <>
      <h1>{experiment.name}</h1>
      <p className="lede">{experiment.hypothesis}</p>
      <section className="verdict" aria-label="Verdict">
        <h2><VerdictMark verdict={results.verdict} /></h2>
        <p>{results.verdict.detail}</p>
      </section>
      <Split experiment={experiment} split={results.split} />
      {broken ? (
        <details className="withheld">
          <summary>Show the results anyway</summary>
          <p>These numbers compare two groups that are not alike. They are here for debugging, not for deciding.</p>
          <MetricPanel result={results.primary} heading="Main metric" />
        </details>
      ) : (
        <>
          <MetricPanel result={results.primary} heading="Main metric" />
          {results.guardrails.map((g) => <MetricPanel key={g.metric.event} result={g} heading="Guardrail" />)}
        </>
      )}
      <Controls experiment={experiment} wins={results.verdict.code === 'wins'} onChange={reload} />
      <section>
        <h2>History</h2>
        <ol className="history">
          {audit.map((a, i) => (
            <li key={i}><time dateTime={new Date(a.at).toISOString()}>{new Date(a.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</time> <strong>{a.action}</strong> {a.detail}</li>
          ))}
        </ol>
      </section>
    </>
  )
}

function Split({ experiment, split }: { experiment: Experiment; split: Results['split'] }) {
  const total = split.control + split.treatment
  if (total === 0) return null
  const got = (split.treatment / total) * 100
  const bad = split.p < SPLIT_ALPHA
  return (
    <section>
      <h2>Are the groups the right size?</h2>
      <p>
        {count(split.control)} people got “{experiment.arms.control}” and {count(split.treatment)} got “{experiment.arms.treatment}”.
        {' '}That is {got.toFixed(1)}% on the treatment, and the plan was {experiment.treatmentShare}%.
        {' '}{bad
          ? <strong>Chance alone would produce a gap this large with probability {pValue(split.p)}, so something is losing people.</strong>
          : `A gap like this is normal (p = ${pValue(split.p)}).`}
      </p>
    </section>
  )
}

function MetricPanel({ result, heading }: { result: MetricResult<Metric | Guardrail>; heading: string }) {
  const { metric, latest, looks } = result
  const c = latest.comparison
  const before = mean(latest.arms.control)
  const after = mean(latest.arms.treatment)
  return (
    <section>
      <h2>{metric.label}</h2>
      <p className="muted">
        {heading}. {metric.good === 'up' ? 'Higher is better.' : 'Lower is better.'}
        {'tolerance' in metric && ` May get worse by at most ${change(metric, metric.tolerance).slice(1)}.`}
      </p>
      <dl className="figures">
        <div><dt>Control</dt><dd>{level(metric, before)}</dd></div>
        <div><dt>Treatment</dt><dd>{level(metric, after)}</dd></div>
        <div><dt>Difference</dt><dd>{c ? change(metric, c.diff) : '–'}</dd></div>
        <div><dt>Plausible range</dt><dd className="range">{c ? `${change(metric, c.sequential.low, false)} to ${change(metric, c.sequential.high)}` : 'Not enough data'}</dd></div>
      </dl>
      <IntervalChart metric={metric} looks={looks} />
    </section>
  )
}

function Controls({ experiment: e, wins, onChange }: { experiment: Experiment; wins: boolean; onChange: () => void }) {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [traffic, setTraffic] = useState(e.traffic)
  const [ship, setShip] = useState<Arm>(wins ? 'treatment' : 'control')
  const [reason, setReason] = useState('')

  async function send(action: string, body: object) {
    setBusy(true)
    setError(null)
    try {
      await call(`/experiments/${e.key}/${action}`, { revision: e.revision, ...body })
      onChange()
    } catch (problem) {
      setError((problem as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const submit = (action: string, body: object) => (event: FormEvent) => { event.preventDefault(); void send(action, body) }

  if (e.status === 'stopped') return null
  return (
    <section>
      <h2>Change</h2>
      {error && <p role="alert">{error}</p>}
      {e.status === 'draft' && <button disabled={busy} onClick={() => void send('start', {})}>Start the experiment</button>}
      {e.status === 'running' && (
        <>
          <form onSubmit={submit('traffic', { traffic })}>
            <label>Share of visitors in the experiment: <output>{percent(traffic / 100, 0)}</output>
              <input type="range" min={0} max={100} step={5} value={traffic} onChange={(x) => setTraffic(x.target.valueAsNumber)} />
            </label>
            <button disabled={busy || traffic === e.traffic}>Save share</button>
          </form>
          <form onSubmit={submit('stop', { ship, reason })}>
            <fieldset>
              <legend>Stop, and give everyone</legend>
              {(['control', 'treatment'] as const).map((arm) => (
                <label key={arm} className="choice"><input type="radio" name="ship" checked={ship === arm} onChange={() => setShip(arm)} />{e.arms[arm]}</label>
              ))}
            </fieldset>
            {ship === 'treatment' && !wins && (
              <label>The data does not support this. Why ship it anyway?
                <input value={reason} onChange={(x) => setReason(x.target.value)} maxLength={400} />
              </label>
            )}
            <button disabled={busy}>Stop the experiment</button>
          </form>
        </>
      )}
    </section>
  )
}
