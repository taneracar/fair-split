import { useEffect, useRef, useState } from 'react'
import { emptyCounts, simulate, type PeekingCounts, type PeekingSetup } from '../core/peeking.ts'
import { count, percent } from './shared.tsx'

const SETUP: PeekingSetup = { experiments: 2000, looks: 20, usersPerLook: 500, baseline: 0.1, effect: 0, mde: 0.02, seed: 1 }
const W = 640
const H = 240
const PAD = { left: 44, right: 16, top: 12, bottom: 28 }

export function Peeking() {
  const [effect, setEffect] = useState(0)
  const [counts, setCounts] = useState<PeekingCounts | null>(null)
  const frame = useRef(0)
  useEffect(() => () => cancelAnimationFrame(frame.current), [])

  function run() {
    cancelAnimationFrame(frame.current)
    const setup = { ...SETUP, effect }
    let totals = emptyCounts(setup.looks)
    const step = () => {
      totals = simulate(setup, totals, 50)
      setCounts(totals)
      if (totals.done < setup.experiments) frame.current = requestAnimationFrame(step)
    }
    step()
  }

  const finished = counts?.done === SETUP.experiments
  return (
    <>
      <h1>What checking every day does to a test</h1>
      <p className="lede">
        This runs {count(SETUP.experiments)} pretend experiments in your browser. Each has {SETUP.looks} daily checks,
        {' '}{SETUP.usersPerLook} new people per group per day, and stops the first time a test says “significant”.
      </p>
      <fieldset>
        <legend>The treatment really is</legend>
        <label className="choice"><input type="radio" name="effect" checked={effect === 0} onChange={() => { setEffect(0); setCounts(null); cancelAnimationFrame(frame.current) }} />The same as the control (10% convert in both)</label>
        <label className="choice"><input type="radio" name="effect" checked={effect > 0} onChange={() => { setEffect(0.015); setCounts(null); cancelAnimationFrame(frame.current) }} />Better (11.5% instead of 10%)</label>
      </fieldset>
      <button onClick={run}>Run the simulation</button>
      {counts && (
        <section aria-label="Simulation result">
          <dl className="figures">
            <div><dt><i className="key s2" />Classic test, checked daily</dt><dd>{percent(counts.classic.at(-1)! / counts.done)}</dd></div>
            <div><dt>Classic test, one check at the end</dt><dd>{percent(counts.classicOnce / counts.done)}</dd></div>
            <div><dt><i className="key s1" />Sequential test, checked daily</dt><dd>{percent(counts.sequential.at(-1)! / counts.done)}</dd></div>
          </dl>
          <p role="status">
            {!finished ? `${count(counts.done)} of ${count(SETUP.experiments)} done…`
              : effect === 0 ? 'Share of experiments that announced a winner although there was none. The target is 5% or less.'
                : 'Share of experiments that found the real improvement. The sequential test finds fewer in the same time: that is the price of being allowed to check.'}
          </p>
          <Lines counts={counts} target={effect === 0} />
        </section>
      )}
    </>
  )
}

function Lines({ counts, target }: { counts: PeekingCounts; target: boolean }) {
  const [active, setActive] = useState<number | null>(null)
  const top = target ? 0.3 : 1
  const n = counts.classic.length
  const x = (i: number) => PAD.left + (i / (n - 1)) * (W - PAD.left - PAD.right)
  const y = (v: number) => PAD.top + (1 - Math.min(v, top) / top) * (H - PAD.top - PAD.bottom)
  const line = (data: number[]) => `M${data.map((v, i) => `${x(i)},${y(v / counts.done)}`).join('L')}`
  return (
    <figure className="chart">
      <figcaption>
        Share of experiments called “significant” by each check
        <span className="legend"><span><i className="key s2" />Classic</span><span><i className="key s1" />Sequential</span>{target && <span><i className="key target" />5% target</span>}</span>
      </figcaption>
      <div className="plot">
        <svg
          viewBox={`0 0 ${W} ${H}`} tabIndex={0} role="img" aria-label="Share called significant by check number. The same numbers are in the table below."
          onPointerMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect()
            const px = ((e.clientX - box.left) / box.width) * W
            setActive(Math.max(0, Math.min(n - 1, Math.round(((px - PAD.left) / (W - PAD.left - PAD.right)) * (n - 1)))))
          }}
          onPointerLeave={() => setActive(null)} onBlur={() => setActive(null)}
          onKeyDown={(e) => {
            const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key]
            if (step) { e.preventDefault(); setActive((i) => (i === null ? n - 1 : Math.max(0, Math.min(n - 1, i + step)))) }
          }}
        >
          {(target ? [0, 0.1, 0.2, 0.3] : [0, 0.25, 0.5, 0.75, 1]).map((t) => (
            <g key={t}><line className={t === 0 ? 'zero' : 'grid'} x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} /><text x={PAD.left - 8} y={y(t) + 4} textAnchor="end">{percent(t, 0)}</text></g>
          ))}
          {target && <line className="target" x1={PAD.left} x2={W - PAD.right} y1={y(0.05)} y2={y(0.05)} />}
          <path className="s2" d={line(counts.classic)} />
          <path className="s1" d={line(counts.sequential)} />
          {active !== null && <line className="crosshair" x1={x(active)} x2={x(active)} y1={PAD.top} y2={H - PAD.bottom} />}
          {[0, 4, 9, 14, 19].map((i) => <text key={i} x={x(i)} y={H - 8} textAnchor={i === n - 1 ? 'end' : 'middle'}>{i === 0 ? 'Check 1' : i + 1}</text>)}
        </svg>
        {active !== null && (
          <div className="tip" style={x(active) > W / 2 ? { left: 52 } : { right: 12 }}>
            <span className="muted">Check {active + 1}</span>
            <span><i className="key s2" /><strong>{percent(counts.classic[active]! / counts.done)}</strong> classic</span>
            <span><i className="key s1" /><strong>{percent(counts.sequential[active]! / counts.done)}</strong> sequential</span>
          </div>
        )}
      </div>
      <details>
        <summary>Show the numbers</summary>
        <div className="scroll" tabIndex={0} role="region" aria-label="Share called significant by check">
          <table>
            <thead><tr><th>Check</th><th>Classic</th><th>Sequential</th></tr></thead>
            <tbody>{counts.classic.map((v, i) => <tr key={i}><td>{i + 1}</td><td>{percent(v / counts.done)}</td><td>{percent(counts.sequential[i]! / counts.done)}</td></tr>)}</tbody>
          </table>
        </div>
      </details>
    </figure>
  )
}
