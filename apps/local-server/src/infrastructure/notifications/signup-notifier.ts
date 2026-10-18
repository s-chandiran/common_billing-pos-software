import type { FastifyBaseLogger } from 'fastify';
import type { PlatformWhatsappConfig } from '../../config/index.js';
import { classifySmtpError, sendSmtpMail, type SmtpAccount } from '../email/smtp.js';
import { whatsappMetaCloud, type WhatsappConfig } from './channels/index.js';

export type SignupChannel = 'email' | 'phone';
export type NotificationChannel = 'email' | 'whatsapp';
export type NotificationEvent = 'signup_otp' | 'welcome';

export interface GateDecision {
  send: boolean;
  /** Why nothing is sent, for logs and the vendor-admin test result. */
  reason?: string;
}

/** Decides whether a message really leaves the server. `event: null` is a vendor-admin test
 *  message: every channel-level check still applies, only the per-event toggle is skipped. The
 *  real implementation lives in platform-notification-settings.service.ts. */
export type NotificationGate = (
  channel: NotificationChannel,
  event: NotificationEvent | null,
) => Promise<GateDecision>;

export interface WelcomeInput {
  ownerName: string;
  /** The admin's login identifier — the verified signup email, since the owner account logs in
   *  with email + password, not a separately-chosen username. The password is never part of any
   *  message — the app only has its hash. */
  loginEmail: string;
  pharmacyName: string;
  tenantCode: string;
  email: string;
  /** E.164. */
  phone: string;
}

/** Sends the pre-tenant signup messages. Implementations never throw to the caller for a
 *  delivery problem the user cannot fix — see createSignupNotifier(). */
export interface SignupNotifier {
  /** Resolves true only when the provider accepted the message (acceptance, not proof of
   *  arrival); false when the gate is closed or delivery failed. Never throws. */
  sendCode(channel: SignupChannel, target: string, code: string): Promise<boolean>;
  sendWelcome(input: WelcomeInput): Promise<void>;
  /** Vendor-admin "send test". Goes through the same gate and provider path as production. */
  sendTest(channel: NotificationChannel, target: string): Promise<GateDecision>;
}

export interface ProviderConfigs {
  mail: SmtpAccount | null;
  whatsapp: PlatformWhatsappConfig | null;
}

export const SIGNUP_CODE_TTL_MINUTES = 10;

/** One name for every signup message. The WhatsApp wording itself lives in the Meta template,
 *  which must read: "{{1}} is your SRP Web Solutions code. It expires in 10 minutes. ..." */
export const SIGNUP_BRAND = 'SRP Web Solutions';

/** The code a test message carries. Not a secret — it is never stored or accepted anywhere. */
const TEST_CODE = '123456';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function whatsappConfigFor(platform: PlatformWhatsappConfig, template: string): WhatsappConfig {
  return {
    enabled: true,
    provider: 'meta_cloud',
    phone_number_id: platform.phoneNumberId,
    access_token: platform.accessToken,
    template_name: template,
    template_lang: platform.templateLang,
    attach_pdf: false,
    graph_version: platform.graphVersion,
  };
}

/**
 * Platform-level sender: its own SMTP account and WhatsApp number from the environment,
 * because at signup there is no shop whose `app_settings` could supply them.
 *
 * Every send first asks the injected gate (NOTIFY_MODE env → channel enabled → channel mode →
 * event toggle → credentials configured). Anything that fails means the message is NOT sent and,
 * for a verification code, the code is written to the server log instead so signup can still be
 * completed in development. Everything defaults to disabled, so that is the out-of-the-box
 * behaviour. Credentials never pass through the gate or the database.
 *
 * Failures are logged, never thrown: the welcome message must never fail a signup that already
 * committed, and a delivery problem is not something the person at the form can fix.
 */
export function createSignupNotifier(
  deps: {
    /** Resolved per send, so a credential saved in the vendor portal applies without a restart.
     *  Database config wins when complete, else the environment (see
     *  platform-notification-credentials.service.ts). */
    providers: () => Promise<ProviderConfigs>;
    gate: NotificationGate;
    /** Write an undelivered code to the log (development only). Never true in production. */
    logCodes?: boolean;
  },
  log: FastifyBaseLogger,
): SignupNotifier {
  async function deliverEmailCode(mail: SmtpAccount | null, target: string, code: string): Promise<void> {
    if (!mail) throw new Error('platform email is not configured');
    await sendSmtpMail(mail, {
      to: target,
      subject: `${code} is your ${SIGNUP_BRAND} code`,
      text: `${code} is your ${SIGNUP_BRAND} code.\nIt expires in ${SIGNUP_CODE_TTL_MINUTES} minutes.\n\nIf you did not ask for this, ignore this message — nobody can use it without your phone.`,
      html: `<p><strong style="font-size:20px;letter-spacing:2px">${code}</strong> is your ${SIGNUP_BRAND} code.<br>It expires in ${SIGNUP_CODE_TTL_MINUTES} minutes.</p><p>If you did not ask for this, ignore this message — nobody can use it without your phone.</p>`,
    });
  }

  async function deliverWhatsappCode(
    whatsapp: PlatformWhatsappConfig | null,
    target: string,
    code: string,
  ): Promise<void> {
    if (!whatsapp) throw new Error('platform WhatsApp is not configured');
    await whatsappMetaCloud.send(
      {
        to: target,
        mediaId: null,
        filename: '',
        bodyParams: [code],
        ...(whatsapp.otpButton ? { urlButtonParam: code } : {}),
      },
      whatsappConfigFor(whatsapp, whatsapp.otpTemplate),
    );
  }

  function describeFailure(channel: NotificationChannel, mail: SmtpAccount | null, error: unknown): string {
    if (channel === 'email' && mail) return classifySmtpError(error, mail.password).message;
    return error instanceof Error ? error.message : String(error);
  }

  return {
    async sendCode(channel, target, code) {
      const notifyChannel: NotificationChannel = channel === 'email' ? 'email' : 'whatsapp';
      const decision = await deps.gate(notifyChannel, 'signup_otp');
      if (!decision.send) {
        if (deps.logCodes) {
          log.info(
            { channel: notifyChannel, target, code, reason: decision.reason },
            'SIGNUP OTP not sent — logged instead',
          );
        } else {
          log.warn({ channel: notifyChannel, reason: decision.reason }, 'SIGNUP OTP not sent — gate closed');
        }
        return false;
      }
      const providers = await deps.providers();
      try {
        if (notifyChannel === 'email') await deliverEmailCode(providers.mail, target, code);
        else await deliverWhatsappCode(providers.whatsapp, target, code);
        return true;
      } catch (error) {
        // describeFailure() redacts the SMTP password; the code itself is never logged here.
        log.error(
          { channel: notifyChannel, detail: describeFailure(notifyChannel, providers.mail, error) },
          'Signup verification code delivery failed',
        );
        return false;
      }
    },

    async sendWelcome(input) {
      const name = escapeHtml(input.pharmacyName);
      const code = escapeHtml(input.tenantCode);
      const providers = await deps.providers();

      const emailDecision = await deps.gate('email', 'welcome');
      if (!emailDecision.send) {
        log.info(
          { channel: 'email', tenantCode: input.tenantCode, reason: emailDecision.reason },
          'SIGNUP WELCOME not sent — logged instead',
        );
      } else if (providers.mail) {
        try {
          await sendSmtpMail(providers.mail, {
            to: input.email,
            subject: `Welcome to ${SIGNUP_BRAND} — your Pharmacy Code is ${input.tenantCode}`,
            text: `Hi ${input.ownerName},\n\n${input.pharmacyName} is ready.\n\nSign in with this email (${input.loginEmail}) and the password you created when you signed up. We never email your password.\n\nPharmacy Code: ${input.tenantCode} (for support reference only — not needed to sign in).\n`,
            html: `<p>Hi ${escapeHtml(input.ownerName)},</p><p><strong>${name}</strong> is ready.</p><p>Sign in with this email (<strong>${escapeHtml(input.loginEmail)}</strong>) and the password you created when you signed up. We never email your password.</p><p>Pharmacy Code: <strong style="font-size:20px;letter-spacing:2px">${code}</strong> <em>(for support reference only — not needed to sign in)</em></p>`,
          });
        } catch (error) {
          log.error(
            { channel: 'email', detail: describeFailure('email', providers.mail, error) },
            'Signup welcome email failed',
          );
        }
      }

      const whatsapp = providers.whatsapp;
      if (!whatsapp?.welcomeTemplate) return;
      const waDecision = await deps.gate('whatsapp', 'welcome');
      if (!waDecision.send) {
        log.info(
          { channel: 'whatsapp', tenantCode: input.tenantCode, reason: waDecision.reason },
          'SIGNUP WELCOME not sent — logged instead',
        );
        return;
      }
      try {
        await whatsappMetaCloud.send(
          { to: input.phone, mediaId: null, filename: '', bodyParams: [input.pharmacyName, input.tenantCode] },
          whatsappConfigFor(whatsapp, whatsapp.welcomeTemplate),
        );
      } catch (error) {
        log.error(
          { channel: 'whatsapp', detail: describeFailure('whatsapp', providers.mail, error) },
          'Signup welcome WhatsApp failed',
        );
      }
    },

    async sendTest(channel, target) {
      const decision = await deps.gate(channel, null);
      if (!decision.send) {
        log.info({ channel, reason: decision.reason }, 'Notification test not sent — gate closed');
        return decision;
      }
      const providers = await deps.providers();
      try {
        if (channel === 'email') await deliverEmailCode(providers.mail, target, TEST_CODE);
        else await deliverWhatsappCode(providers.whatsapp, target, TEST_CODE);
        return { send: true };
      } catch (error) {
        const detail = describeFailure(channel, providers.mail, error);
        log.error({ channel, detail }, 'Notification test delivery failed');
        return { send: false, reason: `delivery_failed: ${detail}` };
      }
    },
  };
}
