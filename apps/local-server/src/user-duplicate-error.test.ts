import { describe, expect, it } from 'vitest';
import { duplicateUserError } from './application/user-seats.service.js';

function dupEntry(key: string) {
  return Object.assign(new Error('dup'), {
    code: 'ER_DUP_ENTRY',
    sqlMessage: `Duplicate entry 'x' for key '${key}'`,
  });
}

describe('duplicateUserError', () => {
  it('names a taken email, in MySQL and MariaDB key formats', () => {
    for (const key of ['users.uq_users_email', 'uq_users_email']) {
      expect(duplicateUserError(dupEntry(key))?.message).toBe('This email address is already registered.');
    }
  });

  it('names a taken username', () => {
    expect(duplicateUserError(dupEntry('users.uq_users_shop_username'))?.message).toBe(
      'This username is already in use.',
    );
  });

  it('never relabels an unrelated duplicate or a non-duplicate error', () => {
    expect(duplicateUserError(dupEntry('users.PRIMARY'))).toBeNull();
    expect(duplicateUserError(new Error('boom'))).toBeNull();
    expect(duplicateUserError(undefined)).toBeNull();
  });
});
