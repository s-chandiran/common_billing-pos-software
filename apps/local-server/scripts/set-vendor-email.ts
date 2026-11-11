/**
 * Set the email address a vendor-portal account receives its sign-in code at.
 *
 * Why this exists: the vendor portal now requires an emailed one-time code after the password
 * (migration 068). The code goes to `users.email` — and the seeded `vendor-admin` (and any other
 * SYSTEM-tenant user) has none, so until this is run that account fails closed ("No email address
 * is set for this account") and cannot sign in. There is deliberately NO API or UI that edits a
 * vendor user's email: an address that anyone with portal access could change would let them
 * redirect the codes, which defeats the factor.
 *
 * Rules:
 *   - the account must belong to the SYSTEM tenant (never a pharmacy user);
 *   - the email must be valid and not already used by another account (users.email is globally
 *     unique, migration 027);
 *   - dry run unless --apply; the address is masked in all output and never taken from source.
 *
 * Confirm the mailbox belongs to the intended administrator BEFORE running with --apply.
 *
 * Usage (from apps/local-server):
 *   npm run set:vendor-email -- <username> <email>            # dry run
 *   npm run set:vendor-email -- <username> <email> --apply    # write
 */
import { config } from 'dotenv';
import { createDatabaseConnection } from '../src/infrastructure/database/connection.js';
import { maskEmail } from '../src/application/admin-otp.service.js';

config();

async function main(): Promise<void> {
  const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const apply = process.argv.includes('--apply');
  const [username, rawEmail] = args;

  if (!username || !rawEmail) {
    console.error('Usage: npm run set:vendor-email -- <username> <email> [--apply]');
    process.exit(1);
  }
  const email = rawEmail.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 255) {
    console.error('That is not a valid email address.');
    process.exit(1);
  }

  const { db, close } = createDatabaseConnection({
    host: process.env.DB_HOST ?? '127.0.0.1',
    port: parseInt(process.env.DB_PORT ?? '3306', 10),
    user: process.env.DB_USER ?? 'root',
    password: process.env.DB_PASSWORD ?? '',
    database: process.env.DB_NAME ?? 'pos_hospital',
  });

  try {
    const user = await db.get<{ id: string; username: string; email: string | null; is_system: number }>(
      `SELECT u.id, u.username, u.email, t.is_system_tenant AS is_system
         FROM users u
         JOIN shops s ON s.id = u.shop_id
         JOIN tenants t ON t.id = s.tenant_id
        WHERE u.username = ? AND t.is_system_tenant = 1`,
      username,
    );
    if (!user) {
      console.error('No SYSTEM-tenant user with that username. Nothing changed.');
      process.exit(1);
    }

    const taken = await db.get<{ id: string }>('SELECT id FROM users WHERE email = ? AND id <> ?', email, user.id);
    if (taken) {
      console.error('That email is already used by another account. Nothing changed.');
      process.exit(1);
    }

    console.log(`User:    ${user.username}`);
    console.log(`Current: ${user.email ? maskEmail(user.email) : '(none)'}`);
    console.log(`New:     ${maskEmail(email)}`);

    if (!apply) {
      console.log('\nDry run — nothing written. Re-run with --apply once you have confirmed the mailbox owner.');
      return;
    }

    await db.run('UPDATE users SET email = ?, updated_at = ? WHERE id = ?', email, new Date().toISOString(), user.id);
    console.log('\nUpdated. The next vendor-portal sign-in for this account will email its code here.');
  } finally {
    await close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
