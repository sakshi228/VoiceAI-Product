import { useState } from 'react'
import { Link, NavLink, Outlet } from 'react-router-dom'

const LINKS = [
  { to: '/', label: 'Campaigns', end: true },
  { to: '/agents', label: 'Agents' },
  { to: '/schedule', label: 'Schedule' },
  { to: '/analytics', label: 'Campaign Analytics' },
  { to: '/details', label: 'Campaign Detail' },
  { to: '/ai-analytics', label: 'AI Analytics' },
  { to: '/ai-settings', label: 'AI Settings' },
]

const linkCls = ({ isActive }) =>
  `rounded-lg px-3 py-2 text-sm transition-colors ${isActive ? 'bg-brand-50 font-medium text-brand-700' : 'text-slate-600 hover:bg-brand-50 hover:text-brand-700'}`

export default function Layout() {
  const [open, setOpen] = useState(false)
  return (
    <div className="min-h-screen">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded focus:bg-white focus:px-3 focus:py-2">
        Skip to content
      </a>
      <header className="sticky top-0 z-20 border-b border-brand-100 bg-white/95 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-7xl items-center gap-6 px-4 sm:px-6">
          <Link to="/" className="logo-link flex items-center gap-2.5" aria-label="Voice AI, a product of Infimatrix">
            <span className="grid h-9 w-9 place-items-center rounded-xl bg-gradient-to-br from-brand-500 to-brand-700 text-sm font-bold text-white shadow-sm shadow-brand-600/30" aria-hidden="true">V</span>
            <span className="flex flex-col leading-none" aria-hidden="true">
              <span className="text-lg font-semibold text-slate-900">Voice AI</span>
              <span className="mt-1 flex items-center gap-1 text-[10px] font-medium uppercase tracking-[0.14em] text-slate-900">
                a product of
                <span className="text-[13px] font-bold normal-case tracking-wide text-slate-900">Infimatrix</span>
              </span>
            </span>
          </Link>
          <nav className="hidden flex-1 gap-1 lg:flex" aria-label="Main">
            {LINKS.map((l) => (
              <NavLink key={l.to} to={l.to} end={l.end} className={linkCls}>{l.label}</NavLink>
            ))}
          </nav>
          <button type="button" className="ml-auto rounded-lg p-2 text-slate-600 hover:bg-brand-50 lg:hidden" aria-expanded={open} aria-controls="mobile-nav" onClick={() => setOpen((v) => !v)}>
            <span className="sr-only">Menu</span>
            <span aria-hidden="true">☰</span>
          </button>
        </div>
        {open && (
          <nav id="mobile-nav" className="flex flex-col gap-1 border-t border-brand-100 px-4 py-2 lg:hidden" aria-label="Main">
            {LINKS.map((l) => (
              <NavLink key={l.to} to={l.to} end={l.end} className={linkCls} onClick={() => setOpen(false)}>{l.label}</NavLink>
            ))}
          </nav>
        )}
      </header>
      <main id="main" className="mx-auto max-w-7xl px-4 pb-6 pt-4 sm:px-6">
        <Outlet />
      </main>
    </div>
  )
}
