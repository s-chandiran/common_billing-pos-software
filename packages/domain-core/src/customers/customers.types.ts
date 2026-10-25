/** M/F/O — see migration 025_customers_gender.sql. */
export type GenderCode = 'M' | 'F' | 'O';

export interface Customer {
  id: string;
  shopId: string;
  name: string;
  phone: string | null;
  email: string | null;
  age: number | null;
  address: string | null;
  gender: GenderCode | null;
  isActive: boolean;
  /** Running store-credit balance owed to the customer (docs/domain/customer-store-credit.md).
   *  Never negative; earned by a STORE_CREDIT return, spent at a later checkout. */
  creditBalancePaise: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateCustomerInput {
  shopId: string;
  name: string;
  phone?: string | null;
  email?: string | null;
  age?: number | null;
  address?: string | null;
  gender?: GenderCode | null;
}

export interface UpdateCustomerInput {
  name?: string;
  phone?: string | null;
  email?: string | null;
  age?: number | null;
  address?: string | null;
  gender?: GenderCode | null;
  isActive?: boolean;
}

export interface ListCustomersOptions {
  /** Free-text match across name, phone and email. */
  q?: string;
  limit?: number;
  /** Soft-deleted customers are excluded unless this is set. */
  includeInactive?: boolean;
}

export interface CustomersRepository {
  createCustomer(
    input: CreateCustomerInput & { id: string; createdAt: string; updatedAt: string },
  ): Promise<Customer>;
  listCustomers(shopId: string, options?: ListCustomersOptions): Promise<Customer[]>;
  findCustomer(shopId: string, id: string): Promise<Customer | null>;
  /** Active customers only — used for the duplicate-phone check. */
  findCustomerByPhone(shopId: string, phone: string): Promise<Customer | null>;
  updateCustomer(
    shopId: string,
    id: string,
    patch: UpdateCustomerInput,
    updatedAt: string,
  ): Promise<Customer | null>;
}
