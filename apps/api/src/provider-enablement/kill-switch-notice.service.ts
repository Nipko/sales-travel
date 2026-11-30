import { Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import { DatabaseService } from '../database/database.service.js';
import { InflightWorkRegistry } from '../lifecycle/inflight-work.registry.js';
import { escapeHtml } from '../mail/mail-text.js';
import { MailerService } from '../mail/mailer.service.js';

export interface KillSwitchNotice {
  readonly actorUserId: string;
  readonly providerCode: string;
  readonly level: 'all' | 'sales';
  readonly reason: string;
}

/**
 * QA-M-08 (founder, 2026-11-30): un superadmin SUPERVISADO puede encender el apagado de emergencia
 * de un proveedor sin aprobación —es un freno, y esperar a un pleno cuesta plata—, pero los plenos se
 * enteran en el momento: a cada superadmin pleno activo le llega un correo con quién, qué proveedor,
 * a qué nivel y por qué. Volver a prender el proveedor sí espera su aprobación.
 *
 * Best-effort y fuera de la respuesta, como los avisos de seguridad: el apagado ya quedó hecho y en
 * la auditoría; un SMTP caído no lo deshace. Nunca lanza, y el log no lleva correos.
 */
@Injectable()
export class KillSwitchNoticeService {
  private readonly logger = new Logger('KillSwitchNotice');

  constructor(
    private readonly db: DatabaseService,
    private readonly mailer: MailerService,
    private readonly work: InflightWorkRegistry,
  ) {}

  notify(notice: KillSwitchNotice): void {
    void this.work.track('kill-switch-notice', this.send(notice));
  }

  /** Cuántos avisos salieron. Nunca lanza. */
  async send(notice: KillSwitchNotice): Promise<number> {
    try {
      const { rows } = await sql<{ email: string; actor: boolean; actor_name: string | null }>`
        SELECT u.email::text AS email, false AS actor, NULL::text AS actor_name
        FROM memberships m
        JOIN tenants t ON t.id = m.tenant_id AND t.tenant_type = 'platform'
        JOIN users u ON u.id = m.user_id
        WHERE m.role = 'superadmin' AND m.status = 'active' AND u.status = 'active'
          AND NOT m.platform_supervised AND u.id <> ${notice.actorUserId}::uuid
        UNION ALL
        SELECT u.email::text, true, u.name FROM users u WHERE u.id = ${notice.actorUserId}::uuid
      `.execute(this.db.db);
      const actor = rows.find((r) => r.actor);
      const who = actor ? `${actor.actor_name ?? ''} (${actor.email})`.trim() : 'un superadmin';
      const nivel = notice.level === 'all' ? 'todo (búsqueda, venta y post-venta)' : 'la venta';
      const subject = `Apagado de emergencia de ${notice.providerCode}`;
      const text =
        `${who}, superadmin supervisado, apagó ${notice.providerCode} para toda la plataforma ` +
        `(${nivel}). Motivo: ${notice.reason}. Volver a prenderlo espera la aprobación de un ` +
        `superadmin pleno en Plataforma → Proveedores.`;
      const html = `<p>${escapeHtml(text)}</p>`;
      let sent = 0;
      for (const r of rows.filter((x) => !x.actor)) {
        if (await this.mailer.sendToTenant(null, { to: r.email, subject, html, text })) sent++;
      }
      return sent;
    } catch (err) {
      this.logger.error(
        `kill_switch.notice.failed provider=${notice.providerCode} error=${(err as Error).message}`,
      );
      return 0;
    }
  }
}
