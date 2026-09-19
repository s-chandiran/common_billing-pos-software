import { noopProvider } from './noop.js';
import { whatsappMetaCloud } from './whatsapp-meta-cloud.js';
import type { NotificationProvider, WhatsappConfig } from './types.js';

const REGISTRY: Record<string, Record<string, NotificationProvider>> = {
  whatsapp: { meta_cloud: whatsappMetaCloud },
};

export function getProvider(channel: string, providerId: string | null): NotificationProvider {
  if (!providerId) return noopProvider;
  return REGISTRY[channel]?.[providerId] ?? noopProvider;
}

export type NotifyMode = 'sandbox' | 'live';

/** Defaults to `sandbox`, so merging this feature sends nothing until an operator
 *  explicitly opts in with NOTIFY_MODE=live. */
export function notifyMode(): NotifyMode {
  return (process.env.NOTIFY_MODE ?? 'sandbox').trim().toLowerCase() === 'live'
    ? 'live'
    : 'sandbox';
}

export interface SendGate {
  send: boolean;
  reason?: string;
}

/**
 * Sandbox is a global kill switch that outranks a shop's `enabled` flag and the mere
 * presence of a credential. This is the bug the Hotel reference documents in its own
 * channels/index.js: a stray API key in the environment caused real sends even in
 * sandbox. Order matters — mode first, then the shop's own configuration.
 */
export function shouldSend(config: WhatsappConfig): SendGate {
  if (notifyMode() !== 'live') return { send: false, reason: 'sandbox_mode' };
  if (!config.enabled) return { send: false, reason: 'channel_disabled' };
  if (!config.provider) return { send: false, reason: 'no_provider' };
  return { send: true };
}

export { noopProvider };
export * from './types.js';
export { DEFAULT_GRAPH_VERSION, whatsappMetaCloud } from './whatsapp-meta-cloud.js';
