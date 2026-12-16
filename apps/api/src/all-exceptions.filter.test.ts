import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Logger,
  UnauthorizedException,
  type ArgumentsHost,
} from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { voseoIn } from './__fixtures__/voseo.js';
import { AllExceptionsFilter } from './all-exceptions.filter.js';
import { ZodValidationPipe } from './zod/zod-validation.pipe.js';
import { BreakerRejectionError } from './search/circuit-breaker.service.js';
import {
  HotelOfferNotInSearchError,
  HotelSearchContextExpiredError,
} from './hotels/hotel-search-context.store.js';
import { HotelBookRepricedError } from './hotels/hotel-booking-errors.js';

/**
 * Qué cuerpo recibe el navegador de una excepción HTTP nuestra.
 *
 * Lo que este archivo fija es el motivo máquina (`reason`): la web decide "Volver a buscar" o
 * "Reintentar" con él y no con el texto. Hasta PR-4.5 el filtro lo descartaba y los errores del
 * contexto de búsqueda de hoteles, que lo declaran, llegaban sin él.
 */

interface Respuesta {
  host: ArgumentsHost;
  status: ReturnType<typeof vi.fn>;
  json: ReturnType<typeof vi.fn>;
}

function respuesta(): Respuesta {
  const json = vi.fn();
  const status = vi.fn(() => ({ json }));
  const host = {
    switchToHttp: () => ({
      getResponse: () => ({ status }),
      getRequest: () => ({ method: 'POST', url: '/hotels/prebook' }),
    }),
  } as unknown as ArgumentsHost;
  return { host, status, json };
}

function cuerpo(r: Respuesta): Record<string, unknown> {
  return r.json.mock.calls[0]?.[0] as Record<string, unknown>;
}

beforeEach(() => {
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('AllExceptionsFilter — motivo máquina', () => {
  it.each([
    [
      'búsqueda vencida',
      new HotelSearchContextExpiredError(),
      HttpStatus.CONFLICT,
      'SEARCH_CONTEXT_EXPIRED',
    ],
    [
      'tarifa fuera de la búsqueda',
      new HotelOfferNotInSearchError(),
      HttpStatus.BAD_REQUEST,
      'OFFER_NOT_IN_SEARCH',
    ],
  ])('%s → `reason` en el cuerpo, con el mensaje de negocio', (_caso, err, estado, motivo) => {
    const r = respuesta();

    new AllExceptionsFilter().catch(err, r.host);

    expect(r.status).toHaveBeenCalledWith(estado);
    expect(cuerpo(r)).toEqual({
      statusCode: estado,
      error: estado === HttpStatus.CONFLICT ? 'Conflict' : 'Bad Request',
      message: err.message,
      reason: motivo,
    });
  });

  it('el motivo también puede venir en el cuerpo de la excepción', () => {
    const r = respuesta();

    new AllExceptionsFilter().catch(
      new ConflictException({
        message: 'Ya hay una orden con esa clave.',
        reason: 'DUPLICATE_REQUEST',
      }),
      r.host,
    );

    expect(cuerpo(r)['reason']).toBe('DUPLICATE_REQUEST');
  });

  it.each([
    ['texto libre', 'el proveedor dijo: tarjeta 4111 rechazada'],
    ['minúsculas con guiones', 'kill-switch'],
    ['demasiado largo', `A${'B'.repeat(64)}`],
    ['no es texto', 42],
  ])('un `reason` que no es un código cerrado (%s) no sale', (_caso, motivo) => {
    const r = respuesta();
    const err = new BadRequestException('Pedido inválido.');
    Object.assign(err, { reason: motivo });

    new AllExceptionsFilter().catch(err, r.host);

    expect(cuerpo(r)).not.toHaveProperty('reason');
  });

  it('el rechazo del breaker conserva su 503 y su mensaje; su motivo interno no es un código de la web', () => {
    const r = respuesta();

    new AllExceptionsFilter().catch(
      new BreakerRejectionError(
        'tbo-hotels',
        'kill-switch',
        'El proveedor tbo-hotels está temporalmente deshabilitado.',
      ),
      r.host,
    );

    expect(cuerpo(r)).toEqual({
      statusCode: HttpStatus.SERVICE_UNAVAILABLE,
      error: 'Service Unavailable',
      message: 'El proveedor tbo-hotels está temporalmente deshabilitado.',
    });
  });

  it('sin motivo, el cuerpo es el de siempre', () => {
    const r = respuesta();

    new AllExceptionsFilter().catch(new BadRequestException('Pedido inválido.'), r.host);

    expect(cuerpo(r)).toEqual({
      statusCode: HttpStatus.BAD_REQUEST,
      error: 'Bad Request',
      message: 'Pedido inválido.',
    });
  });

  it('una regla de la jerarquía violada en la base sale como 409 con motivo, no como 500', () => {
    const r = respuesta();
    const err = Object.assign(new Error('sólo la plataforma puede ser raíz: tenant 7970ade5'), {
      code: 'STH01',
      constraint: 'tenant_root_must_be_platform',
    });

    new AllExceptionsFilter().catch(err, r.host);

    expect(r.status).toHaveBeenCalledWith(HttpStatus.CONFLICT);
    expect(cuerpo(r)).toEqual({
      statusCode: HttpStatus.CONFLICT,
      error: 'Conflict',
      message: 'Sólo la plataforma puede ser raíz: el nodo tiene que colgar de un nodo de la red.',
      reason: 'TENANT_ROOT_MUST_BE_PLATFORM',
    });
  });

  it('una cartera que toca quien no la financia sale de la base como 403 con motivo, no como 500', () => {
    const r = respuesta();
    const err = Object.assign(new Error('sólo quien financia al nodo: cartera 7970ade5'), {
      code: '42501',
      constraint: 'portfolio_financier_required',
    });

    new AllExceptionsFilter().catch(err, r.host);

    expect(r.status).toHaveBeenCalledWith(HttpStatus.FORBIDDEN);
    expect(cuerpo(r)).toMatchObject({
      statusCode: HttpStatus.FORBIDDEN,
      reason: 'PORTFOLIO_FINANCIER_REQUIRED',
    });
    expect(String(cuerpo(r)['message'])).not.toContain('7970ade5');
  });

  it('un error que no es HTTP sigue siendo un 500 genérico, sin motivo ni detalle', () => {
    const r = respuesta();
    const err = Object.assign(new Error('relation "orders" does not exist'), {
      reason: 'SEARCH_CONTEXT_EXPIRED',
    });

    new AllExceptionsFilter().catch(err, r.host);

    expect(cuerpo(r)).toEqual({
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      error: 'Internal Server Error',
      message: 'Ocurrió un error inesperado. Inténtalo de nuevo en unos minutos.',
    });
  });
});

/**
 * Estos textos los traduce el filtro y llegan tal cual a /verificar, al login, a Equipo y a los
 * formularios de contraseña: van en tú, como el resto del acceso.
 */
describe('AllExceptionsFilter — los mensajes que traduce van en tú', () => {
  it.each([
    [
      'enlace de verificación vencido',
      new UnauthorizedException('invalid or expired verification token'),
      'El enlace de verificación es inválido o expiró. Pide uno nuevo.',
    ],
    [
      'sin membresía activa',
      new ForbiddenException('user has no active membership'),
      'No tienes una membresía activa para acceder. Pide acceso al administrador de tu agencia.',
    ],
    [
      '401 sin texto',
      new UnauthorizedException(),
      'Tu sesión expiró o no iniciaste sesión. Vuelve a ingresar.',
    ],
    ['403 sin texto', new ForbiddenException(), 'No tienes permiso para realizar esta acción.'],
    [
      'demasiados intentos',
      new HttpException('Too Many Requests', HttpStatus.TOO_MANY_REQUESTS),
      'Demasiados intentos. Espera un momento e inténtalo de nuevo.',
    ],
    [
      // Lo que lanza de verdad el @Throttle (p. ej. enviar el enlace de contraseña desde Equipo).
      'el 429 del throttler',
      new ThrottlerException(),
      'Demasiados intentos. Espera un momento e inténtalo de nuevo.',
    ],
  ] as const)('%s', (_label, err, text) => {
    const r = respuesta();
    new AllExceptionsFilter().catch(err, r.host);
    expect(cuerpo(r)['message']).toBe(text);
    expect(voseoIn(text)).toEqual([]);
  });

  it('el 400 de validación también: "Revisa los datos ingresados"', () => {
    const r = respuesta();
    let rejected: unknown;
    try {
      new ZodValidationPipe(
        z.object({ email: z.string().email('indica un correo válido') }),
      ).transform({ email: 'x' });
    } catch (err) {
      rejected = err;
    }
    new AllExceptionsFilter().catch(rejected, r.host);
    expect(cuerpo(r)['message']).toBe(
      'Revisa los datos ingresados — email: indica un correo válido',
    );
    expect(voseoIn(String(cuerpo(r)['message']))).toEqual([]);
  });
});

/**
 * RF-22: la web necesita, de un 409 de creación, la orden y las marcas que le prohíben repetir la
 * reserva, y de un 409 de revalidación, los valores nuevos. Hasta PR-4.6 el filtro los descartaba.
 */
describe('AllExceptionsFilter — marcas de conciliación y detalles publicables', () => {
  const ORDEN = '33333333-3333-4333-8333-333333333333';

  it('un 409 de clave repetida sale con la orden y las tres marcas', () => {
    const r = respuesta();

    new AllExceptionsFilter().catch(
      new ConflictException({
        statusCode: 409,
        error: 'Conflict',
        message: 'Esta solicitud de creación ya fue recibida.',
        orderId: ORDEN,
        providerOrderId: 'CONF-1',
        duplicateRequest: true,
        retryForbidden: true,
        reconciliationRequired: true,
      }),
      r.host,
    );

    expect(cuerpo(r)).toEqual({
      statusCode: HttpStatus.CONFLICT,
      error: 'Conflict',
      message: 'Esta solicitud de creación ya fue recibida.',
      orderId: ORDEN,
      duplicateRequest: true,
      retryForbidden: true,
      reconciliationRequired: true,
    });
  });

  it.each([
    ['una orden que no es un UUID', { orderId: 'orden 1; drop table' }],
    ['una marca que no es `true`', { retryForbidden: 'true', duplicateRequest: false }],
  ])('%s no sale', (_caso, extra) => {
    const r = respuesta();

    new AllExceptionsFilter().catch(
      new ConflictException({ message: 'Conflicto.', ...extra }),
      r.host,
    );

    expect(Object.keys(cuerpo(r)).sort()).toEqual(['error', 'message', 'statusCode']);
  });

  it('los `publicDetails` que declara la excepción salen como `details`, con su motivo', () => {
    const r = respuesta();
    const details = {
      outcome: 'INCREASED' as const,
      price: 'UP' as const,
      changes: [],
      acceptedTotal: { amountMinor: 32_134, currency: 'USD' },
      currentTotal: { amountMinor: 34_000, currency: 'USD' },
      prebookRef: '77777777-7777-4777-8777-777777777777',
    };

    new AllExceptionsFilter().catch(new HotelBookRepricedError('PRICE_INCREASED', details), r.host);

    expect(cuerpo(r)).toMatchObject({
      statusCode: HttpStatus.CONFLICT,
      reason: 'PRICE_INCREASED',
      details,
    });
  });

  it.each([
    ['una lista', ['a']],
    ['un texto', 'detalle'],
    ['null', null],
  ])('`publicDetails` que no es un objeto (%s) no sale', (_caso, valor) => {
    const r = respuesta();
    const err = new BadRequestException('Pedido inválido.');
    Object.assign(err, { publicDetails: valor });

    new AllExceptionsFilter().catch(err, r.host);

    expect(cuerpo(r)).not.toHaveProperty('details');
  });
});

describe('AllExceptionsFilter — id de ruta mal formado (QA-H-01)', () => {
  function conParams(
    params: Record<string, string>,
    query: Record<string, string> = {},
  ): Respuesta {
    const json = vi.fn();
    const status = vi.fn(() => ({ json }));
    const host = {
      switchToHttp: () => ({
        getResponse: () => ({ status }),
        getRequest: () => ({ method: 'GET', url: '/orders/x', params, query }),
      }),
    } as unknown as ArgumentsHost;
    return { host, status, json };
  }
  const pg22P02 = () =>
    Object.assign(new Error('invalid input syntax for type uuid: "abc"'), { code: '22P02' });

  it('un 22P02 con un parámetro que no es UUID sale como 400 INVALID_ID, sin el texto de Postgres', () => {
    const r = conParams({ id: 'no-es-un-uuid' });
    new AllExceptionsFilter().catch(pg22P02(), r.host);
    expect(r.status).toHaveBeenCalledWith(400);
    expect(cuerpo(r)).toMatchObject({ statusCode: 400, reason: 'INVALID_ID' });
    expect(JSON.stringify(cuerpo(r))).not.toContain('invalid input syntax');
  });

  it('un 22P02 con todos los parámetros bien formados sigue siendo 500: es un bug nuestro', () => {
    const r = conParams({ id: '7d0f1a3e-2b4c-4d5e-8f60-718293a4b5c6' });
    new AllExceptionsFilter().catch(pg22P02(), r.host);
    expect(r.status).toHaveBeenCalledWith(500);
  });

  it('otro error de base con un id mal formado no se disfraza de 400', () => {
    const r = conParams({ id: 'abc' });
    new AllExceptionsFilter().catch(Object.assign(new Error('boom'), { code: '23503' }), r.host);
    expect(r.status).toHaveBeenCalledWith(500);
  });

  it('también un id mal formado en la query (QA-H-36)', () => {
    const r = conParams({}, { tenantId: 'no-es-uuid' });
    new AllExceptionsFilter().catch(pg22P02(), r.host);
    expect(r.status).toHaveBeenCalledWith(400);
    expect(cuerpo(r)).toMatchObject({ reason: 'INVALID_ID' });
  });
});

describe('AllExceptionsFilter — índice único (23505)', () => {
  it('sale como 409 DUPLICATE_RECORD, en tú y sin el texto de Postgres', () => {
    const r = respuesta();
    const pg = Object.assign(
      new Error('duplicate key value violates unique constraint "idx_customers_unique_document"'),
      { code: '23505', constraint: 'idx_customers_unique_document', detail: 'Key (x)=(y)' },
    );
    new AllExceptionsFilter().catch(pg, r.host);
    expect(r.status).toHaveBeenCalledWith(409);
    expect(cuerpo(r)).toMatchObject({
      statusCode: 409,
      error: 'Conflict',
      reason: 'DUPLICATE_RECORD',
    });
    const texto = JSON.stringify(cuerpo(r));
    expect(texto).not.toContain('idx_customers');
    expect(texto).not.toContain('Key (x)');
    expect(voseoIn(String(cuerpo(r)['message']))).toEqual([]);
  });

  it('un 23505 ya traducido por el servicio (HttpException) se respeta', () => {
    const r = respuesta();
    new AllExceptionsFilter().catch(
      new ConflictException({ error: 'Conflict', message: 'Propio.', reason: 'PROPIO' }),
      r.host,
    );
    expect(cuerpo(r)).toMatchObject({ statusCode: 409, message: 'Propio.', reason: 'PROPIO' });
  });
});

describe('AllExceptionsFilter — errores del parser del cuerpo (QA-H-35)', () => {
  const parserError = (type: string, status: number) =>
    Object.assign(new Error('raw-body'), { type, status, statusCode: status, expose: true });

  it('un cuerpo demasiado grande sale como 413, no como 500', () => {
    const r = respuesta();
    new AllExceptionsFilter().catch(parserError('entity.too.large', 413), r.host);
    expect(r.status).toHaveBeenCalledWith(413);
    expect(cuerpo(r)).toMatchObject({ statusCode: 413, reason: 'PAYLOAD_TOO_LARGE' });
  });

  it('un JSON roto que Nest ya envolvió en BadRequestException también sale como MALFORMED_BODY', () => {
    const r = respuesta();
    new AllExceptionsFilter().catch(
      new BadRequestException('Expected double-quoted property name in JSON at position 19'),
      r.host,
    );
    expect(r.status).toHaveBeenCalledWith(400);
    expect(cuerpo(r)).toMatchObject({
      reason: 'MALFORMED_BODY',
      message: 'No pudimos leer los datos enviados.',
    });
    expect(JSON.stringify(cuerpo(r))).not.toContain('position');
  });

  it('un 400 propio que menciona JSON no se confunde con un cuerpo roto', () => {
    const r = respuesta();
    new AllExceptionsFilter().catch(
      new BadRequestException({ message: 'el detalle no es un JSON válido', fields: [] }),
      r.host,
    );
    expect(cuerpo(r)).not.toMatchObject({ reason: 'MALFORMED_BODY' });
  });

  it('un JSON roto sale como 400 sin el texto del parser', () => {
    const r = respuesta();
    new AllExceptionsFilter().catch(parserError('entity.parse.failed', 400), r.host);
    expect(r.status).toHaveBeenCalledWith(400);
    expect(cuerpo(r)).toMatchObject({ reason: 'MALFORMED_BODY' });
    expect(JSON.stringify(cuerpo(r))).not.toContain('raw-body');
  });
});
