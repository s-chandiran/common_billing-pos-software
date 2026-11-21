import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { normalizePhone } from './infrastructure/notifications/phone.js';
import * as secretBox from './infrastructure/security/secret-box.js';
import { notifyMode, shouldSend } from './infrastructure/notifications/channels/index.js';
import { whatsappMetaCloud } from './infrastructure/notifications/channels/whatsapp-meta-cloud.js';
import type { WhatsappConfig } from './infrastructure/notifications/channels/types.js';

const KEY_A = 'a'.repeat(64);
const KEY_B = 'b'.repeat(64);

function config(overrides: Partial<WhatsappConfig> = {}): WhatsappConfig {
  return {
    enabled: true,
    provider: 'meta_cloud',
    phone_number_id: '1234567890',
    access_token: 'token-value-long-enough',
    template_name: 'invoice_generated',
    template_lang: 'en',
    attach_pdf: true,
    graph_version: 'v26.0',
    ...overrides,
  };
}

describe('normalizePhone', () => {
  it('accepts a bare 10-digit Indian number', () => {
    expect(normalizePhone('9876543210')).toBe('+919876543210');
  });

  it('accepts an already-qualified number unchanged', () => {
    expect(normalizePhone('+919876543210')).toBe('+919876543210');
  });

  it('accepts a country code without a plus', () => {
    expect(normalizePhone('91 9876543210')).toBe('+919876543210');
  });

  it('strips dashes, spaces and parentheses', () => {
    expect(normalizePhone('+91-98765-43210')).toBe('+919876543210');
    expect(normalizePhone('(+91) 98765 43210')).toBe('+919876543210');
  });

  it('treats a 00 prefix as an international dialling prefix', () => {
    expect(normalizePhone('009876543210')).toBe('+9876543210');
  });

  it('rejects anything containing letters rather than stripping them', () => {
    expect(normalizePhone('abc9876543210')).toBeNull();
  });

  it('rejects numbers that are too short or too long for E.164', () => {
    expect(normalizePhone('123')).toBeNull();
    expect(normalizePhone('1234567890123456')).toBeNull();
  });

  it('rejects empty, blank and absent input', () => {
    expect(normalizePhone('')).toBeNull();
    expect(normalizePhone('   ')).toBeNull();
    expect(normalizePhone(null)).toBeNull();
    expect(normalizePhone(undefined)).toBeNull();
  });
});

describe('secretBox', () => {
  const original = process.env.SETTINGS_ENCRYPTION_KEY;

  afterEach(() => {
    if (original === undefined) delete process.env.SETTINGS_ENCRYPTION_KEY;
    else process.env.SETTINGS_ENCRYPTION_KEY = original;
  });

  it('round-trips a secret under the same AAD', () => {
    process.env.SETTINGS_ENCRYPTION_KEY = KEY_A;
    const aad = secretBox.aadFor('shop-a', 'whatsapp', 'whatsapp.access_token');
    const sealed = secretBox.encrypt('super-secret-token', aad);
    expect(secretBox.decrypt(sealed, aad)).toBe('super-secret-token');
  });

  it('refuses to decrypt a ciphertext moved to another shop (AAD binding)', () => {
    // This is the cross-tenant guarantee: copying Pharmacy A's encrypted row into
    // Pharmacy B's row at the database level must NOT yield A's token.
    process.env.SETTINGS_ENCRYPTION_KEY = KEY_A;
    const sealed = secretBox.encrypt(
      'pharmacy-a-token',
      secretBox.aadFor('shop-a', 'whatsapp', 'whatsapp.access_token'),
    );
    const asShopB = secretBox.decrypt(
      sealed,
      secretBox.aadFor('shop-b', 'whatsapp', 'whatsapp.access_token'),
    );
    expect(asShopB).toBeNull();
  });

  it('refuses to decrypt under a different key, without throwing', () => {
    process.env.SETTINGS_ENCRYPTION_KEY = KEY_A;
    const aad = secretBox.aadFor('shop-a', 'whatsapp', 'whatsapp.access_token');
    const sealed = secretBox.encrypt('token', aad);
    process.env.SETTINGS_ENCRYPTION_KEY = KEY_B;
    expect(secretBox.decrypt(sealed, aad)).toBeNull();
  });

  it('reports not-configured and refuses to encrypt when the key is absent', () => {
    delete process.env.SETTINGS_ENCRYPTION_KEY;
    expect(secretBox.isConfigured()).toBe(false);
    expect(() =>
      secretBox.encrypt('x', secretBox.aadFor('shop-a', 'whatsapp', 'whatsapp.access_token')),
    ).toThrow(/not configured/i);
  });

  it('accepts an absent key at startup but rejects a malformed one', () => {
    delete process.env.SETTINGS_ENCRYPTION_KEY;
    expect(() => secretBox.assertEncryptionKeyValid()).not.toThrow();

    process.env.SETTINGS_ENCRYPTION_KEY = 'not-hex';
    expect(() => secretBox.assertEncryptionKeyValid()).toThrow(/64 hex/);

    process.env.SETTINGS_ENCRYPTION_KEY = 'ab'.repeat(16); // 32 chars = 16 bytes
    expect(() => secretBox.assertEncryptionKeyValid()).toThrow(/64 hex/);

    process.env.SETTINGS_ENCRYPTION_KEY = KEY_A;
    expect(() => secretBox.assertEncryptionKeyValid()).not.toThrow();
  });

  it('never exposes more than the last four characters as a hint', () => {
    expect(secretBox.hintFor('short')).toBeNull();
    expect(secretBox.hintFor('a-token-long-enough-1234')).toBe('••••1234');
  });
});

describe('send gate', () => {
  const original = process.env.NOTIFY_MODE;

  beforeEach(() => {
    delete process.env.NOTIFY_MODE;
  });

  afterEach(() => {
    if (original === undefined) delete process.env.NOTIFY_MODE;
    else process.env.NOTIFY_MODE = original;
  });

  it('defaults to sandbox, which outranks an enabled channel with credentials', () => {
    expect(notifyMode()).toBe('sandbox');
    expect(shouldSend(config())).toEqual({ send: false, reason: 'sandbox_mode' });
  });

  it('blocks a disabled channel in live mode', () => {
    process.env.NOTIFY_MODE = 'live';
    expect(shouldSend(config({ enabled: false }))).toEqual({
      send: false,
      reason: 'channel_disabled',
    });
  });

  it('sends only when live and enabled with a provider', () => {
    process.env.NOTIFY_MODE = 'live';
    expect(shouldSend(config())).toEqual({ send: true });
    expect(shouldSend(config({ provider: null }))).toEqual({ send: false, reason: 'no_provider' });
  });
});

describe('whatsappMetaCloud.verify', () => {
  it('requires both credentials and a template name', () => {
    expect(whatsappMetaCloud.verify(config()).ok).toBe(true);
    expect(whatsappMetaCloud.verify(config({ access_token: null })).ok).toBe(false);
    expect(whatsappMetaCloud.verify(config({ phone_number_id: null })).ok).toBe(false);
    expect(whatsappMetaCloud.verify(config({ template_name: null })).ok).toBe(false);
  });

  it('names the missing field so an operator can act on it', () => {
    expect(whatsappMetaCloud.verify(config({ template_name: null })).detail).toMatch(
      /template_name/,
    );
  });
});

describe('whatsapp classify + shop-name fallback', () => {
  it('retries Meta throttling codes even when Meta returns HTTP 400', async () => {
    const { classify } = await import('./infrastructure/notifications/channels/whatsapp-meta-cloud.js');
    for (const code of [130429, 131056, 131048]) {
      expect((classify(400, { error: { code, message: 'x' } }) as { retryable?: boolean }).retryable).toBe(true);
    }
    expect((classify(400, { error: { code: 132001, message: 'x' } }) as { retryable?: boolean }).retryable).not.toBe(true);
    expect((classify(503, {}) as { retryable?: boolean }).retryable).toBe(true);
  });

  it('never sends a blank shop name as {{1}}', async () => {
    const { templateShopName } = await import('./infrastructure/notifications/channels/whatsapp-meta-cloud.js');
    expect(templateShopName('')).toBe('Pharmacy');
    expect(templateShopName('   ')).toBe('Pharmacy');
    expect(templateShopName(null)).toBe('Pharmacy');
    expect(templateShopName(' Banu Pharmacy ')).toBe('Banu Pharmacy');
  });
});

describe('invoice template parameters', () => {
  const values = {
    shopName: 'Banu Pharmacy',
    invoiceNumber: 'INV-20261119-001',
    totalPaise: 22482,
    savingsPaise: 22624,
  };

  it('bill_number format: shop, bill number, total', async () => {
    const { invoiceTemplateParams } = await import('./infrastructure/notifications/channels/whatsapp-meta-cloud.js');
    expect(invoiceTemplateParams('bill_number', values)).toEqual([
      'Banu Pharmacy',
      'INV-20261119-001',
      '₹224.82',
    ]);
  });

  it('savings format: amount saved, shop, total', async () => {
    const { invoiceTemplateParams } = await import('./infrastructure/notifications/channels/whatsapp-meta-cloud.js');
    expect(invoiceTemplateParams('savings', values)).toEqual(['₹226.24', 'Banu Pharmacy', '₹224.82']);
  });

  it('never sends a negative saving (bill above MRP total)', async () => {
    const { invoiceTemplateParams } = await import('./infrastructure/notifications/channels/whatsapp-meta-cloud.js');
    expect(invoiceTemplateParams('savings', { ...values, savingsPaise: -500 })[0]).toBe('₹0.00');
  });

  it('treats an unset or unknown format as bill_number', async () => {
    const { invoiceMessageFormat } = await import('./infrastructure/notifications/channels/whatsapp-meta-cloud.js');
    expect(invoiceMessageFormat(null)).toBe('bill_number');
    expect(invoiceMessageFormat('other')).toBe('bill_number');
    expect(invoiceMessageFormat('savings')).toBe('savings');
  });
});
