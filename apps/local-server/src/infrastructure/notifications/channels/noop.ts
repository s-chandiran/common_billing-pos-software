import type { NotificationProvider, SendResult, VerifyResult, WhatsappConfig } from './types.js';

/** Returned by getProvider() for an unknown channel/provider pair, so a bad
 *  `whatsapp.provider` value settles the outbox row as `skipped` rather than
 *  throwing an unhandled TypeError inside the dispatcher loop. */
export const noopProvider: NotificationProvider = {
  id: 'noop',
  channel: 'none',
  verify(_config: WhatsappConfig): VerifyResult {
    return { ok: false, detail: 'No provider is registered for this channel.' };
  },
  async uploadPdf(): Promise<string> {
    throw new Error('noop provider cannot upload media');
  },
  async send(): Promise<SendResult> {
    throw new Error('noop provider cannot send');
  },
};
