import { useEffect, useState, type ReactNode } from 'react';
import { clearSession, getStoredUser, userHasPermission } from '../lib/session.js';

export type AppView =
  | 'dashboard'
  | 'pos'
  | 'inventory'
  | 'purchases'
  | 'purchase-review'
  | 'customers'
  | 'sales'
  | 'settings';

const FALLBACK_BRAND = 'Retail POS';
const COLLAPSED_KEY = 'pos.sidebar.collapsed';

function loadCollapsed(): string[] {
  try {
    const raw = localStorage.getItem(COLLAPSED_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function IconChevron() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="6 9 12 15 18 9" />
    </svg>
  );
}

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

function IconLogout() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <polyline points="16 17 21 12 16 7" /><line x1="21" y1="12" x2="9" y2="12" />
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
  const brandName = shopName?.trim() || FALLBACK_BRAND;
  const [collapsed, setCollapsed] = useState<string[]>(loadCollapsed);

  function toggleSection(title: string) {
    setCollapsed((current) => {
      const next = current.includes(title) ? current.filter((t) => t !== title) : [...current, title];
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next));
      } catch {
        /* storage unavailable — collapse state just won't persist */
      }
      return next;
    });
  }

  useEffect(() => {
    const previousTitle = document.title;
    document.title = brandName;
    return () => {
      document.title = previousTitle;
    };
  }, [brandName]);

  function handleLogout() {
    clearSession();
    onLogout();
  }

  function navBtn(targetView: AppView, icon: ReactNode, label: string) {
    return (
      <button
        type="button"
        className={view === targetView || (targetView === 'purchases' && view === 'purchase-review') ? 'nav-active' : ''}
        onClick={() => onNavigate(targetView)}
      >
        {icon}
        {label}
      </button>
    );
  }

  // A section renders only when at least one of its items is permitted.
  function section(title: string, items: ReactNode[]) {
    const visible = items.filter(Boolean);
    if (visible.length === 0) return null;
    const isCollapsed = collapsed.includes(title);
    return (
      <div key={title}>
        <button
          type="button"
          className={`nav-section-toggle${isCollapsed ? ' collapsed' : ''}`}
          aria-expanded={!isCollapsed}
          onClick={() => toggleSection(title)}
        >
          {title}
          <IconChevron />
        </button>
        {isCollapsed ? null : visible.map((item, i) => <div key={i}>{item}</div>)}
      </div>
    );
  }

  return (
    <div className="app-shell">
      <aside className="app-sidebar">
        <div className="sidebar-brand">
          <div className="sidebar-brand-icon">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z" />
              <line x1="3" y1="6" x2="21" y2="6" />
              <path d="M16 10a4 4 0 0 1-8 0" />
            </svg>
          </div>
          <div>
            <div className="sidebar-brand-name">{brandName}</div>
            <div className="sidebar-brand-sub">{user?.roleName ?? 'Staff'}</div>
          </div>
        </div>

        <nav className="sidebar-nav">
          {canViewReports ? navBtn('dashboard', <IconGrid />, 'Dashboard') : null}
          {section('Sales', [
            navBtn('pos', <IconPOS />, 'POS Checkout'),
            canViewSales ? navBtn('sales', <IconReceipt />, 'Sales') : null,
          ])}
          {section('Inventory', [canViewInventory ? navBtn('inventory', <IconBox />, 'Inventory') : null])}
          {section('Purchases', [
            canImportPurchases ? navBtn('purchases', <IconTruck />, 'Import invoice') : null,
          ])}
          {section('CRM', [canViewCustomers ? navBtn('customers', <IconUsers />, 'Customers') : null])}
          {section('Settings', [
            canManageSettings ? navBtn('settings', <IconSettings />, 'Settings') : null,
          ])}
        </nav>

        <div className="sidebar-user">{user?.displayName}</div>

        <div className="sidebar-footer">
          <button type="button" onClick={handleLogout}>
            <IconLogout />
            Log out
          </button>
        </div>
      </aside>

      <main className="app-main">{children}</main>
    </div>
  );
}
