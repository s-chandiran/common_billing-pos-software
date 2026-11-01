import type { DbClient } from '../infrastructure/database/connection.js';
import type { RenewalMailer } from '../infrastructure/notifications/renewal-mailer.js';
import { SIGNUP_BRAND } from '../infrastructure/notifications/signup-notifier.js';
import type { RenewalRequestView } from './renewal-requests.service.js';

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN')}`;

/** Tells the vendor a payment is waiting to be checked. No address configured = nobody is emailed;
 *  the Renewals page and its pending badge are the source of truth either way. Never throws. */
export async function notifyVendorOfRequest(
  mailer: RenewalMailer,
  vendorEmail: string | null,
  request: RenewalRequestView,
): Promise<void> {
  if (!vendorEmail) return;
  const line = `${request.tenantName} (${request.tenantCode}) requested ${request.planCode} for ${rupees(request.amountPaise)}, UPI reference ${request.paymentReference}.`;
  await mailer.send({
    to: vendorEmail,
    subject: `Renewal request: ${request.tenantName} — ${rupees(request.amountPaise)}`,
    text: `${line}\n\nCheck the payment in your bank statement, then approve or reject it in the vendor portal → Renewals.\n`,
    html: `<p>${escapeHtml(line)}</p><p>Check the payment in your bank statement, then approve or reject it in the vendor portal → Renewals.</p>`,
  });
}

/** Tells the pharmacy how its request ended. Goes to the pharmacy's contact email. Never throws. */
export async function notifyPharmacyOfDecision(
  db: DbClient,
  mailer: RenewalMailer,
  tenantId: string,
  outcome: { status: 'APPROVED' } | { status: 'REJECTED'; reason: string },
): Promise<void> {
  const tenant = await db.get<{ display_name: string; contact_email: string | null }>(
    'SELECT display_name, contact_email FROM tenants WHERE id = ?',
    tenantId,
  );
  if (!tenant?.contact_email) return;

  if (outcome.status === 'APPROVED') {
    const text = `Your payment was confirmed and your subscription has been extended. Sign in to continue billing.`;
    await mailer.send({
      to: tenant.contact_email,
      subject: `${tenant.display_name}: your ${SIGNUP_BRAND} renewal is confirmed`,
      text: `${text}\n`,
      html: `<p>${text}</p>`,
    });
    return;
  }
  const text = `We could not confirm your renewal payment: ${outcome.reason}\n\nYou can submit a new request from Settings → Subscription (or from the renewal screen when you sign in).`;
  await mailer.send({
    to: tenant.contact_email,
    subject: `${tenant.display_name}: your ${SIGNUP_BRAND} renewal was not confirmed`,
    text,
    html: `<p>We could not confirm your renewal payment: ${escapeHtml(outcome.reason)}</p><p>You can submit a new request from Settings → Subscription (or from the renewal screen when you sign in).</p>`,
  });
}
