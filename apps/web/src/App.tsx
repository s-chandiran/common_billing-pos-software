import { useEffect, useState } from 'react';
import { getSettings } from './api/pos-api.js';
import { clearSession, getAccessToken, getRenewalToken, userHasPermission } from './lib/session.js';
import { RenewalOnlyScreen } from './pages/RenewalOnlyScreen.js';
import { ExpiryBanner } from './components/ExpiryBanner.js';
import type { SettingsTab } from './pages/ShopSettingsPage.js';
import { SESSION_EXPIRED_EVENT } from './lib/auth-refresh.js';
import { LoginPage } from './pages/LoginPage.js';
import { SignupPage } from './pages/SignupPage.js';
import { PosPage } from './pages/PosPage.js';
import { START_ADD_ON_EVENT, type AddOnTarget } from './lib/add-on-bill.js';
import { START_REORDER_EVENT, type ReorderTarget } from './lib/reorder.js';
import { ShiftPage } from './pages/ShiftPage.js';
import { DashboardPage } from './pages/DashboardPage.js';
import { ProductsPage } from './pages/ProductsPage.js';
import { BarcodeLabelsPage } from './pages/BarcodeLabelsPage.js';
import { CustomersPage } from './pages/CustomersPage.js';
import { SalesPage } from './pages/SalesPage.js';
import { GstSummaryPage } from './pages/GstSummaryPage.js';
import { ReportsPage } from './pages/ReportsPage.js';
import { ShopSettingsPage } from './pages/ShopSettingsPage.js';
import { PurchaseImportPage } from './pages/purchases/PurchaseImportPage.js';
import { PurchaseImportReviewPage } from './pages/purchases/PurchaseImportReviewPage.js';
import { AppShell, type AppView } from './components/AppShell.js';
import { PhoneScanPage } from './pages/PhoneScanPage.js';
import type { PurchaseInvoiceView } from './api/pos-api.js';

function defaultView(): AppView {
  if (userHasPermission('reports.view')) return 'dashboard';
  // POS is only a landing screen for someone who can actually sell; an
  // inventory/purchase-only account lands on its own work instead.
  if (userHasPermission('sales.create')) return 'pos';
  if (userHasPermission('purchases.create')) return 'purchases';
  if (userHasPermission('inventory.view') || userHasPermission('products.view')) return 'inventory';
  if (userHasPermission('sales.view')) return 'sales';
  if (userHasPermission('customers.view')) return 'customers';
  return 'settings';
}

/** The Phone Scanner QR encodes /scan/:id?t=... — reached by a phone that has never
 *  logged in, so it must be served outside the normal login gate entirely (same idea as
 *  the API's public qr-view page). There's no router in this app; this is the one place
 *  a raw path/query is read from window.location. */
function matchPhoneScanRoute(): { sessionId: string; scanToken: string } | null {
  const match = window.location.pathname.match(/^\/scan\/([^/]+)\/?$/);
  const token = new URLSearchParams(window.location.search).get('t');
  if (!match || !token) return null;
  return { sessionId: match[1]!, scanToken: token };
}

export function App() {
  const phoneScanRoute = matchPhoneScanRoute();
  const [authed, setAuthed] = useState(() => Boolean(getAccessToken()));
  const [renewalOnly, setRenewalOnly] = useState(() => !getAccessToken() && Boolean(getRenewalToken()));
  const [showSignup, setShowSignup] = useState(false);
  const [view, setView] = useState<AppView>(() => defaultView());
  const [pendingImport, setPendingImport] = useState<{ file: File; view: PurchaseInvoiceView } | null>(null);
  const [savedImportId, setSavedImportId] = useState<string | null>(null);
  const [shopName, setShopName] = useState<string | null>(null);
  const [licenseWarning, setLicenseWarning] = useState<{ daysRemaining: number; message: string } | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('info');
  // An add-on bill requested from any bill-detail modal; PosPage consumes it and clears it.
  const [addOnFor, setAddOnFor] = useState<AddOnTarget | null>(null);
  // A reorder requested from the reorder modal; PosPage consumes it and clears it.
  const [reorderFrom, setReorderFrom] = useState<ReorderTarget | null>(null);

  useEffect(() => {
    function handleStartAddOn(event: Event) {
      const target = (event as CustomEvent<AddOnTarget>).detail;
      if (!target) return;
      setAddOnFor(target);
      setView('pos');
    }
    function handleStartReorder(event: Event) {
      const target = (event as CustomEvent<ReorderTarget>).detail;
      if (!target) return;
      setReorderFrom(target);
      setView('pos');
    }
    window.addEventListener(START_ADD_ON_EVENT, handleStartAddOn);
    window.addEventListener(START_REORDER_EVENT, handleStartReorder);
    return () => {
      window.removeEventListener(START_ADD_ON_EVENT, handleStartAddOn);
      window.removeEventListener(START_REORDER_EVENT, handleStartReorder);
    };
  }, []);

  // A session that can no longer be refreshed must land on Login, not leave the
  // operator on a signed-in-looking shell where every screen shows a bare
  // "Invalid or expired access token". auth-refresh.ts has already cleared
  // storage by the time this fires.
  useEffect(() => {
    function handleSessionExpired() {
      setAuthed(false);
      setPendingImport(null);
      setSavedImportId(null);
      setLicenseWarning(null);
      setSessionExpired(true);
    }
    window.addEventListener(SESSION_EXPIRED_EVENT, handleSessionExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, handleSessionExpired);
  }, []);

  useEffect(() => {
    if (!authed) {
      setShopName(null);
      return;
    }
    const token = getAccessToken();
    if (!token) return;
    getSettings(token)
      .then((data) => setShopName(data.name))
      .catch(() => setShopName(null));
  }, [authed]);

  if (phoneScanRoute) {
    return <PhoneScanPage sessionId={phoneScanRoute.sessionId} scanToken={phoneScanRoute.scanToken} />;
  }

  if (renewalOnly) {
    return (
      <RenewalOnlyScreen
        onSignOut={() => {
          clearSession();
          setRenewalOnly(false);
        }}
      />
    );
  }

  if (!authed) {
    if (showSignup) {
      return (
        <SignupPage
          onSignedUp={(warning) => {
            setShowSignup(false);
            setSessionExpired(false);
            setAuthed(true);
            setView(defaultView());
            setLicenseWarning(warning ?? null);
          }}
          onBackToLogin={() => setShowSignup(false)}
        />
      );
    }
    return (
      <LoginPage
        sessionExpired={sessionExpired}
        onRenewalOnly={() => setRenewalOnly(true)}
        onLoggedIn={(warning) => {
          setSessionExpired(false);
          setAuthed(true);
          setView(defaultView());
          setLicenseWarning(warning ?? null);
        }}
        onSignUp={() => setShowSignup(true)}
      />
    );
  }

  function openScreen(next: AppView) {
    if (view === 'purchase-review' && next !== 'purchase-review') {
      setPendingImport(null);
      setSavedImportId(null);
    }
    setView(next);
  }

  return (
    <AppShell
      view={view}
      onNavigate={openScreen}
      onLogout={() => {
        setAuthed(false);
        setPendingImport(null);
        setSavedImportId(null);
        setLicenseWarning(null);
      }}
      shopName={shopName}
    >
      <ExpiryBanner
        onRenew={() => {
          setSettingsTab('subscription');
          openScreen('settings');
        }}
      />
      {licenseWarning ? (
        <div
          className="app-banner"
          style={{
            background: '#fef3c7',
            color: '#92400e',
            padding: '10px 16px',
            borderRadius: 8,
            marginBottom: 16,
            fontSize: 14,
            flexShrink: 0,
          }}
        >
          {licenseWarning.message}
        </div>
      ) : null}
      {view === 'dashboard' ? <DashboardPage onNavigate={openScreen} /> : null}
      {view === 'pos' && userHasPermission('sales.create') ? (
        <PosPage
          onOpenShift={() => openScreen('shift')}
          addOnFor={addOnFor}
          onAddOnStarted={() => setAddOnFor(null)}
          reorderFrom={reorderFrom}
          onReorderStarted={() => setReorderFrom(null)}
        />
      ) : null}
      {view === 'shift' && userHasPermission('sales.create') ? <ShiftPage onBack={() => openScreen('pos')} /> : null}
      {view === 'inventory' ? <ProductsPage /> : null}
      {view === 'barcode-labels' ? <BarcodeLabelsPage /> : null}
      {view === 'purchases' ? (
        <PurchaseImportPage
          onReviewPending={(file, invoice) => {
            setSavedImportId(null);
            setPendingImport({ file, view: invoice });
            setView('purchase-review');
          }}
          onOpenSaved={(id) => {
            setPendingImport(null);
            setSavedImportId(id);
            setView('purchase-review');
          }}
        />
      ) : null}
      {view === 'purchase-review' && (pendingImport || savedImportId) ? (
        <PurchaseImportReviewPage
          pending={pendingImport}
          savedImportId={savedImportId}
          onBack={() => openScreen('purchases')}
          onConfirmed={(id) => {
            setPendingImport(null);
            setSavedImportId(id);
          }}
        />
      ) : null}
      {view === 'customers' ? <CustomersPage /> : null}
      {view === 'sales' ? <SalesPage /> : null}
      {view === 'gst-summary' ? <GstSummaryPage /> : null}
      {view === 'reports' ? <ReportsPage /> : null}
      {view === 'settings' ? (
        <ShopSettingsPage
          key={settingsTab}
          initialTab={settingsTab}
          onBack={() => openScreen('dashboard')}
          onSaved={setShopName}
        />
      ) : null}
    </AppShell>
  );
}
