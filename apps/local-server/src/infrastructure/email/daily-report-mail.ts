import { formatPaise } from '@retail-pos/shared-utils';
import type { DailySalesReport } from '@retail-pos/domain-core';

/** User-supplied names go into HTML. One escaper for this mail, used for every interpolation. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function dailyReportSubject(shopName: string, date: string): string {
  return `Daily sales report — ${shopName} — ${date}`;
}

export function dailyReportMail(
  shopName: string,
  report: DailySalesReport,
): { subject: string; text: string; html: string } {
  const total = formatPaise(report.totalPaise);
  const paymentLines =
    report.payments.length === 0
      ? ['No payments recorded.']
      : report.payments.map(
          (payment) =>
            `${payment.method}: ${formatPaise(payment.totalPaise)} (${payment.transactionCount})`,
        );

  const text = [
    `${shopName}`,
    `Daily sales report for ${report.date}`,
    ``,
    `Bills: ${report.saleCount}`,
    `Total: ${total}`,
    ``,
    ...paymentLines,
  ].join('\n');

  const rows =
    report.payments.length === 0
      ? `<tr><td colspan="3">No payments recorded.</td></tr>`
      : report.payments
          .map(
            (payment) =>
              `<tr><td>${escapeHtml(payment.method)}</td><td>${escapeHtml(formatPaise(payment.totalPaise))}</td><td>${payment.transactionCount}</td></tr>`,
          )
          .join('');

  const html = `<!DOCTYPE html>
<html><body style="font-family:Segoe UI,sans-serif;color:#172033">
<p><strong>${escapeHtml(shopName)}</strong></p>
<p>Daily sales report for <strong>${escapeHtml(report.date)}</strong> (India time).</p>
<p>Bills: <strong>${report.saleCount}</strong><br>Total: <strong>${escapeHtml(total)}</strong></p>
<table cellpadding="6" cellspacing="0" border="1" style="border-collapse:collapse">
<thead><tr><th>Payment</th><th>Amount</th><th>Count</th></tr></thead>
<tbody>${rows}</tbody>
</table>
</body></html>`;

  return { subject: dailyReportSubject(shopName, report.date), text, html };
}

export function testEmailMail(shopName: string, fromAddress: string): { subject: string; text: string; html: string } {
  const subject = `Test email — ${shopName}`;
  const text = [
    `${shopName}`,
    ``,
    `This is a test from ${fromAddress}.`,
    `The daily sales report will be sent to this address once the connection stays verified.`,
  ].join('\n');
  const html = `<!DOCTYPE html>
<html><body style="font-family:Segoe UI,sans-serif;color:#172033">
<p><strong>${escapeHtml(shopName)}</strong></p>
<p>This is a test from <strong>${escapeHtml(fromAddress)}</strong>.</p>
<p>The daily sales report will be sent to this address once the connection stays verified.</p>
</body></html>`;
  return { subject, text, html };
}
