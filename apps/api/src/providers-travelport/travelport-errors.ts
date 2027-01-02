import {
  TRAVELPORT_BUSINESS_ERROR_STATUS,
  TravelportApiError,
  TravelportCredentialsMissingError,
  TravelportOperationNotSupportedError,
} from '@sales-travel/travelport';

/** Qué ve el vendedor por cada operación que Travelport no ofrece en esta integración. */
const NOT_SUPPORTED: Readonly<Record<string, string>> = {
  'pay-order':
    'El pago de una reserva ya creada no está disponible con Travelport: se emite con la forma de pago de la agencia.',
  'list-services':
    'Los servicios adicionales (equipaje, asientos) todavía no están disponibles con Travelport.',
  reshop: 'Los cambios de itinerario todavía no están disponibles con Travelport.',
  issue: 'La emisión con Travelport todavía no está habilitada en la plataforma.',
  'issue-invoice-number':
    'La cuenta de Travelport emite con factura y le falta el número de factura. No se emitió nada. Cárgalo en Mi Red → Credenciales → Travelport y vuelve a pedir la emisión.',
  'issue-invoice-ndc':
    'Esta reserva es NDC y Travelport sólo admite factura en reservas GDS. No se emitió nada: hay que emitirla con una cuenta que use efectivo.',
  void: 'La anulación de tiquetes con Travelport todavía no está habilitada en la plataforma.',
  'void-ndc':
    'Esta reserva es NDC: la anulación la hace la aerolínea y no está disponible por Travelport.',
  'cancel-ticketed-without-void':
    'La reserva ya está emitida: primero hay que anular los tiquetes.',
};

/**
 * Error LANZADO por el ACL de Travelport → mensaje en español. Nunca repite el texto libre del
 * proveedor: puede traer nombres de pasajero. Sólo códigos.
 */
export function humanizeTravelportError(err: unknown): string {
  if (err instanceof TravelportOperationNotSupportedError) {
    return NOT_SUPPORTED[err.operation] ?? 'Esta operación no está disponible con Travelport.';
  }
  if (err instanceof TravelportCredentialsMissingError) {
    return 'La cuenta de Travelport está incompleta. Revísala en Mi Red → Credenciales.';
  }
  if (!(err instanceof TravelportApiError)) {
    return err instanceof Error ? err.message : String(err);
  }
  if (err.status === 0)
    return 'No pudimos conectar con Travelport. Prueba de nuevo en unos segundos.';
  if (err.status === 401 || err.status === 403) {
    return 'Travelport rechazó las credenciales (usuario, cliente o access group/PCC). Verifícalas en Mi Red → Credenciales → Travelport.';
  }
  if (err.status === TRAVELPORT_BUSINESS_ERROR_STATUS) {
    // Cotizar o reservar por referencia a un catálogo de búsqueda que ya venció (Travelport no
    // guarda la búsqueda mucho tiempo): el vendedor reabre una cotización de hace horas y veía
    // «rechazó la operación (código 1G/9016)» sin saber qué hacer (CAMP-31). El rango 9000 es el
    // de búsqueda: con la ruta del catálogo, es la búsqueda vencida.
    if (
      /catalog/i.test(err.path) &&
      err.issues.some((i) => i.severity === 'ERROR' && /^9\d{3}$/.test(i.sourceCode ?? ''))
    ) {
      return 'Esta tarifa de Travelport ya no se puede cotizar: la búsqueda que la trajo venció. Vuelve a buscar para ver el precio vigente.';
    }
    const codes = err.issues
      .filter((i) => i.severity === 'ERROR')
      .map((i) => `${i.sourceId ?? 'API'}/${i.sourceCode ?? '?'}`)
      .slice(0, 3);
    return codes.length > 0
      ? `Travelport rechazó la operación (código ${codes.join(', ')}).`
      : 'Travelport rechazó la operación. Revisa los datos e inténtalo nuevamente.';
  }
  if (err.status === 502)
    return 'La aerolínea o el GDS no respondió a Travelport. Prueba de nuevo en unos minutos.';
  return 'Travelport tuvo un problema interno. Prueba de nuevo en unos minutos.';
}
