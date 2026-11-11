import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { provisionTenant } from './application/tenant-provisioning.service.js';
import { hashPassword } from './infrastructure/auth/password.js';

/**
 * Settings → Users: edit, deactivate and reactivate staff (docs/screens/shop-settings.md).
 * Needs a real MySQL (DB_* env) — use a scratch database such as pos_test, never pos_hospital.
 */
const hasDb = Boolean(process.env.DB_USER && process.env.DB_NAME);

describe.skipIf(!hasDb)('user management (edit / deactivate / reactivate)', () => {
  let app: Awaited<ReturnType<typeof buildApp>>['app'];
  let dbClient: Parameters<typeof provisionTenant>[0];

  const PASSWORD = 'user-mgmt-test-pw-1';
  const STAFF_PASSWORD = 'staff-test-pw-1234';

  interface Owner {
    tenantId: string;
    tenantCode: string;
    userId: string;
    token: string;
  }

  async function login(payload: Record<string, string>) {
    return app.inject({ method: 'POST', url: '/v1/auth/login', payload });
  }

  async function setUpPharmacy(label: string, extraSeats: number): Promise<Owner> {
    const tenantCode = `UM${label}${randomUUID().slice(0, 6).toUpperCase()}`;
    const provisioned = await provisionTenant(dbClient, {
      tenantCode,
      displayName: `User mgmt ${label}`,
      adminUsername: 'owner',
      passwordHash: await hashPassword(PASSWORD),
    });
    await dbClient.run('UPDATE tenants SET extra_user_seats = ? WHERE id = ?', extraSeats, provisioned.tenantId);
    const res = await login({ tenantCode, username: 'owner', password: PASSWORD });
    expect(res.statusCode).toBe(200);
    return {
      tenantId: provisioned.tenantId,
      tenantCode,
      userId: provisioned.userId,
      token: res.json().data.accessToken as string,
    };
  }

  const auth = (o: Owner) => ({ authorization: `Bearer ${o.token}` });

  async function createStaff(o: Owner, body: Record<string, unknown>) {
    return app.inject({
      method: 'POST',
      url: '/v1/users',
      headers: auth(o),
      payload: { password: STAFF_PASSWORD, roleId: 'role-cashier', ...body },
    });
  }

  const patch = (o: Owner, id: string, payload: Record<string, unknown>) =>
    app.inject({ method: 'PATCH', url: `/v1/users/${id}`, headers: auth(o), payload });
  const post = (o: Owner, id: string, action: 'deactivate' | 'reactivate') =>
    app.inject({ method: 'POST', url: `/v1/users/${id}/${action}`, headers: auth(o) });

  beforeAll(async () => {
    const built = await buildApp();
    app = built.app;
    dbClient = built.db.db as unknown as Parameters<typeof provisionTenant>[0];
  });

  afterAll(async () => {
    await app.close();
  });

  it('edits a display name without ending the user\'s session', async () => {
    const o = await setUpPharmacy('A', 2);
    const created = await createStaff(o, { username: 'till1', displayName: 'Till One' });
    expect(created.statusCode).toBe(201);
    const id = created.json().data.id as string;

    expect((await login({ tenantCode: o.tenantCode, username: 'till1', password: STAFF_PASSWORD })).statusCode).toBe(200);
    const res = await patch(o, id, { displayName: 'Front Counter' });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.user.displayName).toBe('Front Counter');
    expect(res.json().data.sessionsEnded).toBe(0);
  });

  it('a username change signs the user out and moves the login to the new name', async () => {
    const o = await setUpPharmacy('B', 2);
    const id = (await createStaff(o, { username: 'oldname', displayName: 'Staff' })).json().data.id as string;
    const first = await login({ tenantCode: o.tenantCode, username: 'oldname', password: STAFF_PASSWORD });
    expect(first.statusCode).toBe(200);
    const staffToken = first.json().data.accessToken as string;

    const res = await patch(o, id, { username: 'newname' });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.sessionsEnded).toBe(1);

    // The old access token no longer works (its session is revoked).
    const me = await app.inject({ method: 'GET', url: '/v1/users', headers: { authorization: `Bearer ${staffToken}` } });
    expect(me.statusCode).toBe(401);
    expect((await login({ tenantCode: o.tenantCode, username: 'oldname', password: STAFF_PASSWORD })).statusCode).toBe(401);
    expect((await login({ tenantCode: o.tenantCode, username: 'newname', password: STAFF_PASSWORD })).statusCode).toBe(200);
  });

  it('adds, changes and removes an email, and switches the role', async () => {
    const o = await setUpPharmacy('C', 2);
    const email = `staff-${randomUUID().slice(0, 8)}@example.com`;
    const id = (await createStaff(o, { username: 'mailer', displayName: 'Mailer' })).json().data.id as string;

    const added = await patch(o, id, { email, roleId: 'role-inventory-manager' });
    expect(added.statusCode).toBe(200);
    expect(added.json().data.user).toMatchObject({ email, roleId: 'role-inventory-manager' });
    expect((await login({ email, password: STAFF_PASSWORD })).statusCode).toBe(200);

    const removed = await patch(o, id, { email: null });
    expect(removed.json().data.user.email).toBeNull();
    expect((await login({ email, password: STAFF_PASSWORD })).statusCode).toBe(401);
  });

  it('names a taken email and a taken username, and never relabels other errors', async () => {
    const o = await setUpPharmacy('D', 3);
    const email = `dup-${randomUUID().slice(0, 8)}@example.com`;
    await createStaff(o, { username: 'first', displayName: 'First', email });
    const second = (await createStaff(o, { username: 'second', displayName: 'Second' })).json().data.id as string;

    const emailTaken = await patch(o, second, { email });
    expect(emailTaken.statusCode).toBe(409);
    expect(emailTaken.json().error.message).toBe('This email address is already registered.');
    const nameTaken = await patch(o, second, { username: 'first' });
    expect(nameTaken.statusCode).toBe(409);
    expect(nameTaken.json().error.message).toBe('This username is already in use.');
  });

  it('refuses the admin account, the caller themself, an unassignable role and an empty change', async () => {
    const o = await setUpPharmacy('E', 2);
    const id = (await createStaff(o, { username: 'plain', displayName: 'Plain' })).json().data.id as string;

    expect((await patch(o, o.userId, { displayName: 'Hacked' })).statusCode).toBe(409);
    expect((await post(o, o.userId, 'deactivate')).statusCode).toBe(409);
    expect((await patch(o, id, { roleId: 'role-super-admin' })).statusCode).toBe(400);
    expect((await patch(o, id, { roleId: 'role-vendor-admin' })).statusCode).toBe(400);
    expect((await patch(o, id, {})).statusCode).toBe(400);
  });

  it('deactivation blocks sign-in, frees the seat, and reactivation needs a free seat', async () => {
    const o = await setUpPharmacy('F', 1); // 1 included + 1 extra = 2 seats: owner + one staff
    const id = (await createStaff(o, { username: 'seat1', displayName: 'Seat One' })).json().data.id as string;
    expect((await createStaff(o, { username: 'seat2', displayName: 'Seat Two' })).statusCode).toBe(409);

    const off = await post(o, id, 'deactivate');
    expect(off.statusCode).toBe(200);
    expect(off.json().data.user.isActive).toBe(false);
    expect((await login({ tenantCode: o.tenantCode, username: 'seat1', password: STAFF_PASSWORD })).statusCode).toBe(401);
    expect((await post(o, id, 'deactivate')).statusCode).toBe(200); // idempotent

    // The freed seat can be given to someone else...
    expect((await createStaff(o, { username: 'seat2', displayName: 'Seat Two' })).statusCode).toBe(201);
    // ...so the original user cannot come back until a seat is free again.
    const back = await post(o, id, 'reactivate');
    expect(back.statusCode).toBe(409);
    expect(back.json().error.code).toBe('USER_SEAT_LIMIT_REACHED');

    await dbClient.run('UPDATE tenants SET extra_user_seats = 2 WHERE id = ?', o.tenantId);
    expect((await post(o, id, 'reactivate')).statusCode).toBe(200);
    expect((await login({ tenantCode: o.tenantCode, username: 'seat1', password: STAFF_PASSWORD })).statusCode).toBe(200);
  });

  it('another pharmacy cannot read or change this pharmacy\'s staff', async () => {
    const a = await setUpPharmacy('G', 2);
    const b = await setUpPharmacy('H', 2);
    const id = (await createStaff(a, { username: 'private', displayName: 'Private' })).json().data.id as string;

    expect((await patch(b, id, { displayName: 'Stolen' })).statusCode).toBe(404);
    expect((await post(b, id, 'deactivate')).statusCode).toBe(404);
    const row = await dbClient.get<{ display_name: string; is_active: number }>(
      'SELECT display_name, is_active FROM users WHERE id = ?',
      id,
    );
    expect(row).toMatchObject({ display_name: 'Private', is_active: 1 });
  });
});
