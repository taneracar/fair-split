import { useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { Look } from '../core/analysis.ts'
import type { Metric } from '../core/experiment.ts'
import type { Comparison } from '../core/stats.ts'
import { change } from './shared.tsx'

const W = 640
const H = 260
const PAD = { left: 52, right: 12, top: 12, bottom: 28 }

type Point = { day: number; c: Comparison }

const excludesZero = ({ low, high }: { low: number; high: number }) => low > 0 || high < 0

/** Round steps of 1, 2 or 5 covering the range, always including zero. */
function ticks(low: number, high: number): number[] {
  const rough = (high - low) / 5
  const power = 10 ** Math.floor(Math.log10(rough))
  const step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= rough)!
  const out: number[] = []
  for (let k = Math.ceil(low / step); k * step <= high; k++) out.push(k * step)
  return out
}

/** The difference after each day, with both intervals around it. */
export function IntervalChart({ metric, looks }: { metric: Metric; looks: Look[] }) {
  const [active, setActive] = useState<number | null>(null)
  const points: Point[] = looks.flatMap((l) => (l.comparison ? [{ day: l.day, c: l.comparison }] : []))
  if (points.length < 2) return <p className="muted">The chart appears once there are two days with enough data.</p>

  // The first days are so uncertain that they would flatten the rest, so the axis is cut to what the later days need.
  const settled = points.slice(Math.floor(points.length / 4))
  const reach = Math.max(...settled.flatMap(({ c }) => [Math.abs(c.sequential.low), Math.abs(c.sequential.high)])) * 1.1
  const first = points[0]!.day
  const last = points.at(-1)!.day
  const x = (day: number) => PAD.left + ((day - first) / (last - first)) * (W - PAD.left - PAD.right)
  const y = (v: number) => PAD.top + ((reach - Math.max(-reach, Math.min(reach, v))) / (2 * reach)) * (H - PAD.top - PAD.bottom)
  const band = (kind: 'classic' | 'sequential') =>
    `M${points.map((p) => `${x(p.day)},${y(p.c[kind].high)}`).join('L')}L${points.toReversed().map((p) => `${x(p.day)},${y(p.c[kind].low)}`).join('L')}Z`
  const early = points.filter((p) => excludesZero(p.c.classic) && !excludesZero(p.c.sequential))
  const shown = active === null ? null : points[active]!

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    const px = ((e.clientX - box.left) / box.width) * W
    let best = 0
    points.forEach((p, i) => { if (Math.abs(x(p.day) - px) < Math.abs(x(points[best]!.day) - px)) best = i })
    setActive(best)
  }
  const onKey = (e: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    setActive((i) => Math.max(0, Math.min(points.length - 1, (i ?? points.length - 1) + (i === null ? 0 : step))))
  }

  return (
    <figure className="chart">
      <figcaption>
        Difference, treatment minus control, at the end of each day
        <span className="legend">
          <span><i className="key line" />Difference</span>
          <span><i className="key classic" />Classic 95% interval</span>
          <span><i className="key sequential" />Interval safe to check daily</span>
          {early.length > 0 && <span><i className="key early" />Classic test would have called it, too early</span>}
        </span>
      </figcaption>
      <div className="plot">
        <svg
          viewBox={`0 0 ${W} ${H}`} tabIndex={0} role="img"
          aria-label={`${metric.label}: difference by day. Use the arrow keys to step through days; the same numbers are in the table below.`}
          onPointerMove={onMove} onPointerLeave={() => setActive(null)} onKeyDown={onKey} onBlur={() => setActive(null)}
        >
          {ticks(-reach, reach).map((t) => (
            <g key={t}>
              <line className={Math.abs(t) < 1e-12 ? 'zero' : 'grid'} x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} />
              <text x={PAD.left - 8} y={y(t) + 4} textAnchor="end">{Math.abs(t) < 1e-12 ? '0' : change(metric, t, false)}</text>
            </g>
          ))}
          <path className="band sequential" d={band('sequential')} />
          <path className="band classic" d={band('classic')} />
          <path className="diff" d={`M${points.map((p) => `${x(p.day)},${y(p.c.diff)}`).join('L')}`} />
          {early.map((p) => <circle key={p.day} className="early" cx={x(p.day)} cy={y(p.c.diff)} r={5} />)}
          {shown && <line className="crosshair" x1={x(shown.day)} x2={x(shown.day)} y1={PAD.top} y2={H - PAD.bottom} />}
          {shown && <circle className="dot" cx={x(shown.day)} cy={y(shown.c.diff)} r={4} />}
          {points.filter((_, i) => i === 0 || i === points.length - 1 || (i % 5 === 0 && points.length - i > 3)).map((p) => (
            <text key={p.day} x={x(p.day)} y={H - 8} textAnchor={p.day === last ? 'end' : 'middle'}>Day {p.day}</text>
          ))}
        </svg>
        {shown && (
          <div className="tip" style={x(shown.day) > W / 2 ? { left: 60 } : { right: 12 }}>
            <span className="muted">Day {shown.day}</span>
            <strong>{change(metric, shown.c.diff)}</strong>
            <span>Daily-safe: {change(metric, shown.c.sequential.low, false)} to {change(metric, shown.c.sequential.high)}</span>
            <span>Classic: {change(metric, shown.c.classic.low, false)} to {change(metric, shown.c.classic.high)}</span>
          </div>
        )}
      </div>
      <details>
        <summary>Show the numbers</summary>
        <div className="scroll" tabIndex={0} role="region" aria-label={`${metric.label} by day`}>
          <table>
            <thead><tr><th>Day</th><th>Difference</th><th>Classic interval</th><th>Daily-safe interval</th></tr></thead>
            <tbody>
              {points.map(({ day, c }) => (
                <tr key={day}>
                  <td>{day}</td><td>{change(metric, c.diff)}</td>
                  <td>{change(metric, c.classic.low, false)} to {change(metric, c.classic.high)}</td>
                  <td>{change(metric, c.sequential.low, false)} to {change(metric, c.sequential.high)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  )
}
