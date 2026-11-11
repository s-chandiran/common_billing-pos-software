import { useEffect, useRef, useState, type ReactNode } from 'react';
import { clearSession, getStoredLicense, getStoredUser, userHasPermission } from '../lib/session.js';
import { revokeServerSession } from '../lib/auth-refresh.js';

export type AppView =
  | 'dashboard'
  | 'pos'
  | 'inventory'
  | 'barcode-labels'
  | 'purchases'
  | 'purchase-review'
  | 'customers'
  | 'sales'
  | 'gst-summary'
  | 'reports'
  | 'settings'
  | 'shift';

const FALLBACK_BRAND = 'SRP Web Solutions';

interface AppShellProps {
  view: AppView;
  onNavigate: (view: AppView) => void;
  onLogout: () => void;
  shopName?: string | null;
  children: ReactNode;
}

function IconGrid() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="7" height="7" /><rect x="14" y="3" width="7" height="7" />
      <rect x="14" y="14" width="7" height="7" /><rect x="3" y="14" width="7" height="7" />
    </svg>
  );
}

function IconBarcode() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 5v14M7 5v14M11 5v14M15 5v14M19 5v14M21 5v14" />
    </svg>
  );
}

function IconBox() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
      <polyline points="3.27 6.96 12 12.01 20.73 6.96" /><line x1="12" y1="22.08" x2="12" y2="12" />
    </svg>
  );
}

function IconUsers() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" />
      <path d="M23 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  );
}

function IconReceipt() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" /><line x1="16" y1="13" x2="8" y2="13" /><line x1="16" y1="17" x2="8" y2="17" /><polyline points="10 9 9 9 8 9" />
    </svg>
  );
}

function IconSettings() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  );
}

function IconMenu() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="18" x2="21" y2="18" />
    </svg>
  );
}

function IconLogout() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <polyline points="16 17 21 12 16 7" /><line x1="21" y1="12" x2="9" y2="12" />
    </svg>
  );
}

/** Short badge label for a plan code — the trial's DB display name
 *  ("Trial (14 days)") is too long for the top-bar badge, everything else
 *  ("1 Month", "3 Months", ...) is already short enough to use as-is. */
function planBadgeLabel(license: { planCode: string | null; planName: string | null }): string {
  if (license.planCode === 'TRIAL') return 'TRIAL';
  return (license.planName ?? license.planCode ?? 'LICENSED').toUpperCase();
}

function formatClock(date: Date): string {
  const datePart = date.toLocaleDateString(undefined, { weekday: 'short', day: '2-digit', month: 'short' });
  const timePart = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return `${datePart} ${timePart}`;
}

/** Time only, no seconds — used below 1280px so the grouped bar still fits. */
function formatClockShort(date: Date): string {
  return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

function IconChevron() {
  return (
    <svg className="top-nav-chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="6 9 12 15 18 9" />
    </svg>
  );
}

interface TopNavChild {
  view: AppView;
  icon: ReactNode;
  label: string;
  visible: boolean;
}

function IconReport() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="18" y1="20" x2="18" y2="10" />
      <line x1="12" y1="20" x2="12" y2="4" />
      <line x1="6" y1="20" x2="6" y2="14" />
    </svg>
  );
}

function IconPOS() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2" y="3" width="20" height="14" rx="2" ry="2" />
      <line x1="8" y1="21" x2="16" y2="21" /><line x1="12" y1="17" x2="12" y2="21" />
    </svg>
  );
}

function IconTruck() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="1" y="3" width="15" height="13" />
      <polygon points="16 8 20 8 23 11 23 16 16 16 16 8" />
      <circle cx="5.5" cy="18.5" r="2.5" />
      <circle cx="18.5" cy="18.5" r="2.5" />
    </svg>
  );
}

export function AppShell({ view, onNavigate, onLogout, shopName, children }: AppShellProps) {
  const user = getStoredUser();
  const canViewReports = userHasPermission('reports.view');
  const canViewProducts = userHasPermission('products.view') || userHasPermission('products.create');
  const canViewInventory = userHasPermission('inventory.view') || userHasPermission('products.view');
  const canManageSettings = userHasPermission('settings.update');
  const canImportPurchases = userHasPermission('purchases.create');
  const canViewCustomers = userHasPermission('customers.view');
  // Sales is gated on `sales.view`, matching GET /v1/sales and the invoice/
  // receipt routes. It used to reuse `reports.view`, which hid the screen from
  // a CASHIER even though the API would have served them their own bills.
  const canViewSales = userHasPermission('sales.view');
  // POS Checkout is hidden for accounts that cannot sell (e.g. INVENTORY_MANAGER),
  // matching the server's `sales.create` gate on POST /v1/sales.
  const canSell = userHasPermission('sales.create');
  const brandName = shopName?.trim() || FALLBACK_BRAND;
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const topNavRef = useRef<HTMLElement>(null);
  const license = getStoredLicense();
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const previousTitle = document.title;
    document.title = brandName;
    return () => {
      document.title = previousTitle;
    };
  }, [brandName]);

  // Closing on every navigation means the drawer never stays open across a
  // screen switch on mobile — it would otherwise cover the page the user just picked.
  useEffect(() => {
    setMobileNavOpen(false);
    setOpenMenu(null);
  }, [view]);

  useEffect(() => {
    if (!mobileNavOpen && !openMenu) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setMobileNavOpen(false);
      setOpenMenu(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileNavOpen, openMenu]);

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (topNavRef.current && !topNavRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [openMenu]);

  function handleLogout() {
    revokeServerSession();
    clearSession();
    onLogout();
  }

  function isActive(targetView: AppView) {
    return view === targetView || (targetView === 'purchases' && view === 'purchase-review');
  }

  function navBtn(targetView: AppView, icon: ReactNode, label: string) {
    return (
      <button
        type="button"
        className={isActive(targetView) ? 'nav-active' : ''}
        onClick={() => onNavigate(targetView)}
      >
        {icon}
        {label}
      </button>
    );
  }

  function topNavBtn(targetView: AppView, icon: ReactNode, label: string) {
    return (
      <button
        type="button"
        className={isActive(targetView) ? 'top-nav-active' : ''}
        onClick={() => onNavigate(targetView)}
      >
        {icon}
        {label}
      </button>
    );
  }

  /** Two or more permitted screens share one click menu. A single permitted
   *  screen renders as that screen's own button, so a cashier never sees an
   *  empty or one-item dropdown. Zero permitted screens omit the slot. */
  function topNavMenu(id: string, label: string, icon: ReactNode, children: TopNavChild[]) {
    const visible = children.filter((child) => child.visible);
    if (visible.length === 0) return null;
    const only = visible[0];
    if (visible.length === 1 && only) {
      return topNavBtn(only.view, only.icon, only.label);
    }
    const open = openMenu === id;
    const active = visible.some((child) => isActive(child.view));
    return (
      <div className={open ? 'top-nav-menu top-nav-menu-open' : 'top-nav-menu'}>
        <button
          type="button"
          className={active ? 'top-nav-active' : ''}
          aria-expanded={open}
          aria-haspopup="menu"
          onClick={() => setOpenMenu((current) => (current === id ? null : id))}
        >
          {icon}
          {label}
          <IconChevron />
        </button>
        {open ? (
          <div className="top-nav-dropdown" role="menu">
            {visible.map((child) => (
              <button
                key={child.view}
                type="button"
                role="menuitem"
                className={isActive(child.view) ? 'top-nav-active' : ''}
                onClick={() => {
                  setOpenMenu(null);
                  onNavigate(child.view);
                }}
              >
                {child.icon}
                {child.label}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className={`app-shell${view === 'pos' ? ' app-shell-pos' : ''}`}>
      <header className="app-topbar">
        <button
          type="button"
          className="app-topbar-menu-btn"
          aria-label="Toggle navigation menu"
          aria-expanded={mobileNavOpen}
          onClick={() => setMobileNavOpen((open) => !open)}
        >
          <IconMenu />
        </button>
        <div className="app-topbar-brand">{brandName}</div>
      </header>

      {mobileNavOpen ? (
        <nav className="mobile-menu">
          {canViewReports ? navBtn('dashboard', <IconGrid />, 'Dashboard') : null}
          {canSell ? navBtn('pos', <IconPOS />, 'POS Checkout') : null}
          {canViewSales ? navBtn('sales', <IconReceipt />, 'Sales') : null}
          {canViewReports ? navBtn('gst-summary', <IconReceipt />, 'GST Summary') : null}
          {canViewInventory ? navBtn('inventory', <IconBox />, 'Inventory') : null}
          {canViewProducts ? navBtn('barcode-labels', <IconBarcode />, 'Barcode Labels') : null}
          {canImportPurchases ? navBtn('purchases', <IconTruck />, 'Purchase') : null}
          {canViewReports ? navBtn('reports', <IconReport />, 'Reports') : null}
          {canViewCustomers ? navBtn('customers', <IconUsers />, 'Customers') : null}
          {canManageSettings ? navBtn('settings', <IconSettings />, 'Settings') : null}
          <div className="mobile-menu-user">{user?.displayName}</div>
          <button type="button" className="mobile-menu-logout" onClick={handleLogout}>
            <IconLogout />
            Log out
          </button>
        </nav>
      ) : null}

      <header className="app-topnav">
        <div className="app-topnav-brand">
          <div className="sidebar-brand-icon">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z" />
              <line x1="3" y1="6" x2="21" y2="6" />
              <path d="M16 10a4 4 0 0 1-8 0" />
            </svg>
          </div>
          <div className="app-topnav-brand-name">{brandName}</div>
        </div>

        <nav className="app-topnav-nav" ref={topNavRef}>
          {canViewReports ? topNavBtn('dashboard', <IconGrid />, 'Dashboard') : null}
          {canSell ? topNavBtn('pos', <IconPOS />, 'POS Checkout') : null}
          {topNavMenu('sales', 'Sales', <IconReceipt />, [
            { view: 'sales', icon: <IconReceipt />, label: 'Sales', visible: canViewSales },
            { view: 'gst-summary', icon: <IconReceipt />, label: 'GST Summary', visible: canViewReports },
          ])}
          {topNavMenu('inventory', 'Inventory', <IconBox />, [
            { view: 'inventory', icon: <IconBox />, label: 'Inventory', visible: canViewInventory },
            { view: 'barcode-labels', icon: <IconBarcode />, label: 'Barcode Labels', visible: canViewProducts },
            { view: 'purchases', icon: <IconTruck />, label: 'Purchase', visible: canImportPurchases },
          ])}
          {canViewReports ? topNavBtn('reports', <IconReport />, 'Reports') : null}
          {canViewCustomers ? topNavBtn('customers', <IconUsers />, 'Customers') : null}
          {canManageSettings ? topNavBtn('settings', <IconSettings />, 'Settings') : null}
        </nav>

        <div className="app-topnav-right">
          {license ? (
            <span className="app-topnav-plan-badge" title={`Expires ${new Date(license.expiresAt).toLocaleDateString()}`}>
              {planBadgeLabel(license)}
            </span>
          ) : null}
          <span className="app-topnav-clock app-topnav-clock-full">{formatClock(now)}</span>
          <span className="app-topnav-clock app-topnav-clock-short">{formatClockShort(now)}</span>
          <span className="app-topnav-user">{user?.displayName}</span>
          <button type="button" className="app-topnav-logout" onClick={handleLogout}>
            <IconLogout />
            Log out
          </button>
        </div>
      </header>

      <main className={`app-main${view === 'pos' ? ' app-main-pos' : ''}`}>{children}</main>
    </div>
  );
}
