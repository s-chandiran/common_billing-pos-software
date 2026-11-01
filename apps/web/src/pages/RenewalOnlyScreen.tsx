import { getStoredTenant, getStoredUser } from '../lib/session.js';
import { SubscriptionSection } from '../components/SubscriptionSection.js';

interface RenewalOnlyScreenProps {
  onSignOut: () => void;
}

/** Where an expired pharmacy's owner lands after signing in. The session behind it can call the
 *  subscription routes and nothing else, so there is deliberately no navigation here: once the
 *  vendor approves the payment, signing in again opens the full app. */
export function RenewalOnlyScreen({ onSignOut }: RenewalOnlyScreenProps) {
  const tenant = getStoredTenant();
  const user = getStoredUser();

  return (
    <div className="pos-shell" style={{ maxWidth: 720, margin: '0 auto', padding: 16 }}>
      <header className="pos-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h1>{tenant?.displayName ?? 'Your pharmacy'}</h1>
          <p>Your subscription has expired. Renew to start billing again.</p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span style={{ fontSize: 13 }}>{user?.displayName}</span>
          <button type="button" className="ghost" onClick={onSignOut}>
            Sign out
          </button>
        </div>
      </header>
      <SubscriptionSection />
    </div>
  );
}
