import type { FastifyInstance } from 'fastify';
import { CustomersService } from '@retail-pos/domain-core';
import {
  createCustomerSchema,
  customerSearchSchema,
  updateCustomerSchema,
} from '@retail-pos/shared-validation';
import type { DatabaseConnection } from '../infrastructure/database/connection.js';
import { writeAuditLog } from '../infrastructure/database/audit-log.js';
import { listRefillCandidates } from '../application/refill-reminders.service.js';
import { getShopSettings } from '../application/settings.service.js';
import { isSessionRevoked } from '../infrastructure/database/repositories/auth.repository.js';
import { MysqlCustomersRepository } from '../infrastructure/database/repositories/customers.repository.js';
import { SqlTenantRepository } from '../infrastructure/database/repositories/tenant.repository.js';
import { createTokenSigner } from '../infrastructure/auth/token-signer.js';
import {
  authorize,
  createProtectedPreHandlers,
  requireShopId,
} from '../shared/middleware/auth.middleware.js';

// Writes are gated on `customers.create` rather than a `customers.update`
// permission because no such code exists: seed.ts inserts permissions only
// when the roles table is empty, so a newly added code would never reach an
// existing database's CASHIER role. See docs/screens/customers.md § Known gaps.
const CAN_WRITE = 'customers.create';
const CAN_VIEW = 'customers.view';

export async function registerCustomersRoutes(
  app: FastifyInstance,
  db: DatabaseConnection,
  jwtSecret: string,
  licenseEnforcementDisabled = false,
): Promise<void> {
  const customersRepo = new MysqlCustomersRepository(db.db);
  const customersService = new CustomersService({ customersRepo });

  const tokenSigner = createTokenSigner(jwtSecret);
  const protectedPreHandlers = createProtectedPreHandlers(
    (token) => tokenSigner.verifyAccessToken(token),
    (sessionId) => isSessionRevoked(db.db, sessionId),
    new SqlTenantRepository(db.db),
    licenseEnforcementDisabled,
  );

  const shopId = requireShopId;

  app.get(
    '/v1/customers',
    { preHandler: [...protectedPreHandlers, authorize(CAN_VIEW)] },
    async (request, reply) => {
      const query = customerSearchSchema.parse(request.query);
      const customers = await customersService.listCustomers(shopId(request), {
        ...(query.q ? { q: query.q } : {}),
        ...(query.limit ? { limit: query.limit } : {}),
        ...(query.includeInactive ? { includeInactive: query.includeInactive } : {}),
      });
      reply.send({ success: true, data: customers, requestId: request.id });
    },
  );

  // Manual refill reminders (click-to-chat). Registered BEFORE '/v1/customers/:id' so the static
  // segment is never captured as an id. Needs only consent + a valid phone: it does not depend on
  // `refill_enabled` or on Cloud API credentials, because nothing is sent by the server.
  app.get(
    '/v1/customers/refill-reminders',
    { preHandler: [...protectedPreHandlers, authorize(CAN_VIEW)] },
    async (request, reply) => {
      const currentShopId = shopId(request);
      const [items, shop] = await Promise.all([
        listRefillCandidates(db.db, currentShopId),
        getShopSettings(db.db, currentShopId),
      ]);
      reply.send({
        success: true,
        data: { shopName: shop?.name ?? '', items },
        requestId: request.id,
      });
    },
  );

  // The POS cannot know whether staff pressed Send inside WhatsApp, so this records that the link
  // was OPENED, never that a message was sent. No phone number or message text is stored.
  app.post(
    '/v1/customers/:id/refill-reminders/manual',
    { preHandler: [...protectedPreHandlers, authorize(CAN_VIEW)] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const currentShopId = shopId(request);
      // 404s on a foreign or missing customer.
      await customersService.getCustomer(currentShopId, id);
      await writeAuditLog(db.db, {
        shopId: currentShopId,
        userId: request.auth?.sub ?? null,
        action: 'REFILL_REMINDER_MANUAL_OPENED',
        entityType: 'customer',
        entityId: id,
        metadata: { customerId: id },
      });
      reply.send({ success: true, data: { recorded: true }, requestId: request.id });
    },
  );

  app.get(
    '/v1/customers/:id',
    { preHandler: [...protectedPreHandlers, authorize(CAN_VIEW)] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const customer = await customersService.getCustomer(shopId(request), id);
      reply.send({ success: true, data: customer, requestId: request.id });
    },
  );

  app.get(
    '/v1/customers/:id/credit-ledger',
    { preHandler: [...protectedPreHandlers, authorize(CAN_VIEW)] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const { page, pageSize } = request.query as { page?: string; pageSize?: string };
      // 404s on a foreign/missing customer before touching the ledger table.
      await customersService.getCustomer(shopId(request), id);
      const result = await customersRepo.listCreditLedger(shopId(request), id, {
        page: page ? Number(page) : 1,
        pageSize: pageSize ? Number(pageSize) : 20,
      });
      reply.send({ success: true, data: result, requestId: request.id });
    },
  );

  app.get(
    '/v1/customers/:id/loyalty-ledger',
    { preHandler: [...protectedPreHandlers, authorize(CAN_VIEW)] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const { page, pageSize } = request.query as { page?: string; pageSize?: string };
      // 404s on a foreign/missing customer before touching the ledger table.
      await customersService.getCustomer(shopId(request), id);
      const result = await customersRepo.listLoyaltyLedger(shopId(request), id, {
        page: page ? Number(page) : 1,
        pageSize: pageSize ? Number(pageSize) : 20,
      });
      reply.send({ success: true, data: result, requestId: request.id });
    },
  );

  app.post(
    '/v1/customers',
    { preHandler: [...protectedPreHandlers, authorize(CAN_WRITE)] },
    async (request, reply) => {
      const body = createCustomerSchema.parse(request.body);
      const customer = await customersService.createCustomer({
        shopId: shopId(request),
        name: body.name,
        phone: body.phone,
        email: body.email ?? null,
        age: body.age ?? null,
        address: body.address ?? null,
        gender: body.gender ?? null,
        refillOptIn: body.refillOptIn === true,
      });
      reply.status(201).send({ success: true, data: customer, requestId: request.id });
    },
  );

  app.patch(
    '/v1/customers/:id',
    { preHandler: [...protectedPreHandlers, authorize(CAN_WRITE)] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const body = updateCustomerSchema.parse(request.body);

      const patch: Parameters<typeof customersService.updateCustomer>[2] = {};
      if (body.name !== undefined) patch.name = body.name;
      if (body.phone !== undefined) patch.phone = body.phone;
      if (body.email !== undefined) patch.email = body.email;
      if (body.age !== undefined) patch.age = body.age;
      if (body.address !== undefined) patch.address = body.address;
      if (body.gender !== undefined) patch.gender = body.gender;
      if (body.refillOptIn !== undefined) patch.refillOptIn = body.refillOptIn;
      if (body.isActive !== undefined) patch.isActive = body.isActive;

      const customer = await customersService.updateCustomer(shopId(request), id, patch);
      reply.send({ success: true, data: customer, requestId: request.id });
    },
  );

  // Soft delete only — sales.customer_id is ON DELETE RESTRICT, so a billed
  // customer could never be hard-deleted. See migration 021.
  app.delete(
    '/v1/customers/:id',
    { preHandler: [...protectedPreHandlers, authorize(CAN_WRITE)] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const customer = await customersService.deleteCustomer(shopId(request), id);
      reply.send({ success: true, data: customer, requestId: request.id });
    },
  );
}
