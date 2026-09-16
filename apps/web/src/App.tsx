import { useEffect, useState } from 'react';
import { getSettings } from './api/pos-api.js';
import { getAccessToken, userHasPermission } from './lib/session.js';
import { LoginPage } from './pages/LoginPage.js';
import { SignupPage } from './pages/SignupPage.js';
import { PosPage } from './pages/PosPage.js';
import { DashboardPage } from './pages/DashboardPage.js';
import { ProductsPage } from './pages/ProductsPage.js';
import { CustomersPage } from './pages/CustomersPage.js';
import { SalesPage } from './pages/SalesPage.js';
import { ShopSettingsPage } from './pages/ShopSettingsPage.js';
import { PurchaseImportPage } from './pages/purchases/PurchaseImportPage.js';
import { PurchaseImportReviewPage } from './pages/purchases/PurchaseImportReviewPage.js';
import { AppShell, type AppView } from './components/AppShell.js';

function defaultView(): AppView {
  return userHasPermission('reports.view') ? 'dashboard' : 'pos';
}

export function App() {
  const [authed, setAuthed] = useState(() => Boolean(getAccessToken()));
  const [showSignup, setShowSignup] = useState(false);
  const [view, setView] = useState<AppView>(() => defaultView());
  const [importId, setImportId] = useState<string | null>(null);
  const [shopName, setShopName] = useState<string | null>(null);
  const [licenseWarning, setLicenseWarning] = useState<{ daysRemaining: number; message: string } | null>(null);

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

  if (!authed) {
    if (showSignup) {
      return (
        <SignupPage
          onSignedUp={(warning) => {
            setShowSignup(false);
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
        onLoggedIn={(warning) => {
          setAuthed(true);
          setView(defaultView());
          setLicenseWarning(warning ?? null);
        }}
        onSignUp={() => setShowSignup(true)}
      />
    );
  }

  return (
    <AppShell
      view={view}
      onNavigate={setView}
      onLogout={() => {
        setAuthed(false);
        setLicenseWarning(null);
      }}
      shopName={shopName}
    >
      {licenseWarning ? (
        <div
          style={{
            background: '#fef3c7',
            color: '#92400e',
            padding: '10px 16px',
            borderRadius: 8,
            marginBottom: 16,
            fontSize: 14,
          }}
        >
          {licenseWarning.message}
        </div>
      ) : null}
      {view === 'dashboard' ? <DashboardPage /> : null}
      {view === 'pos' ? <PosPage /> : null}
      {view === 'inventory' ? <ProductsPage /> : null}
      {view === 'purchases' ? (
        <PurchaseImportPage
          onImported={(id) => {
            setImportId(id);
            setView('purchase-review');
          }}
        />
      ) : null}
      {view === 'purchase-review' && importId ? (
        <PurchaseImportReviewPage importId={importId} onBack={() => setView('purchases')} />
      ) : null}
      {view === 'customers' ? <CustomersPage /> : null}
      {view === 'sales' ? <SalesPage /> : null}
      {view === 'settings' ? (
        <ShopSettingsPage onBack={() => setView('dashboard')} onSaved={setShopName} />
      ) : null}
    </AppShell>
  );
}
