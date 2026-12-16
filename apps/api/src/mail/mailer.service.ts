import { Injectable, Logger } from '@nestjs/common';
import nodemailer from 'nodemailer';
import { ProviderCredentialsService } from '../provider-credentials/provider-credentials.service.js';
import { loadMailTimeouts, type MailTimeouts } from './mail-timeouts.config.js';

export interface MailMessage {
  to: string;
  subject: string;
  html: string;
  text?: string;
}

export interface TransportSpec {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
}

export interface MailTestResult {
  sent: boolean;
  /** Remitente efectivamente usado (sólo en éxito). */
  from?: string;
  /** Motivo legible del fallo (sólo cuando sent=false). */
  reason?: string;
}

/** provider_code reservado para la configuración de email/SMTP por tenant (BYO-email). */
export const EMAIL_PROVIDER_CODE = 'email';

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}
function num(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}
function buildFrom(fromEmail: string, fromName: string): string {
  return fromName ? `"${fromName}" <${fromEmail}>` : fromEmail;
}

/** El texto con cada dirección de correo reemplazada: para loguear un error de SMTP sin datos personales. */
export function redactAddresses(text: string): string {
  return text.replace(/[^\s<>"'(),;:@]+@[^\s<>"'(),;:@]+/g, '<correo>');
}

/** Construye un TransportSpec desde una cuenta 'email' (config no-secreta + credenciales). null si incompleta. */
export function specFromAccount(
  config: Record<string, unknown>,
  credentials: Record<string, unknown>,
): TransportSpec | null {
  const host = str(config['host']);
  const user = str(credentials['user']);
  const pass = str(credentials['password'] ?? credentials['appPassword']);
  if (!host || !user || !pass) return null;
  const port = num(config['port']) ?? 587;
  const secure = typeof config['secure'] === 'boolean' ? config['secure'] : port === 465;
  const fromEmail = str(config['fromEmail']) || user;
  return { host, port, secure, user, pass, from: buildFrom(fromEmail, str(config['fromName'])) };
}

/** Construye el TransportSpec del SMTP por defecto del sistema desde el entorno. null si no configurado. */
export function specFromEnv(env: NodeJS.ProcessEnv): TransportSpec | null {
  const host = str(env['MAIL_HOST']);
  const user = str(env['MAIL_USER']);
  const pass = str(env['MAIL_PASS']);
  if (!host || !user || !pass) return null;
  const port = num(env['MAIL_PORT']) ?? 587;
  const secure = env['MAIL_SECURE'] === 'true' || port === 465;
  const fromEmail = str(env['MAIL_FROM']) || user;
  return { host, port, secure, user, pass, from: buildFrom(fromEmail, str(env['MAIL_FROM_NAME'])) };
}

/**
 * `failed`: el correo seguro no salió (no conectó, el servidor lo rechazó). `unknown`: se cortó la
 * espera con el mensaje ya en camino; el servidor pudo aceptarlo igual, así que reintentar puede
 * duplicarlo.
 */
export type DeliveryFailureOutcome = 'failed' | 'unknown';

export type DeliveryResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: string;
      readonly timedOut: boolean;
      readonly outcome: DeliveryFailureOutcome;
    };

/** Cómo terminó un envío por {@link MailerService.sendToTenantOutcome}. */
export type MailSendOutcome = 'sent' | 'failed' | 'unknown' | 'no-transport';

/** nodemailer marca con ETIMEDOUT sus tres plazos; el DNS vencido sólo lo dice en el mensaje. */
function isTimeout(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === 'ETIMEDOUT' || (err instanceof Error && /timed? ?out/i.test(err.message));
}

/**
 * Un plazo vencido en la fase DATA de nodemailer llega con el mensaje ya transmitido: el servidor
 * pudo haberlo aceptado sin que su 250 llegara.
 */
function failureOutcome(err: unknown): DeliveryFailureOutcome {
  const command = (err as { command?: unknown } | null)?.command;
  return isTimeout(err) && command === 'DATA' ? 'unknown' : 'failed';
}

/**
 * Crea el transporte y envía, con plazos acotados. Nunca lanza.
 *
 * Al vencer `sendTimeoutMs` se devuelve sin esperar más: nodemailer no deja cortar un envío en
 * curso, así que esa conexión sigue hasta que el servidor conteste, corte o calle
 * `socketTimeoutMs`. Lo que importa es que el flujo que avisa no quede tomado. No loguea: el error
 * de SMTP puede citar direcciones y el llamador decide cómo registrarlo.
 */
export async function deliverMail(
  spec: TransportSpec,
  msg: MailMessage,
  timeouts: MailTimeouts,
): Promise<DeliveryResult> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const transporter = nodemailer.createTransport({
      host: spec.host,
      port: spec.port,
      secure: spec.secure,
      auth: { user: spec.user, pass: spec.pass },
      connectionTimeout: timeouts.connectionTimeoutMs,
      // nodemailer espera el DNS 30 s por su cuenta: cuenta dentro del plazo de conexión.
      dnsTimeout: timeouts.connectionTimeoutMs,
      greetingTimeout: timeouts.greetingTimeoutMs,
      socketTimeout: timeouts.socketTimeoutMs,
    });
    const send = transporter
      .sendMail({
        from: spec.from,
        to: msg.to,
        subject: msg.subject,
        html: msg.html,
        text: msg.text,
      })
      .then(
        (): DeliveryResult => ({ ok: true }),
        (err: unknown): DeliveryResult => ({
          ok: false,
          reason: err instanceof Error ? err.message : String(err),
          timedOut: isTimeout(err),
          outcome: failureOutcome(err),
        }),
      );
    const deadline = new Promise<DeliveryResult>((resolve) => {
      timer = setTimeout(
        () =>
          resolve({
            ok: false,
            reason: `sin respuesta en ${timeouts.sendTimeoutMs} ms`,
            timedOut: true,
            // El envío sigue en curso: puede terminar entregándose después de esta respuesta.
            outcome: 'unknown',
          }),
        timeouts.sendTimeoutMs,
      );
    });
    return await Promise.race([send, deadline]);
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : String(err),
      timedOut: false,
      outcome: 'failed',
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Envío de correo multi-tenant con BYO-email. Resuelve la cuenta 'email' del propio tenant o de un
 * ancestro heredable (mismo mecanismo BYOC que los proveedores); si no hay ninguna, usa el SMTP por
 * defecto del sistema (env). Best-effort: nunca lanza — devuelve false si no pudo enviar, para que
 * una notificación fallida jamás rompa la operación de negocio (p.ej. el registro).
 */
@Injectable()
export class MailerService {
  private readonly logger = new Logger('MailerService');
  private readonly timeouts: MailTimeouts;

  constructor(private readonly creds: ProviderCredentialsService) {
    const config = loadMailTimeouts(process.env);
    for (const reason of config.invalidReasons) this.logger.warn(reason);
    this.timeouts = config.timeouts;
  }

  async sendToTenant(tenantId: string | null, msg: MailMessage): Promise<boolean> {
    return (await this.sendToTenantOutcome(tenantId, msg)) === 'sent';
  }

  /**
   * Como {@link sendToTenant}, pero distingue el fallo seguro (`failed`, `no-transport`) del
   * resultado desconocido (`unknown`): quien reintenta tiene que saber que el correo pudo salir.
   */
  async sendToTenantOutcome(tenantId: string | null, msg: MailMessage): Promise<MailSendOutcome> {
    const spec = await this.resolveSpec(tenantId);
    if (!spec) {
      // Sin el destinatario: un correo es dato personal y no va al log.
      this.logger.warn(
        `mail.send.skipped tenant=${tenantId ?? 'none'} reason=no_transport subject="${msg.subject}"`,
      );
      return 'no-transport';
    }
    const r = await deliverMail(spec, msg, this.timeouts);
    if (!r.ok) {
      // NUNCA loguear credenciales ni el destinatario; sólo el mensaje del error de transporte, sin
      // las direcciones que el servidor SMTP suele citar al rechazar un destinatario.
      const line = `tenant=${tenantId ?? 'none'} error=${JSON.stringify(redactAddresses(r.reason))}`;
      if (r.timedOut) {
        this.logger.warn(
          `mail.send.timed_out ${line} budgetMs=${this.timeouts.sendTimeoutMs} outcome=${r.outcome}`,
        );
      } else {
        this.logger.error(`mail.send.failed ${line}`);
      }
      return r.outcome;
    }
    return 'sent';
  }

  /**
   * Envía un correo de prueba al remitente que REALMENTE se usaría para este nodo (propio,
   * heredado o el del sistema). Devuelve detalle para diagnosticar la config SMTP del admin.
   */
  async sendTest(tenantId: string, to: string): Promise<MailTestResult> {
    const spec = await this.resolveSpec(tenantId);
    if (!spec) {
      return {
        sent: false,
        reason: 'No hay correo configurado para este nodo ni un correo del sistema por defecto.',
      };
    }
    const r = await deliverMail(
      spec,
      {
        to,
        subject: 'Correo de prueba · PlaneTour',
        html: '<p>Este es un <strong>correo de prueba</strong> de PlaneTour. Si lo recibiste, la configuración SMTP funciona correctamente.</p>',
        text: 'Correo de prueba de PlaneTour. Si lo recibiste, la configuración SMTP funciona correctamente.',
      },
      this.timeouts,
    );
    if (r.ok) return { sent: true, from: spec.from };
    return {
      sent: false,
      reason: r.timedOut
        ? `El servidor de correo no respondió a tiempo (${r.reason}). Revisa el servidor, el puerto y si usa SSL.`
        : `El envío falló: ${r.reason}`,
    };
  }

  /** Cuenta 'email' del tenant (propia/heredada) o, si no hay, el SMTP del sistema. */
  private async resolveSpec(tenantId: string | null): Promise<TransportSpec | null> {
    let spec: TransportSpec | null = null;
    if (tenantId) {
      try {
        const acc = await this.creds.resolve(tenantId, EMAIL_PROVIDER_CODE);
        spec = specFromAccount(acc.config, acc.credentials);
      } catch {
        // sin cuenta 'email' resoluble → se usa el default del sistema
      }
    }
    return spec ?? specFromEnv(process.env);
  }
}
