import { describe, expect, it } from 'vitest';
import { hasPermission } from './auth.service.js';

describe('hasPermission', () => {
  it('grants wildcard permission', () => {
    expect(hasPermission(['*'], 'settings.view')).toBe(true);
  });

  it('grants explicit permission', () => {
    expect(hasPermission(['sales.create', 'sales.view'], 'sales.create')).toBe(true);
  });

  it('denies missing permission', () => {
    expect(hasPermission(['sales.view'], 'sales.create')).toBe(false);
  });
});
