import { escapeHtml } from '../mail/mail-text.js';
import type { MailMessage } from '../mail/mailer.service.js';
import { PQR_KIND_LABEL, type PqrKind } from './pqr.schemas.js';

/**
 * Los correos de una PQR. El de radicación va a la dirección que escribió un desconocido: lleva el
 * radicado y las fechas, y nunca lo que esa persona escribió (ni su nombre), para que el formulario
 * no sirva para mandarle a otro un mensaje con la firma de Planetour.
 */

type Mail = Required<Omit<MailMessage, 'to'>>;

export interface PqrMailConfig {
  /** El panel, para el enlace de consulta. */
  readonly webUrl: string;
  /** El buzón de PQR: recibe los avisos y los soportes de la persona. Sin él, no se nombra. */
  readonly contactEmail: string | null;
}

export function pqrMailConfig(env: NodeJS.ProcessEnv): PqrMailConfig {
  return {
    webUrl: (env['APP_WEB_URL'] ?? 'https://app.planetour.cloud').replace(/\/+$/, ''),
    contactEmail: env['PQR_CONTACT_EMAIL']?.trim() || null,
  };
}

/** "24 de diciembre de 2026, 3:05 p. m. (hora de Colombia)". */
export function pqrInstant(at: Date): string {
  const date = new Intl.DateTimeFormat('es-CO', {
    dateStyle: 'long',
    timeZone: 'America/Bogota',
  }).format(at);
  const time = new Intl.DateTimeFormat('es-CO', {
    timeStyle: 'short',
    timeZone: 'America/Bogota',
  }).format(at);
  return `${date}, ${time} (hora de Colombia)`;
}

export function pqrDay(isoDate: string): string {
  return new Intl.DateTimeFormat('es-CO', { dateStyle: 'long', timeZone: 'UTC' }).format(
    new Date(`${isoDate}T00:00:00Z`),
  );
}

function mail(subject: string, paragraphs: readonly string[]): Mail {
  const body = paragraphs
    .map(
      (p) =>
        `<p style="margin:0 0 16px;font-size:14px;line-height:1.5;color:#3f3f46">${escapeHtml(p).replace(/\n/g, '<br>')}</p>`,
    )
    .join('\n');
  return {
    subject,
    text: paragraphs.join('\n\n'),
    html: `<!doctype html>
<html lang="es"><body style="margin:0;background:#f4f4f5;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 0">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#fff;border-radius:12px">
        <tr><td style="padding:28px">
          <p style="margin:0 0 16px;font-size:16px;font-weight:600;color:#18181b">${escapeHtml(subject)}</p>
          ${body}
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`,
  };
}

interface FiledPqr {
  readonly radicado: string;
  readonly kind: PqrKind;
  readonly receivedAt: Date;
  readonly dueOn: string;
}

/** La constancia para quien radicó. */
export function pqrFiledMail(pqr: FiledPqr, config: PqrMailConfig): Mail {
  return mail(`Recibimos tu solicitud ${pqr.radicado}`, [
    `Número de radicado: ${pqr.radicado}\nTipo: ${PQR_KIND_LABEL[pqr.kind]}\nRecibida: ${pqrInstant(pqr.receivedAt)}`,
    `Te respondemos a más tardar el ${pqrDay(pqr.dueOn)}.`,
    `Consulta en qué va con el radicado y este correo en ${config.webUrl}/pqr/consulta`,
    ...(config.contactEmail
      ? [
          `Si tienes documentos que la soporten, envíalos a ${config.contactEmail} con el radicado en el asunto. No envíes números completos de tarjeta ni contraseñas.`,
        ]
      : []),
    'Si no hiciste esta solicitud, ignora este mensaje.',
  ]);
}

/** El aviso al buzón de Planetour, sin datos personales: quién y qué se leen en la consola. */
export function pqrNoticeMail(pqr: FiledPqr & { id: string }, config: PqrMailConfig): Mail {
  return mail(`Nueva PQR ${pqr.radicado}: responder antes del ${pqrDay(pqr.dueOn)}`, [
    `Tipo: ${PQR_KIND_LABEL[pqr.kind]}\nRecibida: ${pqrInstant(pqr.receivedAt)}\nPlazo: ${pqrDay(pqr.dueOn)}`,
    `Léela y respóndela en ${config.webUrl}/admin/plataforma/pqr/${pqr.id}`,
  ]);
}

export function pqrAnswerMail(radicado: string, body: string, config: PqrMailConfig): Mail {
  return mail(`Respuesta a tu solicitud ${radicado}`, [
    body,
    `También puedes leer esta respuesta en ${config.webUrl}/pqr/consulta con el radicado ${radicado} y este correo.`,
    'Si no estás de acuerdo, puedes acudir a la Superintendencia de Industria y Comercio: https://www.sic.gov.co',
  ]);
}
