import { DomainError } from '../errors/domain-error.js';
import type {
  CreateCustomerInput,
  Customer,
  CustomersRepository,
  GenderCode,
  ListCustomersOptions,
  UpdateCustomerInput,
} from './customers.types.js';

const GENDER_CODES: readonly GenderCode[] = ['M', 'F', 'O'];

export interface CustomersServiceDeps {
  customersRepo: CustomersRepository;
  now?: () => Date;
  generateId?: () => string;
}

const MAX_AGE = 150;

/** Trims to null so an empty form field never lands in the DB as ''. */
function optionalText(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Phone is the duplicate key, so it is compared with all spacing and
 *  punctuation removed — "98765 43210" and "9876543210" are one customer. */
export function normalizePhone(phone: string | null | undefined): string | null {
  const trimmed = optionalText(phone);
  if (trimmed === null) return null;
  const digits = trimmed.replace(/[^\d+]/g, '');
  return digits.length > 0 ? digits : null;
}

function validateAge(age: number | null | undefined): number | null {
  if (age == null) return null;
  if (!Number.isInteger(age) || age < 0 || age > MAX_AGE) {
    throw new DomainError('VALIDATION_ERROR', `Age must be a whole number between 0 and ${MAX_AGE}`);
  }
  return age;
}

function validateGender(gender: GenderCode | null | undefined): GenderCode | null {
  if (gender == null) return null;
  if (!GENDER_CODES.includes(gender)) {
    throw new DomainError('VALIDATION_ERROR', `Gender must be one of ${GENDER_CODES.join(', ')}`);
  }
  return gender;
}

export class CustomersService {
  private readonly now: () => Date;
  private readonly generateId: () => string;

  constructor(private readonly deps: CustomersServiceDeps) {
    this.now = deps.now ?? (() => new Date());
    this.generateId = deps.generateId ?? (() => crypto.randomUUID());
  }

  async createCustomer(input: CreateCustomerInput): Promise<Customer> {
    const name = input.name.trim();
    if (!name) throw new DomainError('VALIDATION_ERROR', 'Customer name is required');

    const phone = normalizePhone(input.phone);
    if (!phone) throw new DomainError('VALIDATION_ERROR', 'Customer phone is required');

    const existing = await this.deps.customersRepo.findCustomerByPhone(input.shopId, phone);
    if (existing) {
      throw new DomainError('CONFLICT', `A customer with phone ${phone} already exists`);
    }

    const ts = this.now().toISOString();
    return this.deps.customersRepo.createCustomer({
      shopId: input.shopId,
      name,
      phone,
      email: optionalText(input.email)?.toLowerCase() ?? null,
      age: validateAge(input.age),
      address: optionalText(input.address),
      gender: validateGender(input.gender),
      refillOptIn: input.refillOptIn === true,
      id: this.generateId(),
      createdAt: ts,
      updatedAt: ts,
    });
  }

  listCustomers(shopId: string, options?: ListCustomersOptions): Promise<Customer[]> {
    return this.deps.customersRepo.listCustomers(shopId, options);
  }

  async getCustomer(shopId: string, id: string): Promise<Customer> {
    const customer = await this.deps.customersRepo.findCustomer(shopId, id);
    if (!customer) throw new DomainError('NOT_FOUND', 'Customer not found');
    return customer;
  }

  async updateCustomer(shopId: string, id: string, patch: UpdateCustomerInput): Promise<Customer> {
    const next: UpdateCustomerInput = {};

    if (patch.name !== undefined) {
      const name = patch.name.trim();
      if (!name) throw new DomainError('VALIDATION_ERROR', 'Customer name is required');
      next.name = name;
    }

    if (patch.phone !== undefined) {
      const phone = normalizePhone(patch.phone);
      if (phone) {
        const existing = await this.deps.customersRepo.findCustomerByPhone(shopId, phone);
        // Re-saving a customer without changing their phone must not collide
        // with their own row.
        if (existing && existing.id !== id) {
          throw new DomainError('CONFLICT', `A customer with phone ${phone} already exists`);
        }
      }
      next.phone = phone;
    }

    if (patch.email !== undefined) next.email = optionalText(patch.email)?.toLowerCase() ?? null;
    if (patch.age !== undefined) next.age = validateAge(patch.age);
    if (patch.address !== undefined) next.address = optionalText(patch.address);
    if (patch.gender !== undefined) next.gender = validateGender(patch.gender);
    if (patch.refillOptIn !== undefined) next.refillOptIn = patch.refillOptIn === true;
    if (patch.isActive !== undefined) {
      // Blocked while a store-credit balance is outstanding (docs/domain/customer-store-credit.md,
      // resolved) — keeps the customer visible/collectible until the shop's liability to them
      // is settled, rather than a liability quietly becoming unreachable.
      if (patch.isActive === false) {
        const current = await this.getCustomer(shopId, id);
        if (current.creditBalancePaise > 0) {
          throw new DomainError(
            'CONFLICT',
            'Cannot deactivate a customer with an outstanding store-credit balance',
          );
        }
      }
      next.isActive = patch.isActive;
    }

    const updated = await this.deps.customersRepo.updateCustomer(
      shopId,
      id,
      next,
      this.now().toISOString(),
    );
    if (!updated) throw new DomainError('NOT_FOUND', 'Customer not found');
    return updated;
  }

  /** Soft delete — see migration 021; sales.customer_id is ON DELETE RESTRICT. */
  deleteCustomer(shopId: string, id: string): Promise<Customer> {
    return this.updateCustomer(shopId, id, { isActive: false });
  }
}
