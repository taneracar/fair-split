import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './style.css'
import { Detail } from './Detail.tsx'
import { List } from './List.tsx'
import { Peeking } from './Peeking.tsx'
import { Link, usePath } from './router.tsx'
import { Shop } from './Shop.tsx'

function App() {
  const path = usePath()
  const key = /^\/experiments\/([a-z0-9-]+)$/.exec(path)?.[1]
  return (
    <>
      <header className="top">
        <Link to="/" className="brand">fair-split</Link>
        <nav aria-label="Main">
          <Link to="/">Experiments</Link>
          <Link to="/peeking">Peeking</Link>
          <Link to="/shop">Demo shop</Link>
        </nav>
      </header>
      <main>
        {key ? <Detail key={key} id={key} /> : path === '/peeking' ? <Peeking /> : path === '/shop' ? <Shop /> : path === '/' ? <List /> : <h1>Page not found</h1>}
      </main>
      <footer>All visitors, orders and prices in this demo are made up.</footer>
    </>
  )
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
