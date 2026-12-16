import { ConflictException, Injectable } from '@nestjs/common';
import { sql, type Transaction, type UpdateObject } from 'kysely';
import { AuditService } from '../audit/audit.service.js';
import { DatabaseService } from '../database/database.service.js';
import { type DB } from '../database/database.types.js';
import { currentContext } from '../request-context/request-context.js';
import { blindIndex, decryptPii, encryptPii } from './pii-cipher.js';

/** Cuántos clientes trae el listado si no se pide otro número, y el máximo que se acepta. */
export const CUSTOMERS_LIST_DEFAULT_LIMIT = 100;
export const CUSTOMERS_LIST_MAX_LIMIT = 1000;

const PG_UNIQUE_VIOLATION = '23505';
const UNIQUE_DOCUMENT_INDEX = 'idx_customers_unique_document';

/** Etapas en las que una oportunidad ya terminó: el resto es trabajo en curso con el cliente. */
const CLOSED_OPPORTUNITY_STAGES = ['POST_TRAVEL_COMPLETED', 'CLOSED_LOST'] as const;
/** Reservas que todavía se están moviendo: borrar al cliente las dejaría sin su ficha. */
const OPEN_ORDER_STATUSES = ['pending', 'confirmed'] as const;

function isDuplicateDocument(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const { code, constraint } = err as { code?: unknown; constraint?: unknown };
  return (
    code === PG_UNIQUE_VIOLATION &&
    (constraint === undefined || constraint === UNIQUE_DOCUMENT_INDEX)
  );
}

/** Mismo documento (tipo + número) que otro cliente de la agencia: lo frena el índice único de 0034. */
export class CustomerDocumentConflictError extends ConflictException {
  constructor() {
    super({
      error: 'Conflict',
      message:
        'Ya existe un cliente con ese tipo y número de documento en esta agencia. Búscalo en Clientes.',
      reason: 'CUSTOMER_DOCUMENT_TAKEN',
    });
  }
}

/** El cliente tiene trabajo en curso: borrarlo se llevaría en cascada oportunidades y reservas. */
export class CustomerInUseError extends ConflictException {
  constructor(openOpportunities: number, openOrders: number) {
    const parts: string[] = [];
    if (openOpportunities > 0)
      parts.push(
        openOpportunities === 1
          ? '1 oportunidad abierta'
          : `${String(openOpportunities)} oportunidades abiertas`,
      );
    if (openOrders > 0)
      parts.push(
        openOrders === 1 ? '1 reserva en curso' : `${String(openOrders)} reservas en curso`,
      );
    super({
      error: 'Conflict',
      message: `No se puede eliminar el cliente: tiene ${parts.join(' y ')}. Ciérralas antes de eliminarlo.`,
      reason: 'CUSTOMER_IN_USE',
    });
  }
}

interface CustomerDeleteCounts {
  opportunities: string | number;
  open_opportunities: string | number;
  open_orders: string | number;
  interactions: string | number;
  tasks: string | number;
  passengers: string | number;
  documents: string | number;
}

interface RawCustomer {
  document_number: string | null;
  document_number_enc: Buffer | null;
  document_number_hash: string | null;
  [k: string]: unknown;
}

/** Descifra el documento (o usa el plano legacy) y quita las columnas internas enc/hash. */
function toCustomerRow(raw: RawCustomer): CustomerRow {
  let documentNumber = '';
  if (raw.document_number_enc) {
    try {
      documentNumber = decryptPii(raw.document_number_enc);
    } catch {
      documentNumber = '';
    }
  } else {
    documentNumber = raw.document_number ?? '';
  }
  const { document_number_enc, document_number_hash, ...rest } = raw;
  void document_number_enc;
  void document_number_hash;
  return { ...rest, document_number: documentNumber } as unknown as CustomerRow;
}

export interface CreateCustomerDto {
  customerType?: 'person' | 'company';
  firstName: string;
  lastName: string;
  address?: string | null;
  city?: string | null;
  countryCode?: string | null;
  email?: string | null;
  phone?: string | null;
  documentType: string;
  documentNumber: string;
  documentIssuingCountry: string;
  birthdate?: string | Date | null;
  gender?: string | null;
  nationality?: string | null;
  passportExpiry?: string | Date | null;
  preferences?: unknown;
}

export interface UpdateCustomerDto {
  customerType?: 'person' | 'company';
  address?: string | null;
  city?: string | null;
  countryCode?: string | null;
  firstName?: string;
  lastName?: string;
  email?: string | null;
  phone?: string | null;
  documentType?: string;
  documentNumber?: string;
  documentIssuingCountry?: string;
  birthdate?: string | Date | null;
  gender?: string | null;
  nationality?: string | null;
  passportExpiry?: string | Date | null;
  preferences?: unknown;
}

export interface CustomerRow {
  id: string;
  tenant_id: string;
  first_name: string;
  last_name: string;
  email: string | null;
  phone: string | null;
  document_type: string;
  document_number: string;
  document_issuing_country: string;
  birthdate: Date | null;
  gender: string | null;
  nationality: string | null;
  customer_type: 'person' | 'company';
  address: string | null;
  city: string | null;
  country_code: string | null;
  passport_expiry: Date | null;
  preferences: unknown;
  created_at: Date;
  updated_at: Date;
}

@Injectable()
export class CustomersService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  async create(tenantId: string, dto: CreateCustomerDto): Promise<CustomerRow> {
    try {
      return await this.insert(tenantId, dto);
    } catch (err) {
      if (isDuplicateDocument(err)) throw new CustomerDocumentConflictError();
      throw err;
    }
  }

  private async insert(tenantId: string, dto: CreateCustomerDto): Promise<CustomerRow> {
    return this.db.withTenant(tenantId, async (trx) => {
      const row = await trx
        .insertInto('customers')
        .values({
          tenant_id: tenantId,
          first_name: dto.firstName,
          last_name: dto.lastName,
          email: dto.email ?? null,
          phone: dto.phone ?? null,
          document_type: dto.documentType,
          // PII cifrada: el documento va en _enc, su blind index en _hash; sin plano.
          document_number: null,
          document_number_enc: encryptPii(dto.documentNumber),
          document_number_hash: blindIndex(dto.documentNumber),
          document_issuing_country: dto.documentIssuingCountry,
          birthdate: dto.birthdate ? new Date(dto.birthdate) : null,
          gender: dto.gender ?? null,
          nationality: dto.nationality ?? null,
          customer_type: dto.customerType ?? 'person',
          address: dto.address ?? null,
          city: dto.city ?? null,
          country_code: dto.countryCode ?? null,
          passport_expiry: dto.passportExpiry ? new Date(dto.passportExpiry) : null,
          preferences: dto.preferences ? JSON.stringify(dto.preferences) : '{}',
        })
        .returningAll()
        .executeTakeFirstOrThrow();

      return toCustomerRow(row);
    });
  }

  /**
   * Los más nuevos primero, hasta `limit`: cada fila descifra su documento, y sin tope una agencia
   * grande descifraba toda su cartera en cada apertura de Clientes.
   */
  async findAll(
    tenantId: string,
    limit: number = CUSTOMERS_LIST_DEFAULT_LIMIT,
  ): Promise<CustomerRow[]> {
    const capped = Math.min(CUSTOMERS_LIST_MAX_LIMIT, Math.max(1, Math.trunc(limit) || 1));
    return this.db.withTenant(tenantId, async (trx) => {
      const rows = await trx
        .selectFrom('customers')
        .selectAll()
        .orderBy('created_at', 'desc')
        .limit(capped)
        .execute();
      return rows.map((r) => toCustomerRow(r));
    });
  }

  /**
   * Clientes registrados que coinciden con `q`: por nombre o email (contiene, sin mayúsculas), o por
   * número de documento EXACTO —el documento va cifrado y sólo se puede buscar por su índice ciego—.
   */
  async search(tenantId: string, q: string, limit: number): Promise<CustomerRow[]> {
    // Los comodines de ILIKE que escriba el vendedor se buscan literales.
    const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    const hash = blindIndex(q);
    return this.db.withTenant(tenantId, async (trx) => {
      const rows = await trx
        .selectFrom('customers')
        .selectAll()
        .where((eb) =>
          eb.or([
            eb('document_number_hash', '=', hash),
            eb(sql<string>`first_name || ' ' || last_name`, 'ilike', like),
            eb('email', 'ilike', like),
          ]),
        )
        .orderBy('updated_at', 'desc')
        .limit(limit)
        .execute();
      return rows.map((r) => toCustomerRow(r));
    });
  }

  /**
   * Alta o actualización por documento (tipo + número) dentro del tenant: lo usa la reserva para
   * guardar en Clientes al pasajero o al facturador que el vendedor escribió. Si ya existe, se
   * actualizan sólo los campos que llegan con valor (no se borra nada que el CRM ya tenía).
   */
  async upsertByDocument(
    tenantId: string,
    dto: CreateCustomerDto,
  ): Promise<{ customer: CustomerRow; created: boolean }> {
    const hash = blindIndex(dto.documentNumber);
    const lookup = () =>
      this.db.withTenant(tenantId, (trx) =>
        trx
          .selectFrom('customers')
          .select('id')
          .where('document_type', '=', dto.documentType)
          .where('document_number_hash', '=', hash)
          .orderBy('updated_at', 'desc')
          .executeTakeFirst(),
      );
    let existing = await lookup();
    if (!existing) {
      try {
        return { customer: await this.insert(tenantId, dto), created: true };
      } catch (err) {
        // Dos reservas que guardan al mismo pasajero a la vez: la otra lo creó entre la búsqueda y
        // el alta. El índice único lo frena y se sigue por la actualización.
        if (!isDuplicateDocument(err)) throw err;
        existing = await lookup();
        if (!existing) throw new CustomerDocumentConflictError();
      }
    }
    const patch: UpdateCustomerDto = {};
    for (const [k, v] of Object.entries(dto)) {
      if (v !== undefined && v !== null && v !== '') (patch as Record<string, unknown>)[k] = v;
    }
    const updated = await this.update(tenantId, existing.id, patch);
    if (!updated) throw new CustomerDocumentConflictError();
    return { customer: updated, created: false };
  }

  async findById(tenantId: string, id: string): Promise<CustomerRow | undefined> {
    return this.db.withTenant(tenantId, async (trx) => {
      const row = await trx
        .selectFrom('customers')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirst();
      return row ? toCustomerRow(row) : undefined;
    });
  }

  async update(
    tenantId: string,
    id: string,
    dto: UpdateCustomerDto,
  ): Promise<CustomerRow | undefined> {
    try {
      return await this.applyUpdate(tenantId, id, dto);
    } catch (err) {
      if (isDuplicateDocument(err)) throw new CustomerDocumentConflictError();
      throw err;
    }
  }

  private async applyUpdate(
    tenantId: string,
    id: string,
    dto: UpdateCustomerDto,
  ): Promise<CustomerRow | undefined> {
    const actorUserId = currentContext()?.userId ?? null;
    return this.db.withTenant(tenantId, async (trx) => {
      const updateData: UpdateObject<DB, 'customers'> = {};
      if (dto.firstName !== undefined) updateData.first_name = dto.firstName;
      if (dto.lastName !== undefined) updateData.last_name = dto.lastName;
      if (dto.email !== undefined) updateData.email = dto.email;
      if (dto.phone !== undefined) updateData.phone = dto.phone;
      if (dto.documentType !== undefined) updateData.document_type = dto.documentType;
      if (dto.documentNumber !== undefined) {
        updateData.document_number = null;
        updateData.document_number_enc = encryptPii(dto.documentNumber);
        updateData.document_number_hash = blindIndex(dto.documentNumber);
      }
      if (dto.documentIssuingCountry !== undefined)
        updateData.document_issuing_country = dto.documentIssuingCountry;
      if (dto.birthdate !== undefined)
        updateData.birthdate = dto.birthdate ? new Date(dto.birthdate) : null;
      if (dto.customerType !== undefined) updateData.customer_type = dto.customerType;
      if (dto.address !== undefined) updateData.address = dto.address;
      if (dto.city !== undefined) updateData.city = dto.city;
      if (dto.countryCode !== undefined) updateData.country_code = dto.countryCode;
      if (dto.gender !== undefined) updateData.gender = dto.gender;
      if (dto.nationality !== undefined) updateData.nationality = dto.nationality;
      if (dto.passportExpiry !== undefined)
        updateData.passport_expiry = dto.passportExpiry ? new Date(dto.passportExpiry) : null;
      if (dto.preferences !== undefined) updateData.preferences = JSON.stringify(dto.preferences);

      const row = await trx
        .updateTable('customers')
        .set(updateData)
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirst();
      if (!row) return undefined;
      // Qué campos cambiaron, nunca sus valores: el documento y los datos de contacto son PII.
      const fields = Object.keys(updateData).filter(
        (k) => k !== 'document_number_enc' && k !== 'document_number_hash',
      );
      await this.audit.emitWithin(trx, {
        eventType: 'customer.updated',
        tenantId,
        actorUserId,
        aggregateType: 'customer',
        aggregateId: id,
        payload: { fields, documentChanged: dto.documentNumber !== undefined },
      });
      return toCustomerRow(row);
    });
  }

  /**
   * Borra el cliente y, en cascada (FK de 0024 y 0034), sus oportunidades, interacciones,
   * acompañantes, documentos y tareas. Con trabajo en curso no se borra: 409 con el motivo.
   *
   * Corre con el usuario en el contexto: la RLS de oportunidades y tareas es por vendedor, y sin él
   * los conteos (y la comprobación de lo abierto) verían sólo lo no asignado.
   */
  async remove(tenantId: string, id: string): Promise<boolean> {
    const actorUserId = currentContext()?.userId;
    return this.db.withRequestContext({ userId: actorUserId, tenantId }, async (trx) => {
      const found = await trx
        .selectFrom('customers')
        .select('id')
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (!found) return false;
      const counts = await this.deleteCounts(trx, id);
      const openOpportunities = Number(counts.open_opportunities);
      const openOrders = Number(counts.open_orders);
      if (openOpportunities > 0 || openOrders > 0)
        throw new CustomerInUseError(openOpportunities, openOrders);

      const result = await trx.deleteFrom('customers').where('id', '=', id).executeTakeFirst();
      if (Number(result.numDeletedRows) === 0) return false;
      // En la misma transacción: si el rastro no se escribe, el cliente no se borra.
      await this.audit.emitWithin(trx, {
        eventType: 'customer.deleted',
        tenantId,
        actorUserId: actorUserId ?? null,
        aggregateType: 'customer',
        aggregateId: id,
        payload: {
          cascade: {
            opportunities: Number(counts.opportunities),
            interactions: Number(counts.interactions),
            tasks: Number(counts.tasks),
            passengers: Number(counts.passengers),
            documents: Number(counts.documents),
          },
        },
      });
      return true;
    });
  }

  private async deleteCounts(trx: Transaction<DB>, id: string): Promise<CustomerDeleteCounts> {
    const closedStages = sql.join(CLOSED_OPPORTUNITY_STAGES.map((s) => sql`${s}`));
    const openStatuses = sql.join(OPEN_ORDER_STATUSES.map((s) => sql`${s}`));
    const { rows } = await sql<CustomerDeleteCounts>`
      SELECT
        (SELECT count(*) FROM crm_opportunities WHERE customer_id = ${id}::uuid) AS opportunities,
        (SELECT count(*) FROM crm_opportunities
          WHERE customer_id = ${id}::uuid AND stage NOT IN (${closedStages})) AS open_opportunities,
        (SELECT count(DISTINCT o.id) FROM crm_opportunities op
           JOIN orders o ON o.id = op.order_id
          WHERE op.customer_id = ${id}::uuid AND o.status IN (${openStatuses})) AS open_orders,
        (SELECT count(*) FROM crm_interactions WHERE customer_id = ${id}::uuid) AS interactions,
        (SELECT count(*) FROM crm_tasks WHERE customer_id = ${id}::uuid) AS tasks,
        (SELECT count(*) FROM customer_passengers WHERE customer_id = ${id}::uuid) AS passengers,
        (SELECT count(*) FROM customer_documents_vault WHERE customer_id = ${id}::uuid) AS documents
    `.execute(trx);
    const row = rows[0];
    if (row === undefined) throw new Error('Postgres no devolvió los conteos del cliente');
    return row;
  }
}
