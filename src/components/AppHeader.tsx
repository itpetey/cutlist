import type { ReactNode } from 'react'
import { Link, NavLink } from 'react-router'
import { Logo, RulerIcon } from './icons'

interface AppHeaderProps {
  /** After the navigation: the page's own context, such as the project switcher. */
  children?: ReactNode
  /** Right-aligned actions. */
  actions?: ReactNode
}

/**
 * The top bar every page shares: the brand, the way between the two pages, and
 * room for whatever the page adds at either end.
 */
export function AppHeader({ children, actions }: AppHeaderProps) {
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <div className="brand-group">
          <Link to="/" className="brand" aria-label="Cutlist home">
            <Logo />
            <div className="brand-text">
              <span className="brand-name">Cutlist</span>
              <span className="brand-tag">Price-aware 1D cutting optimiser</span>
            </div>
          </Link>

          <nav className="main-nav" aria-label="Main">
            <NavLink to="/" end className={({ isActive }) => `nav-link jobs${isActive ? ' active' : ''}`}>
              Jobs
            </NavLink>
            <NavLink
              to="/timber-profiles"
              aria-label="Timber profiles"
              className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}
            >
              <RulerIcon />
              <span className="nav-long">Timber profiles</span>
            </NavLink>
          </nav>

          {children}
        </div>

        <div className="topbar-actions">{actions}</div>
      </div>
    </header>
  )
}
