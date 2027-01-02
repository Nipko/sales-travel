import { HttpStatus, NotImplementedException } from '@nestjs/common';
import {
  SabreAncillaryLaneError,
  SabreAncillaryMappingError,
  SabreAncillaryPassengerMismatchError,
  SabreAncillaryRejectedError,
  SabreAncillaryRequestError,
  SabreApiError,
  SabreCancelBookingBuildError,
  SabreCancelMappingError,
  SabreCardBinPricingDeniedError,
  SabreConfigError,
  SabreCreateBookingError,
  SabreCreateBookingMapError,
  SabreFulfillBuildError,
  SabreFlightCheckMappingError,
  SabreFlightCheckNoMatchedOfferError,
  SabreFlightCheckRejectedError,
  SabreFlightCheckRequestError,
  SabreFlightCheckTenantMismatchError,
  SabreGetBookingBuildError,
  SabreGetSeatsMappingError,
  SabreGetSeatsRejectedError,
  SabreGetSeatsRequestError,
  SabreGetBookingMappingError,
  SabreIndexError,
  SabreOfferPriceEmptyError,
  SabreOrderCreateInputError,
  SabrePriceMappingError,
  SabrePriceRejectedError,
  SabrePriceRequestError,
  SabreSeatMapEmptyError,
  SabreSeatMapTenantMismatchError,
  SabreShopMappingError,
  SabreTicketingNotSentError,
  type SabreFailureKind,
  type SabreTicketingRefusal,
} from '@sales-travel/sabre';
import { TICKET_VOID_NOT_AVAILABLE_MESSAGE } from '../providers/provider.types.js';

/**
 * Traduce un error LANZADO por el ACL de Sabre a un mensaje en español para el vendedor.
 *
 * Diferencia de fondo con `humanizeLatamError`: aquí **nunca** se hace eco del texto del
 * proveedor. El mensaje sale de `failure.kind`, que es vocabulario NUESTRO, cerrado y
 * clasificado en `providers/sabre/src/errors.ts`.
 *
 * El motivo no es estética: lo que devuelve esta función viaja en `providers[].reason` del
 * endpoint de búsqueda —o sea, al navegador— y al log. El cuerpo de un error de Sabre puede
 * arrastrar el eco de la request (el `secret` de `/v2/auth/token` es base64 REVERSIBLE del
 * password de la oficina) y datos de pasajero. `SabreApiError` ya redacta su `body`, pero una
 * defensa en profundidad que dependa de que la capa de abajo no falle nunca es una defensa
 * sola. Aquí el texto del proveedor sencillamente no entra.
 */
const MENSAJE_POR_KIND: Readonly<Record<SabreFailureKind, string>> = {
  TRANSPORT: 'No pudimos conectar con Sabre. Prueba de nuevo en unos segundos.',
  CLIENT_BUG:
    'La consulta a Sabre se armó mal de nuestro lado. Ya quedó registrado; prueba con otra búsqueda.',
  AUTH_EXPIRED: 'La sesión con Sabre expiró. Prueba de nuevo en unos segundos.',
  AUTH_POOL:
    'Sabre rechazó la autenticación o no hay tokens disponibles en este momento. Si se repite, verifica tus credenciales en Mi Red → Credenciales → Sabre.',
  CREDENTIALS_INVALID:
    'Las credenciales de Sabre (EPR, contraseña o PCC) son inválidas. Verifícalas en Mi Red → Credenciales → Sabre.',
  ENTITLEMENT:
    'Tu PCC de Sabre no tiene habilitado este producto. Es un alta comercial pendiente con Sabre, no una caída del servicio.',
  NO_DATA: 'Sabre no devolvió vuelos para esta búsqueda.',
  THROTTLED: 'Sabre está limitando nuestras consultas. Prueba de nuevo en unos segundos.',
  UPSTREAM: 'Sabre tuvo un problema interno. Prueba de nuevo en unos minutos.',
  BUSINESS: 'Sabre rechazó la operación. Revisa los datos e intenta nuevamente.',
  SESSION: 'La sesión de Sabre se cerró. Prueba de nuevo en unos segundos.',
  HUMAN_REVIEW:
    'Sabre devolvió un aviso que requiere revisión manual. Ya quedó registrado para el equipo.',
};

/** Fallback cuando el error no es ninguno de los tipados del ACL. */
const MENSAJE_DESCONOCIDO = 'No pudimos procesar la solicitud con Sabre. Intenta nuevamente.';

/**
 * Una emisión que el ACL rechazó antes de mandarla. Lo único que se cita es nuestro código: el
 * vendedor tiene que saber que no se emitió nada y qué hacer.
 */
const EMISION_NO_ENVIADA: Readonly<Record<SabreTicketingRefusal, string>> = {
  BOOKING_CANCELLED:
    'La reserva figura cancelada en Sabre: no hay nada que emitir. Consulta su estado antes de seguir.',
  TARGET_PCC_NOT_ADDRESSABLE:
    'La cuenta de Sabre tiene un PCC de emisión sin grupo (sabreGroup o sabreCurrentCity). Complétalo en Mi Red → Credenciales → Sabre.',
  TRAVELER_COUNT_INVALID:
    'La reserva no tiene pasajeros que se puedan emitir. Ya quedó registrado para el equipo.',
  ANCILLARY_CHARGE_MISMATCH:
    'Los servicios adicionales que Sabre tiene por cobrar en la reserva no son los que se agregaron en la plataforma, así que no se emitió nada. Revisa los servicios de la reserva; ya quedó registrado para el equipo.',
  ANCILLARY_CHARGE_UNAVAILABLE:
    'La reserva tiene servicios adicionales y su cobro con Sabre está apagado, así que no se emitió nada. Ya quedó registrado para el equipo.',
  SEGMENT_NOT_CONFIRMED:
    'Algún tramo de vuelo de la reserva no está confirmado por la aerolínea (en lista de espera o solicitado), así que no se emitió nada. Consulta el estado de la reserva y vuelve a pedir la emisión cuando esté confirmado.',
};

export function humanizeSabreError(err: unknown): string {
  // Sin `??` de rescate a propósito: `MENSAJE_POR_KIND` es un `Record` COMPLETO sobre
  // `SabreFailureKind`, así que el día que el ACL añada una clase de fallo esto no compila.
  // Un fallback aquí convertiría ese error de compilación en un mensaje genérico en producción.
  if (err instanceof SabreApiError) return MENSAJE_POR_KIND[err.failure.kind];

  // La configuración puede fallar en capas distintas y `Error.message` sigue siendo texto libre.
  // El panel ya expone por separado los nombres de campos faltantes; acá no se interpola nada.
  if (err instanceof SabreConfigError) {
    return 'La configuración de Sabre de esta agencia es inválida. Revísala en Mi Red → Credenciales → Sabre.';
  }

  // Respuesta fuera de contrato: el mensaje son rutas de campo + códigos de Zod, sin valores.
  if (err instanceof SabreShopMappingError) {
    return 'Sabre devolvió una respuesta que no pudimos interpretar. Ya quedó registrado para el equipo.';
  }

  // --- Fase 3: price, create, get y cancel ---------------------------------------------------
  //
  // Ninguna rama hace eco del `err.message`, aunque hoy todos estos mensajes los escribimos
  // nosotros y no llevan texto del proveedor. La regla de este fichero es que el texto del
  // vendor no entra, y una regla que se cumple "salvo en estos ocho casos donde lo revisé" es
  // una regla que la novena clase de error se salta.

  if (err instanceof SabrePriceRejectedError) {
    return 'Sabre rechazó revalidar el precio de esta oferta. Vuelve a buscar: la tarifa pudo cambiar o expirar.';
  }
  if (err instanceof SabreOfferPriceEmptyError) {
    return 'Sabre no devolvió ninguna tarifa vigente para esta oferta. Vuelve a buscar.';
  }
  if (
    err instanceof SabreFlightCheckNoMatchedOfferError ||
    err instanceof SabreFlightCheckRejectedError
  ) {
    return 'Sabre no pudo confirmar la misma tarifa y clase de reserva. Vuelve a buscar o elige explícitamente una alternativa.';
  }
  if (err instanceof SabreCardBinPricingDeniedError) {
    return 'Tarificar con datos de tarjeta no está habilitado para esta agencia. La reserva se hace sin tarjeta y el cobro va por el checkout del medio de pago.';
  }
  if (
    err instanceof SabrePriceRequestError ||
    err instanceof SabreFlightCheckRequestError ||
    err instanceof SabreFlightCheckTenantMismatchError ||
    err instanceof SabreOrderCreateInputError ||
    err instanceof SabreCreateBookingError ||
    err instanceof SabreGetBookingBuildError ||
    err instanceof SabreIndexError
  ) {
    return 'No pudimos armar la operación con los datos de esta oferta. Revalida el precio y vuelve a intentar; si se repite, ya quedó registrado para el equipo.';
  }
  // --- Mapa de asientos (SAB-16) ---------------------------------------------------------------
  // Ninguno impide reservar: el asiento es opcional, y el mensaje lo dice.
  if (err instanceof SabreGetSeatsRequestError || err instanceof SabreSeatMapTenantMismatchError) {
    return 'No pudimos armar la consulta del mapa de asientos con esta oferta. Verifica el precio y vuelve a intentar; también puedes reservar sin asiento.';
  }
  if (err instanceof SabreGetSeatsRejectedError || err instanceof SabreSeatMapEmptyError) {
    return 'Sabre no devolvió el mapa de asientos de este vuelo. Puedes reservar sin asiento.';
  }

  // --- Servicios adicionales (SAB-20) -----------------------------------------------------------
  // Todos lanzan ANTES de escribir en la reserva (contrato de `AncillaryPort`): el mensaje lo dice.
  if (err instanceof SabreAncillaryLaneError) {
    return err.code === 'NDC_NOT_SUPPORTED'
      ? 'Sabre no vende servicios adicionales sobre esta reserva (contenido NDC). No se cambió nada.'
      : 'Esta reserva no admite servicios adicionales desde la plataforma. No se cambió nada.';
  }
  if (err instanceof SabreAncillaryPassengerMismatchError) {
    return 'Los pasajeros de la reserva en Sabre no coinciden con los de la plataforma, así que no se ofrecen servicios. No se cambió nada; ya quedó registrado para el equipo.';
  }
  if (err instanceof SabreAncillaryRejectedError) {
    return 'Sabre no devolvió los servicios adicionales de esta reserva. No se cambió nada; prueba de nuevo en unos minutos.';
  }
  if (err instanceof SabreAncillaryRequestError) {
    return `No pudimos armar el pedido de servicios adicionales (${err.operation}). No se cambió nada; ya quedó registrado para el equipo.`;
  }

  if (err instanceof SabreTicketingNotSentError) return EMISION_NO_ENVIADA[err.code];
  if (err instanceof SabreFulfillBuildError) {
    if (err.rule === 'CUSTOM_PAYMENT_CODE_REQUIRED') {
      return 'La cuenta de Sabre emite a cuenta (ON_ACCOUNT) y le falta el código de pago que Sabre exige. No se emitió nada. Cárgalo en Mi Red → Credenciales → Sabre y vuelve a pedir la emisión.';
    }
    // Como la cancelación: la regla es nuestra y cerrada, y dice qué dato no permitió armarla.
    return `No pudimos armar la emisión de esta reserva (${err.rule}). No se emitió nada; ya quedó registrado para el equipo.`;
  }
  if (err instanceof SabreCancelBookingBuildError) {
    if (err.rule === 'VOID_NOT_AVAILABLE') return TICKET_VOID_NOT_AVAILABLE_MESSAGE;
    if (err.rule.startsWith('TICKET_CHECK_')) {
      // La comprobación de tiquetes también se lee sola, para mostrar sus condiciones: ahí no hay
      // ninguna cancelación que armar.
      return `No pudimos leer las condiciones de los tiquetes de esta reserva (${err.rule}). No se cambió nada; ya quedó registrado para el equipo.`;
    }
    // `rule` es vocabulario NUESTRO y cerrado; es lo único que se cita, porque distingue
    // "falta el chequeo de billetes" de "esta reserva no se puede cancelar así".
    return `No pudimos armar la cancelación de esta reserva (${err.rule}). Ya quedó registrado para el equipo.`;
  }
  if (
    err instanceof SabrePriceMappingError ||
    err instanceof SabreFlightCheckMappingError ||
    err instanceof SabreCreateBookingMapError ||
    err instanceof SabreGetBookingMappingError ||
    err instanceof SabreCancelMappingError ||
    err instanceof SabreGetSeatsMappingError ||
    err instanceof SabreAncillaryMappingError
  ) {
    return 'Sabre devolvió una respuesta que no pudimos interpretar. Ya quedó registrado para el equipo.';
  }

  return MENSAJE_DESCONOCIDO;
}

/**
 * Clases del ACL de Sabre que el filtro traduce, en el orden en que `@Catch` las recibe.
 *
 * Se declara una sola vez y la usan el decorador del filtro y {@link sabreErrorStatus}: dos
 * listas separadas se desincronizan, y el fallo es silencioso —la clase que falte en `@Catch`
 * sale como 500 «Ocurrió un error inesperado», que es justo el modo de fallo que el filtro
 * existe para evitar—.
 */
export const SABRE_THROWN_CLASSES = [
  SabreApiError,
  SabreConfigError,
  SabreShopMappingError,
  SabrePriceRequestError,
  SabreFlightCheckRequestError,
  SabreFlightCheckMappingError,
  SabreFlightCheckRejectedError,
  SabreFlightCheckNoMatchedOfferError,
  SabreFlightCheckTenantMismatchError,
  SabrePriceMappingError,
  SabrePriceRejectedError,
  SabreOfferPriceEmptyError,
  SabreCardBinPricingDeniedError,
  SabreOrderCreateInputError,
  SabreCreateBookingError,
  SabreCreateBookingMapError,
  SabreGetBookingBuildError,
  SabreGetBookingMappingError,
  SabreCancelBookingBuildError,
  SabreCancelMappingError,
  SabreIndexError,
  SabreGetSeatsRequestError,
  SabreGetSeatsMappingError,
  SabreGetSeatsRejectedError,
  SabreSeatMapEmptyError,
  SabreSeatMapTenantMismatchError,
  SabreAncillaryLaneError,
  SabreAncillaryRequestError,
  SabreAncillaryMappingError,
  SabreAncillaryRejectedError,
  SabreAncillaryPassengerMismatchError,
] as const;

/**
 * Estado HTTP de un error del ACL.
 *
 * **502 por defecto** —el fallo es del sistema de al lado— con dos excepciones deliberadas:
 *
 *  - `SabreCardBinPricingDeniedError` es **403**: no falló nada; se pidió algo que la postura
 *    PCI de la plataforma no permite para esta agencia (D1). Un 502 diría "Sabre está caído" y
 *    el vendedor reintentaría para siempre.
 *  - `SabreOfferPriceEmptyError` es **409**: Sabre contestó bien y lo que devolvió ya no se
 *    puede vender. La acción correcta es volver a buscar, no reintentar.
 *
 * Los errores de construcción (`*BuildError`, `*RequestError`, `SabreOrderCreateInputError`)
 * siguen en 502 a propósito aunque el bug sea NUESTRO: para el vendedor la operación no se pudo
 * hacer con este proveedor, y un 400 le haría creer que escribió algo mal.
 */
export function sabreErrorStatus(err: unknown): number {
  if (err instanceof SabreCardBinPricingDeniedError) return HttpStatus.FORBIDDEN;
  if (
    err instanceof SabreOfferPriceEmptyError ||
    err instanceof SabreFlightCheckNoMatchedOfferError ||
    err instanceof SabreFlightCheckRejectedError
  ) {
    return HttpStatus.CONFLICT;
  }
  if (
    err instanceof SabreFlightCheckTenantMismatchError ||
    err instanceof SabreSeatMapTenantMismatchError
  ) {
    return HttpStatus.BAD_REQUEST;
  }
  // La reserva no admite servicios por este carril: no es una caída, y repetir no cambia nada.
  if (err instanceof SabreAncillaryLaneError) return HttpStatus.CONFLICT;
  // Sabre contestó y rechazó lo pedido: no es una caída. Con 502 la web decía «el servidor no
  // responde» y el vendedor reintentaba lo mismo (como LATAM, ver `LatamBusinessError`).
  if (err instanceof SabreApiError && err.failure.kind === 'BUSINESS') {
    return HttpStatus.UNPROCESSABLE_ENTITY;
  }
  return HttpStatus.BAD_GATEWAY;
}

/**
 * Se pidió a Sabre una operación que NO es de este contrato.
 *
 * Desde la Fase 3, Sabre hace búsqueda, revalidación de precio, creación, lectura y cancelación
 * (`docs/sabre/11-plan-implementacion.md` §7 y §8.1). Lo que queda fuera —pago/emisión diferida,
 * ancillaries y recotización con billetes— no es un paso pendiente de cablear: son operaciones
 * que este contrato no tiene, y las capacidades declaradas del factory (`pay`, `services`,
 * `reshop` en `false`) las frenan en el controlador.
 *
 * Esto es la segunda línea de defensa, para los caminos que NO están gateados por capacidad. Sin
 * ella, el `undefined is not a function` saldría como 500 genérico y el vendedor leería "error
 * inesperado" delante del cliente. 501 y no 400 porque no es un dato mal mandado.
 */
export class SabreOperationNotSupportedError extends NotImplementedException {
  constructor(readonly operation: string) {
    super(
      `La operación '${operation}' no está disponible en Sabre. Elige una oferta de otro proveedor para continuar.`,
    );
    this.name = 'SabreOperationNotSupportedError';
  }
}

// `SabreMockBookingError` vivía aquí: era el 400 que se le devolvía al vendedor cuando su
// cuenta corría en modo simulado y pedía reservar. Se retira con el modo: una cuenta sin
// credenciales usables ya no se sirve, así que nadie puede llegar a pedir una reserva contra
// precios inventados. El error que sí queda para ese caso es la AUSENCIA del proveedor.
