import { createHash } from 'node:crypto';
import type { CreateReturnInput, CreateSaleInput, VoidSaleInput } from '@retail-pos/shared-validation';

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(obj[key])}`).join(',')}}`;
}

function hashJson(value: unknown): string {
  return createHash('sha256').update(stableStringify(value)).digest('hex');
}

export function hashSaleRequest(body: CreateSaleInput): string {
  return hashJson(body);
}

export function hashReturnRequest(body: CreateReturnInput): string {
  return hashJson(body);
}

export function hashVoidRequest(body: VoidSaleInput): string {
  return hashJson(body);
}
