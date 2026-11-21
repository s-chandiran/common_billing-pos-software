import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { DbClient } from './infrastructure/database/connection.js';
import {
  applyStatusEvent,
  errorHint,
  parseStatusEvents,
  recordAccepted,
  verifySignature,
} from './application/whatsapp-delivery-status.service.js';

const SECRET = 'test-app-secret';

function sign(body: Buffer, secret = SECRET): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

function metaBody(statuses: unknown[], phoneNumberId = '1305783799295774'): unknown {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'waba',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '917904688398', phone_number_id: phoneNumberId },
              statuses,
            },
          },
        ],
      },
    ],
  };
}

function fakeDb(changes = 1) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const db = {
    async run(sql: string, ...params: unknown[]) {
      calls.push({ sql, params });
      return { insertId: 0, changes };
    },
  } as unknown as DbClient;
  return { db, calls };
}

describe('verifySignature', () => {
  const body = Buffer.from('{"entry":[]}');

  it('accepts Meta\'s HMAC-SHA256 of the raw body', () => {
    expect(verifySignature(body, sign(body), SECRET)).toBe(true);
  });

  it('rejects a signature made with another shop\'s secret', () => {
    expect(verifySignature(body, sign(body, 'other-secret'), SECRET)).toBe(false);
  });

  it('rejects a body changed after signing', () => {
    expect(verifySignature(Buffer.from('{"entry":[1]}'), sign(body), SECRET)).toBe(false);
  });

  it('rejects a missing, malformed or truncated header', () => {
    expect(verifySignature(body, undefined, SECRET)).toBe(false);
    expect(verifySignature(body, 'md5=abc', SECRET)).toBe(false);
    expect(verifySignature(body, sign(body).slice(0, 20), SECRET)).toBe(false);
  });
});

describe('parseStatusEvents', () => {
  it('reads a failed status with its error', () => {
    const events = parseStatusEvents(
      metaBody([
        {
          id: 'wamid.ABC',
          status: 'failed',
          timestamp: '1763700000',
          recipient_id: '918056788953',
          errors: [{ code: 131042, title: 'Business eligibility payment issue' }],
        },
      ]),
    );
    expect(events).toEqual([
      {
        phoneNumberId: '1305783799295774',
        messageId: 'wamid.ABC',
        status: 'failed',
        statusAt: new Date(1763700000 * 1000).toISOString(),
        errorCode: 131042,
        errorTitle: 'Business eligibility payment issue',
      },
    ]);
  });

  it('skips unknown statuses, inbound messages and junk without throwing', () => {
    expect(parseStatusEvents(metaBody([{ id: 'x', status: 'deleted' }]))).toEqual([]);
    expect(parseStatusEvents({ entry: [{ changes: [{ value: { messages: [{}] } }] }] })).toEqual([]);
    expect(parseStatusEvents(null)).toEqual([]);
    expect(parseStatusEvents('text')).toEqual([]);
  });
});

describe('applyStatusEvent', () => {
  const base = {
    phoneNumberId: '1',
    messageId: 'wamid.ABC',
    statusAt: null,
    errorCode: null,
    errorTitle: null,
  };

  it('is scoped to the shop and the message', async () => {
    const { db, calls } = fakeDb();
    await applyStatusEvent(db, 'shop-a', { ...base, status: 'delivered' });
    expect(calls[0]!.sql).toMatch(/WHERE shop_id = \? AND provider_message_id = \?/);
    expect(calls[0]!.params).toContain('shop-a');
    expect(calls[0]!.params).toContain('wamid.ABC');
  });

  it('never moves backwards: "sent" may only replace "accepted"', async () => {
    const { db, calls } = fakeDb();
    await applyStatusEvent(db, 'shop-a', { ...base, status: 'sent' });
    expect(calls[0]!.params.slice(-1)).toEqual(['accepted']);
  });

  it('"failed" never replaces delivered or read', async () => {
    const { db, calls } = fakeDb();
    await applyStatusEvent(db, 'shop-a', {
      ...base,
      status: 'failed',
      errorCode: 131042,
      errorTitle: 'x',
    });
    expect(calls[0]!.params.slice(-2)).toEqual(['accepted', 'sent']);
    expect(calls[0]!.params).toContain(131042);
  });

  it('drops a stale error when a later success arrives', async () => {
    const { db, calls } = fakeDb();
    await applyStatusEvent(db, 'shop-a', { ...base, status: 'read', errorCode: 1, errorTitle: 'x' });
    // status, status_at, error_code, error_title ...
    expect(calls[0]!.params.slice(0, 4)).toEqual(['read', null, null, null]);
  });

  it('reports whether a row changed', async () => {
    expect(await applyStatusEvent(fakeDb(0).db, 'shop-a', { ...base, status: 'read' })).toBe(false);
  });
});

describe('recordAccepted', () => {
  it('writes nothing when Meta returned no message id', async () => {
    const { db, calls } = fakeDb();
    await recordAccepted(db, {
      shopId: 'shop-a',
      providerMessageId: null,
      source: 'test',
      outboxId: null,
      recipient: '+918056788953',
    });
    expect(calls).toHaveLength(0);
  });
});

describe('errorHint', () => {
  it('explains the billing failure in plain words', () => {
    expect(errorHint(131042)).toMatch(/payment method/i);
    expect(errorHint(999999)).toBeNull();
    expect(errorHint(null)).toBeNull();
  });
});
