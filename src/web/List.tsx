import type { Verdict } from '../core/analysis.ts'
import type { Experiment } from '../core/experiment.ts'
import { Link } from './router.tsx'
import { count, useLoad, VerdictMark } from './shared.tsx'

type Row = { experiment: Experiment; verdict: Verdict; users: number }

export function List() {
  const { data, error } = useLoad<Row[]>('/experiments')
  return (
    <>
      <h1>Experiments</h1>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p>Loading…</p>}
      {data && (
        <ul className="rows">
          {data.map(({ experiment: e, verdict, users }) => (
            <li key={e.key}>
              <Link to={`/experiments/${e.key}`}>
                <span className="row-name">{e.name}</span>
                <span className="muted">{e.status === 'running' ? `Running, ${count(users)} people` : e.status === 'draft' ? 'Not started' : `Stopped, everyone gets “${e.arms[e.fallback]}”`}</span>
                <VerdictMark verdict={verdict} />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
