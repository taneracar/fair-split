import { useSyncExternalStore, type ReactNode } from 'react'

const listeners = new Set<() => void>()
const subscribe = (l: () => void) => {
  listeners.add(l)
  window.addEventListener('popstate', l)
  return () => { listeners.delete(l); window.removeEventListener('popstate', l) }
}

export const usePath = () => useSyncExternalStore(subscribe, () => location.pathname)

export function Link({ to, children, className }: { to: string; children: ReactNode; className?: string }) {
  const path = usePath()
  return (
    <a
      href={to}
      className={className}
      aria-current={path === to ? 'page' : undefined}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
        e.preventDefault()
        history.pushState(null, '', to)
        scrollTo(0, 0)
        for (const l of listeners) l()
      }}
    >
      {children}
    </a>
  )
}
