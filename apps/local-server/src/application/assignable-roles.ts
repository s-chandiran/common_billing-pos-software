/** Roles that may be handed out when creating an additional login for a pharmacy — from
 *  either the vendor-admin portal (tenant-admin-ops.service.ts) or the pharmacy's own
 *  self-service Users screen (user-seats.service.ts). Deliberately excludes
 *  role-super-admin (each pharmacy's own full-access admin — created only once, by
 *  provisionTenant()) and role-vendor-admin (the cross-tenant role). Accepting any roleId
 *  that merely exists in `roles` would let either path mint an unexpectedly privileged
 *  pharmacy account if the DB ever grows more roles later. Both callers must import this
 *  single constant rather than keep their own copy — the guarantee only holds if it can't
 *  drift between the two paths. */
export const ASSIGNABLE_SHOP_ROLE_IDS = new Set(['role-cashier', 'role-inventory-manager']);
