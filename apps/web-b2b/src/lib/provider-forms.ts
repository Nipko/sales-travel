/**
 * Especificación de los formularios BYOC del panel de red y las reglas que se aplican en el
 * borde, antes de mandar nada a `POST /provider-accounts`.
 *
 * Vive fuera de `page.tsx` por dos razones concretas:
 *
 *  1. El endpoint acepta `credentials`/`config` como `z.record(z.unknown())` passthrough —la
 *     forma depende del proveedor—, así que **este módulo es el único borde que puede rechazar
 *     una credencial mal formada**. Lo que pase de aquí se guarda cifrado y sólo revienta en la
 *     primera búsqueda, ya disfrazado de "el proveedor no responde".
 *  2. Un formulario dentro de un componente sólo se puede probar montando el componente. Aquí
 *     las reglas entran por la puerta pública y se prueban con `vitest` sin DOM.
 */

/** Estados que acepta `provider_accounts.status` (CHECK de la migración 0012). */
export type ProviderAccountStatus = 'active' | 'sandbox' | 'disabled';

/** Orden en el que se ofrecen en el `select`. `sandbox` primero: es el default del API. */
export const PROVIDER_ACCOUNT_STATUSES: readonly ProviderAccountStatus[] = [
  'sandbox',
  'active',
  'disabled',
];

export const STATUS_LABELS: Readonly<Record<ProviderAccountStatus, string>> = {
  sandbox: 'Sandbox',
  active: 'Activo',
  disabled: 'Deshabilitado',
};

/**
 * `resolve_provider_account` filtra por `pa.status = 'active'` (migración 0012), tanto para la
 * cuenta propia como para la heredada. Cualquier otro estado guarda la credencial pero **no
 * habilita el proveedor**, y no produce ningún error visible: la búsqueda simplemente sale sin
 * ese proveedor. Toda la cartelería de esta pantalla cuelga de este hecho.
 */
export function statusEnablesProvider(status: string): boolean {
  return status === 'active';
}

export function isProviderAccountStatus(value: string): value is ProviderAccountStatus {
  return value === 'active' || value === 'sandbox' || value === 'disabled';
}

export interface ProviderFieldOption {
  readonly value: string;
  readonly label: string;
}

export interface ProviderField {
  readonly key: string;
  readonly label: string;
  /** `true` ⇒ input `password`; nunca se muestra de vuelta ni se resume en la lista. */
  readonly secret?: boolean;
  readonly required?: boolean;
  /** Motivo por el que es obligatorio. Se muestra como error cuando falta. */
  readonly requiredMessage?: string;
  /** Ayuda permanente bajo el campo. */
  readonly help?: string;
  readonly placeholder?: string;
  /** Con `options` se pinta un `select` en vez de un `input`. */
  readonly options?: readonly ProviderFieldOption[];
  /** Valor que se envía cuando el operador no toca el campo. */
  readonly defaultValue?: string;
  readonly minLength?: number;
  readonly maxLength?: number;
  /** El valor tiene que ser una URL absoluta http(s). */
  readonly url?: boolean;
  /**
   * `true` ⇒ se manda tal cual se tecleó, sin `trim()`. Para contraseñas en las que un espacio en
   * el borde puede ser parte del secreto: recortarlo guarda OTRA contraseña, y el fallo recién
   * aparece como un 401 del proveedor. Un valor de sólo espacios sigue contando como vacío, que
   * es como lo cuenta el API.
   */
  readonly verbatim?: boolean;
}

export type ProviderSection = 'credentials' | 'config';

/** El cuerpo tal cual se va a mandar: con defaults aplicados y sin campos vacíos. */
export interface ProviderAccountPayload {
  readonly credentials: Record<string, string>;
  readonly config: Record<string, string>;
}

/**
 * Qué nodos de la red pueden ser dueños de una cuenta del proveedor. Sin declarar, cualquiera.
 * Existe porque hay proveedores que sólo operan con la cuenta del consolidador: ofrecerle el alta
 * a una agencia es invitarla a cargar una cuenta que el API va a dejar sin efecto.
 */
export interface OwnerRestriction {
  /** Valores de `tenants.tenant_type` que pueden cargar su propia cuenta. */
  readonly tenantTypes: readonly string[];
  /** Por qué, dicho para el operador de un nodo que no puede. */
  readonly explanation: string;
}

export interface ProviderForm {
  readonly label: string;
  /** Nota de cabecera del formulario: qué necesita este proveedor y de dónde sale. */
  readonly note?: string;
  readonly credentials: readonly ProviderField[];
  readonly config: readonly ProviderField[];
  readonly ownerRestriction?: OwnerRestriction;
  /**
   * Estado con el que arranca un alta. Sin declarar, el que ya usa cada pantalla. Un proveedor que
   * declara `sandbox` quiere que la credencial se verifique antes de habilitarlo.
   */
  readonly initialStatus?: ProviderAccountStatus;
  /**
   * Reglas ENTRE campos que la forma declarativa no expresa (entorno y URL, por ejemplo). Recibe
   * el payload efectivo y devuelve `fieldKey` → mensaje. Los mensajes nunca repiten el valor.
   */
  readonly draftIssues?: (payload: ProviderAccountPayload) => Readonly<Record<string, string>>;
  /** Avisos que NO impiden guardar, pero que el operador tiene que leer antes de hacerlo. */
  readonly draftWarnings?: (payload: ProviderAccountPayload) => readonly Notice[];
  /**
   * ¿El proveedor cae a credenciales de PLATAFORMA cuando el tenant no resuelve ninguna cuenta?
   *
   * No es un detalle de redacción: decide si es cierto decirle al operador que sin cuenta el
   * proveedor «no aparece en las búsquedas». Para Sabre lo es —`SabreProviderFactory` es BYOC puro,
   * cero `process.env`, y sin cuenta resoluble queda AUSENTE en vez de en modo mock silencioso—.
   * Para LATAM NDC NO lo es: su factory tiene `envConfig()` y sigue cotizando con las credenciales
   * de la plataforma. Afirmar lo mismo de los dos es mentirle a la mitad de los operadores.
   */
  readonly fallsBackToPlatformCredentials: boolean;
}

/**
 * Travelport TripServices (docs/travelport/01 §3). OAuth password grant con los cuatro datos que
 * entrega Travelport al aprovisionar; la oficina es el PCC (con su GDS) o el access group.
 * BYOC puro: sin cuenta resoluble, Travelport no aparece en las búsquedas.
 */
const TRAVELPORT: ProviderForm = {
  label: 'Travelport',
  note: 'Usuario, contraseña, client ID y client secret llegan en la carta de bienvenida de Travelport (o en el correo de la cuenta de prueba). La oficina se identifica con el PCC o con el access group.',
  credentials: [
    {
      key: 'username',
      label: 'Usuario',
      required: true,
      requiredMessage: 'Sin usuario no se puede pedir el token de Travelport.',
    },
    {
      key: 'password',
      label: 'Contraseña',
      secret: true,
      verbatim: true,
      required: true,
      requiredMessage: 'Sin contraseña la cuenta nunca autentica.',
    },
    {
      key: 'clientId',
      label: 'Client ID',
      required: true,
      requiredMessage: 'Travelport exige el client ID en cada pedido de token.',
    },
    {
      key: 'clientSecret',
      label: 'Client secret',
      secret: true,
      verbatim: true,
      required: true,
      requiredMessage: 'Sin client secret no hay token.',
    },
  ],
  config: [
    {
      key: 'environment',
      label: 'Entorno',
      options: [
        { value: 'pp', label: 'Preproducción (pruebas)' },
        { value: 'prod', label: 'Producción' },
      ],
      defaultValue: 'pp',
      help: 'Preproducción no emite ni factura: sus reservas se marcan como de prueba.',
    },
    { key: 'pcc', label: 'PCC', minLength: 3, maxLength: 4, placeholder: '79JP' },
    {
      key: 'gds',
      label: 'Sistema',
      options: [
        { value: '1G', label: 'Galileo (1G)' },
        { value: '1P', label: 'Worldspan (1P)' },
        { value: '1V', label: 'Apollo (1V)' },
      ],
      defaultValue: '1G',
    },
    {
      key: 'accessGroup',
      label: 'Access group',
      help: 'Opcional. Si se carga, Travelport lo usa en lugar del PCC.',
    },
    {
      key: 'contentSources',
      label: 'Contenido',
      options: [
        { value: 'GDS', label: 'Sólo GDS (ATPCO)' },
        { value: 'GDS,NDC', label: 'GDS + NDC (requiere provisión NDC)' },
      ],
      defaultValue: 'GDS',
    },
    {
      key: 'ticketingFormOfPayment',
      label: 'Forma de pago de emisión',
      options: [
        { value: 'CASH', label: 'Efectivo (BSP)' },
        { value: 'INVOICE', label: 'Factura (sólo GDS)' },
      ],
      defaultValue: 'CASH',
    },
    {
      key: 'invoiceNumber',
      label: 'Número de factura (sólo si emites con factura)',
      help: 'Travelport lo exige para emitir con factura y no comprueba que exista ni su saldo. Las reservas NDC no admiten factura.',
    },
  ],
  initialStatus: 'sandbox',
  draftIssues: (payload) => {
    const issues: Record<string, string> = {};
    if (
      payload.config['ticketingFormOfPayment'] === 'INVOICE' &&
      !payload.config['invoiceNumber']
    ) {
      issues[fieldKey('config', 'invoiceNumber')] =
        'Carga el número de factura: Travelport lo exige para emitir con factura.';
    }
    if (!payload.config['pcc'] && !payload.config['accessGroup']) {
      issues[fieldKey('config', 'pcc')] =
        'Carga el PCC o el access group: Travelport exige uno de los dos en cada llamada.';
    }
    return issues;
  },
  fallsBackToPlatformCredentials: false,
};

const LATAM_NDC: ProviderForm = {
  label: 'LATAM NDC',
  credentials: [
    { key: 'apiKey', label: 'API Key', secret: true },
    { key: 'apiSecret', label: 'API Secret', secret: true },
    { key: 'agencyId', label: 'Agency ID' },
    { key: 'agencyIata', label: 'IATA' },
    { key: 'agencyName', label: 'Nombre de agencia' },
    { key: 'travelAgentId', label: 'Travel Agent ID' },
    { key: 'country', label: 'País (POS)' },
    { key: 'accountCode', label: 'Account Code' },
  ],
  config: [{ key: 'apiUrl', label: 'API URL', url: true }],
  // Su factory tiene envConfig(): sin cuenta del tenant sigue cotizando con las de plataforma.
  fallsBackToPlatformCredentials: true,
};

// AgentCars (renta de autos). El token es secreto; sourceCountry = POS del agente.
// baseUrl/suggestUrl/language son opcionales (el adapter usa defaults de desarrollo). El ACL
// completa `/v2/sites` si llega sólo el host, como lo publica la colección Postman oficial.
const AGENT_CARS: ProviderForm = {
  label: 'AgentCars',
  credentials: [
    {
      key: 'accessToken',
      label: 'Access Token',
      secret: true,
      help: 'AgentCars asocia cada token a una IP: pide que registren la IP pública del servidor, o toda llamada responde "credenciales inválidas".',
    },
  ],
  config: [
    { key: 'sourceCountry', label: 'País origen / POS', placeholder: 'CO' },
    {
      key: 'baseUrl',
      label: 'Base URL (opcional)',
      url: true,
      placeholder: 'https://api.agentcars.com/v2/sites',
      help: 'Vacía usa la de la plataforma. Producción: https://api.agentcars.com/v2/sites; pruebas: https://api.dev.agentcars.com/v2/sites. Si pegas sólo el host, se completa /v2/sites.',
    },
    { key: 'suggestUrl', label: 'Suggest URL (opcional)', url: true },
    { key: 'language', label: 'Idioma (opcional)', placeholder: 'es' },
  ],
  // Idem LATAM: el adapter admite credenciales de plataforma por entorno.
  fallsBackToPlatformCredentials: true,
};

/** El margen por defecto del ACL (`SABRE_DEFAULT_TICKETING_LEAD_HOURS`); el panel no lo importa. */
const SABRE_DEFAULT_TICKETING_LEAD_HOURS = 2;

/** Dentro del rango que acepta el API (0 a 72 horas enteras). */
const SABRE_TICKETING_LEAD_HOURS_OPTIONS = [0, 1, 2, 3, 4, 6, 8, 12, 24, 48, 72] as const;

function leadHoursLabel(hours: number): string {
  if (hours === 0) return 'Sin margen';
  const text = hours === 1 ? '1 hora' : `${String(hours)} horas`;
  return hours === SABRE_DEFAULT_TICKETING_LEAD_HOURS ? `${text} (recomendado)` : text;
}

/**
 * Zonas de las oficinas de la región. El API acepta cualquier zona IANA; el panel ofrece una lista
 * para que una errata no deje el plazo en otra hora.
 */
const SABRE_PCC_TIME_ZONES: readonly ProviderFieldOption[] = [
  { value: 'America/Bogota', label: 'Bogotá (Colombia)' },
  { value: 'America/Lima', label: 'Lima (Perú)' },
  { value: 'America/Sao_Paulo', label: 'São Paulo (Brasil)' },
  { value: 'America/Guayaquil', label: 'Guayaquil (Ecuador)' },
  { value: 'America/Panama', label: 'Ciudad de Panamá' },
  { value: 'America/Mexico_City', label: 'Ciudad de México' },
  { value: 'America/Santiago', label: 'Santiago (Chile)' },
  { value: 'America/Argentina/Buenos_Aires', label: 'Buenos Aires (Argentina)' },
  { value: 'America/New_York', label: 'Miami y Nueva York (EE. UU.)' },
  { value: 'Europe/Madrid', label: 'Madrid (España)' },
  { value: 'UTC', label: 'UTC' },
];

/**
 * Sabre. Reparto de mitades tal y como lo lee `SabreProviderFactory.toConfig`:
 *
 *  - `epr`, `password`, `homePcc`, `redSignInPcc` y `ticketingPcc` van en `credentials` (blob
 *    cifrado). Los PCC **no son secretos**, pero se guardan juntos para que su función quede
 *    inequívoca. `redSignInPcc` es sólo referencia operativa: nunca sustituye al PCC del token.
 *  - `password` va SÓLO en `credentials`: el factory se niega a leerla de `config`, que es un
 *    JSONB en claro que además se devuelve por el listado.
 *
 * Los tres obligatorios son los mismos que `missingSabreCredentials` exige en el ACL. Sin uno
 * solo de ellos la cuenta se guarda, la búsqueda cae a fixtures, el factory lo detecta y deja a
 * Sabre AUSENTE — sin error para el operador. Por eso se cortan aquí.
 *
 * Los límites de 3–4 caracteres de los PCC no son estética: son los de `SabreConfigSchema`, y un
 * valor fuera de rango hace que `parseSabreConfig` lance en la primera búsqueda, no al guardar.
 */
const SABRE: ProviderForm = {
  label: 'Sabre',
  note: 'Sabre autentica con un clientId con la forma V1:{EPR}:{PCC}:AA. EPR, contraseña y PCC de la oficina salen del alta que hace tu account manager de Sabre; el resto sólo hace falta si tu contrato lo pide.',
  credentials: [
    {
      key: 'epr',
      label: 'EPR (usuario de la oficina)',
      required: true,
      requiredMessage:
        'El EPR es obligatorio: forma parte del clientId con el que Sabre emite el token.',
      placeholder: '1234567',
      help: 'Usuario que Sabre asignó a la oficina. Se guarda cifrado junto al resto.',
    },
    {
      key: 'password',
      label: 'Contraseña',
      secret: true,
      required: true,
      requiredMessage:
        'La contraseña es obligatoria: sin ella no se puede pedir el token, y no se puede guardar a medias.',
      help: 'Se cifra al guardar y no se muestra de vuelta. Para rotarla, edita la cuenta y escribe sólo la nueva.',
    },
    {
      key: 'homePcc',
      label: 'PCC de la oficina',
      required: true,
      requiredMessage:
        'El PCC de la oficina es obligatorio: va dentro del clientId del que se deriva el token, así que sin él no hay autenticación posible.',
      minLength: 3,
      maxLength: 4,
      placeholder: 'AB1C',
      help: 'Pseudo-city de tu oficina, 3 o 4 caracteres. No es secreto —se imprime en el billete— pero sí determina qué tarifas privadas ves. Con reservas activas no se puede cambiar: Sabre sólo deja consultarlas y cancelarlas desde la oficina que las creó.',
    },
    {
      key: 'redSignInPcc',
      label: 'PCC de acceso a Sabre Red CERT (opcional)',
      minLength: 3,
      maxLength: 4,
      placeholder: 'AB1C',
      help: 'PCC con el que el agente inicia sesión en Sabre Red CERT. Se conserva para comparar certificación, pero no se usa en el token, búsqueda, reserva ni emisión API.',
    },
    {
      key: 'ticketingPcc',
      label: 'PCC real de emisión (opcional)',
      minLength: 3,
      maxLength: 4,
      placeholder: 'AB1C',
      help: 'PCC que emite cuando la política es emisión futura. Con plazo de emisión (por defecto), emite la misma oficina que reserva. Déjalo vacío si el segundo PCC sólo sirve para entrar a Sabre Red CERT.',
    },
  ],
  config: [
    {
      key: 'environment',
      label: 'Entorno',
      required: true,
      defaultValue: 'cert',
      options: [
        { value: 'cert', label: 'CERT (pruebas)' },
        { value: 'prod', label: 'Producción' },
      ],
      help: 'CERT no genera operaciones ni cargos productivos; según los permisos del PCC puede crear documentos de prueba. Usa credenciales distintas a Producción.',
    },
    {
      key: 'callPolicy',
      label: 'Política de llamada',
      defaultValue: 'always',
      options: [
        { value: 'always', label: 'Siempre activo (en cada cotización)' },
        { value: 'opt-in', label: 'Bajo demanda (Opt-in)' },
        { value: 'fallback', label: 'Fallback (sólo si faltan ofertas)' },
      ],
      help: 'Define cuándo se consulta a Sabre. "Siempre activo" consulta a Sabre en todas las búsquedas de vuelos.',
    },
    {
      key: 'brandedFares',
      label: 'Familias tarifarias',
      defaultValue: 'single',
      options: [
        { value: 'single', label: 'Una familia por vuelo (seguro)' },
        { value: 'upsell', label: 'Varias familias nativas (requiere habilitación)' },
        { value: 'off', label: 'No solicitar familias' },
      ],
      help: 'CERT usa “Una familia” por defecto: este PCC rechaza el upsell nativo con MIP/PROCESS. Elige varias sólo cuando Sabre confirme el entitlement para este PCC.',
    },
    {
      key: 'brandLadderRounds',
      label: 'Rondas extra de familias',
      defaultValue: '0',
      options: [
        { value: '0', label: '0 — una sola consulta' },
        { value: '1', label: '1 — hasta 2 familias' },
        { value: '2', label: '2 — hasta 3 familias' },
        { value: '3', label: '3 — hasta 4 familias' },
        { value: '4', label: '4 — hasta 5 familias' },
      ],
      help: 'Cada ronda ejecuta otra búsqueda BFM facturable por aerolínea elegible (aerolíneas × rondas). Se aísla por aerolínea para que códigos de marca iguales no oculten familias y se detiene cuando no aparece una nueva.',
    },
    {
      key: 'upsellLimit',
      label: 'Límite de upsells nativos',
      defaultValue: '3',
      options: [
        { value: '1', label: '1 familia adicional' },
        { value: '2', label: '2 familias adicionales' },
        { value: '3', label: '3 familias adicionales' },
        { value: '4', label: '4 familias adicionales' },
        { value: '5', label: '5 familias adicionales' },
      ],
      help: 'Sólo aplica al modo de varias familias nativas; no aumenta las rondas de la escalera.',
    },
    {
      key: 'multipleFares',
      label: 'Multiple Fares Per Itinerary',
      defaultValue: 'off',
      options: [
        { value: 'off', label: 'Desactivado (seguro)' },
        { value: 'with-baggage', label: 'Comparar sin/con maleta' },
      ],
      help: 'MFPI es una capacidad distinta de las marcas y también puede requerir habilitación por PCC. Al activarlo se piden dos grupos: tarifa base y tarifa con pieza facturada.',
    },
    {
      // Apagado por defecto: el ACL todavía descarta las ofertas NDC al mapear, así que pedirlas
      // sólo suma latencia y tamaño de respuesta. Lo lee `sabreShopOptionsFromAccountConfig`.
      key: 'ndcContent',
      label: 'Contenido NDC (experimental)',
      defaultValue: 'false',
      options: [
        { value: 'false', label: 'Apagado (recomendado)' },
        { value: 'true', label: 'Encendido' },
      ],
      help: 'Pide tarifas NDC a Sabre. Déjalo apagado: la plataforma todavía no muestra esas tarifas.',
    },
    // La política de emisión. Los valores son exactamente los que acepta
    // `sabreTicketingSettingsFromAccountConfig`; uno inválido vuelve a su default al reservar.
    {
      key: 'ticketingPolicy',
      label: 'Política de emisión',
      defaultValue: 'TICKETING_TIME_LIMIT',
      options: [
        { value: 'TICKETING_TIME_LIMIT', label: 'Con plazo de emisión (recomendado)' },
        { value: 'FUTURE_TICKETING', label: 'Emisión futura en el PCC de emisión' },
      ],
      help: 'Con plazo: emite la misma oficina antes de la fecha límite. Emisión futura: la reserva queda para que emita el PCC de emisión; sin ese PCC, se reserva con plazo.',
    },
    {
      key: 'ticketingLeadHours',
      label: 'Margen antes del plazo de la aerolínea',
      defaultValue: String(SABRE_DEFAULT_TICKETING_LEAD_HOURS),
      options: SABRE_TICKETING_LEAD_HOURS_OPTIONS.map((hours) => ({
        value: String(hours),
        label: leadHoursLabel(hours),
      })),
      help: 'Cuántas horas antes del plazo de la aerolínea vence la reserva para emitir. Si la aerolínea no informa plazo, vence en 24 horas; si el vuelo sale antes, vence con este margen antes de la salida.',
    },
    {
      key: 'ticketingFormOfPayment',
      label: 'Forma de pago al emitir',
      defaultValue: 'CASH',
      options: [
        { value: 'CASH', label: 'Efectivo (CASH), se liquida por BSP' },
        { value: 'ON_ACCOUNT', label: 'A cuenta (ON_ACCOUNT)' },
        { value: 'INVOICE', label: 'Factura (INVOICE)' },
      ],
      help: 'Nunca con tarjeta: la plataforma no envía datos de tarjeta a Sabre. El cobro al cliente va por el checkout de pagos.',
    },
    {
      key: 'ticketingAccountCode',
      label: 'Código de pago a cuenta (sólo con ON_ACCOUNT)',
      placeholder: 'CA/NOREF',
      maxLength: 40,
      help: 'El código que Sabre exige para emitir a cuenta. Te lo da tu account manager de Sabre.',
    },
    // Las impresoras de la emisión: las lee `sabrePrintersFromAccountConfig` en la API.
    {
      key: 'ticketPrinterCountry',
      label: 'País de los tiquetes (impresora de emisión)',
      placeholder: 'CO',
      minLength: 2,
      maxLength: 2,
      help: 'El país del stock de tiquetes de la oficina que emite. Sin impresora, Sabre no emite (PRINTER_NOT_ASSIGNED).',
    },
    {
      key: 'hardcopyPrinter',
      label: 'Impresora de copia (LNIATA, opcional)',
      placeholder: 'A1B2C3',
      minLength: 6,
      maxLength: 6,
      help: 'La dirección de 6 caracteres que Sabre le asignó a la oficina. Si no la tienes, déjala vacía.',
    },
    // ⚠️ Rodeo temporal de H-07 (docs/sabre/12): lo lee `sabreBookOnTicketingPcc` en la API.
    {
      key: 'bookOnTicketingPcc',
      label: 'Reservar a nombre del PCC de emisión (temporal)',
      defaultValue: 'false',
      options: [
        { value: 'false', label: 'No, reserva la oficina propia (recomendado)' },
        { value: 'true', label: 'Sí, mientras Sabre no active el tipo de pasajero' },
      ],
      help: 'Solo si Sabre rechaza las reservas con «Store Passenger Type In PNR» sin activar en la oficina de reserva. Las reservas quedan a nombre del PCC de emisión. Apágalo cuando Sabre lo active.',
    },
    {
      key: 'pccTimeZone',
      label: 'Zona horaria del PCC',
      defaultValue: 'America/Bogota',
      options: SABRE_PCC_TIME_ZONES,
      help: 'La hora de la oficina que emite. El plazo de emisión se le envía a Sabre en esta hora.',
    },
    {
      key: 'agencyIata',
      label: 'IATA de la agencia (opcional)',
      placeholder: '12345678',
    },
    {
      key: 'applicationId',
      label: 'Application-ID (opcional)',
      help: 'Cabecera que Sabre recomienda en algunos productos. Lo asigna tu account manager; si no te lo dieron, déjalo vacío.',
    },
    {
      key: 'sabreGroup',
      label: 'X-Sabre-Group (opcional)',
      minLength: 3,
      maxLength: 4,
      help: 'Sabre lo pide en las llamadas que van contra un PCC de emisión distinto al de la oficina.',
    },
    {
      key: 'sabreCurrentCity',
      label: 'X-Sabre-Current-City (opcional)',
      minLength: 3,
      maxLength: 4,
      help: 'Alternativa a X-Sabre-Group según el carril de autenticación de tu contrato.',
    },
    {
      key: 'domain',
      label: 'Domain (opcional)',
      placeholder: 'AA',
      help: 'Déjalo vacío salvo que Sabre te indique otro valor: por defecto se usa AA.',
    },
    {
      key: 'host',
      label: 'Host REST (opcional)',
      url: true,
      placeholder: 'https://api.cert.platform.sabre.com',
      help: 'Sólo para sobrescribir el host del entorno elegido. Vacío = el host estándar de CERT o Producción.',
    },
    {
      key: 'soapHost',
      label: 'Host SOAP (opcional)',
      url: true,
      placeholder: 'https://webservices.cert.platform.sabre.com',
    },
  ],
  draftIssues: (payload) => {
    const { ticketingFormOfPayment, ticketingAccountCode } = payload.config;
    return ticketingFormOfPayment === 'ON_ACCOUNT' && !ticketingAccountCode
      ? {
          [fieldKey('config', 'ticketingAccountCode')]:
            'Carga el código de pago: Sabre lo exige para emitir a cuenta (ON_ACCOUNT).',
        }
      : {};
  },
  // BYOC PURO: cero process.env en SabreProviderFactory. Sin cuenta resoluble queda AUSENTE,
  // no en modo mock — un tenant cotizando fixtures le pasa precios inventados a un cliente.
  fallsBackToPlatformCredentials: false,
};

/**
 * Único endpoint que TBO publica sin TLS, y sólo para pruebas (manual de la API, p. 7). Es el que
 * usa el ACL cuando una cuenta de test no trae URL (`TBO_BASE_URLS.test` en
 * `providers/tbo-hotels/src/config.ts`); se repite acá porque el panel no importa el ACL.
 */
const TBO_TEST_BASE_URL = 'http://api.tbotechnology.in/TBOHolidays_HotelAPI';

function parsedUrl(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

function withoutTrailingSlash(pathname: string): string {
  return pathname.replace(/\/+$/, '');
}

/**
 * Las reglas de transporte de TBO (D-TBO-30 A) tal como las aplica el API al guardar. Se repiten
 * acá sólo para decirlas ANTES del viaje, junto al campo: la autoridad sigue siendo el API, que
 * valida con el mismo esquema con el que el ACL construye el adapter.
 */
function tboDraftIssues(payload: ProviderAccountPayload): Readonly<Record<string, string>> {
  const issues: Record<string, string> = {};
  const environment = payload.config['environment'];
  const raw = payload.config['baseUrl'];
  const baseUrlKey = fieldKey('config', 'baseUrl');

  if (payload.credentials['username']?.includes(':')) {
    issues[fieldKey('credentials', 'username')] =
      'El usuario no puede contener «:». La autenticación de TBO separa usuario y contraseña con ese carácter.';
  }

  if (raw === undefined) {
    if (environment === 'live') {
      issues[baseUrlKey] =
        'En Producción la URL base es obligatoria: TBO no la publica y no hay valor por defecto, para que una credencial de producción nunca termine en el entorno de pruebas.';
    }
    return issues;
  }

  const url = parsedUrl(raw);
  // Una URL que no parsea ya la marca la regla `url` del campo, con su propio mensaje.
  if (url === null) return issues;

  const test = new URL(TBO_TEST_BASE_URL);
  const isTestEndpoint =
    url.host === test.host &&
    withoutTrailingSlash(url.pathname).toLowerCase() ===
      withoutTrailingSlash(test.pathname).toLowerCase();

  if (url.username !== '' || url.password !== '') {
    issues[baseUrlKey] =
      'La URL no puede llevar usuario ni contraseña: quedarían escritos en cualquier registro de la URL.';
  } else if (url.search !== '' || url.hash !== '') {
    issues[baseUrlKey] =
      'La URL no puede llevar «?…» ni «#…»: a esa base se le agrega el nombre de cada operación.';
  } else if (environment === 'live' && isTestEndpoint) {
    issues[baseUrlKey] =
      'Una cuenta de Producción no puede apuntar al entorno de pruebas de TBO. Carga la URL de producción que te entregó TBO.';
  } else if (url.protocol === 'http:' && environment === 'live') {
    issues[baseUrlKey] =
      'En Producción la URL tiene que empezar con https://: la contraseña de producción no puede viajar sin cifrar.';
  } else if (url.protocol === 'http:' && url.host !== test.host) {
    issues[baseUrlKey] =
      'http:// sólo se admite para el entorno de pruebas que publica TBO (api.tbotechnology.in). Para cualquier otro host usa https://.';
  }
  return issues;
}

function tboDraftWarnings(payload: ProviderAccountPayload): readonly Notice[] {
  if (payload.config['environment'] !== 'test') return [];
  const url = parsedUrl(payload.config['baseUrl'] ?? TBO_TEST_BASE_URL);
  if (url?.protocol !== 'http:') return [];
  return [
    {
      tone: 'warn',
      title: 'Las credenciales de test viajan sin cifrar',
      body: 'TBO publica su entorno de pruebas sólo por http://, así que el usuario y la contraseña de test viajan legibles por internet en cada llamada. Usa credenciales exclusivas de test, nunca las de producción. En Producción la plataforma exige https://.',
    },
  ];
}

/**
 * TBO Holidays, hoteles (docs/tbo/08 RF-37 y RF-01; D-TBO-03 A y D-TBO-30 A).
 *
 *  - Usuario y contraseña van SÓLO en `credentials` (cifrado): el factory no los lee de `config`, y
 *    el API rechaza cualquiera de los dos en `config`. La contraseña es `verbatim` (Q-06).
 *  - `environment` y `baseUrl` van en `config`. En Producción la URL es obligatoria y sin default.
 *  - Sin fallback de plataforma: sin cuenta resoluble TBO queda AUSENTE de las búsquedas.
 *  - Sólo la cargan la plataforma o un consolidador; las agencias la heredan. El factory deja a TBO
 *    ausente con una cuenta de agencia mientras Q-77 siga abierta, así que ofrecerle el alta a una
 *    agencia sería invitarla a cargar una cuenta que no se va a usar.
 */
const TBO_HOTELS: ProviderForm = {
  label: 'TBO Holidays',
  note: 'TBO autentica cada llamada con el usuario y la contraseña de API que te entrega TBO. La cuenta se carga una sola vez en el consolidador y la heredan las agencias de su red. Nace en Sandbox: se guarda cifrada pero no habilita TBO en ninguna búsqueda. Cuando la credencial esté verificada, promuévela: abre Editar y guárdala con estado Activo (usuario y contraseña se conservan). Activo es necesario pero no alcanza: mientras no se conozca el costo por búsqueda, la plataforma además enciende TBO agencia por agencia, y sin ese permiso TBO no aparece aunque la cuenta esté activa. Al pasar de test a producción reemplaza esta misma cuenta, con la misma etiqueta, en vez de crear otra.',
  credentials: [
    {
      key: 'username',
      label: 'Usuario de API',
      required: true,
      requiredMessage:
        'El usuario es obligatorio: TBO autentica cada llamada con usuario y contraseña.',
      help: 'El usuario que TBO asignó a tu cuenta de API. Se guarda cifrado y no se muestra de vuelta.',
    },
    {
      key: 'password',
      label: 'Contraseña',
      secret: true,
      required: true,
      verbatim: true,
      requiredMessage: 'La contraseña es obligatoria: sin ella TBO rechaza cada llamada.',
      help: 'Se guarda cifrada tal cual la escribes, espacios incluidos, y no se muestra de vuelta. Para rotarla, edita la cuenta y escribe sólo la nueva.',
    },
  ],
  config: [
    {
      key: 'environment',
      label: 'Entorno',
      required: true,
      defaultValue: 'test',
      options: [
        { value: 'test', label: 'Test (certificación)' },
        { value: 'live', label: 'Producción' },
      ],
      help: 'Test usa el entorno de pruebas que TBO publica. Producción usa las credenciales y la URL que TBO entrega al aprobar la certificación.',
    },
    {
      key: 'baseUrl',
      label: 'URL base',
      url: true,
      placeholder: 'https://…/HotelAPI',
      help: `Obligatoria en Producción: TBO no la publica y no hay valor por defecto. En Test, vacía usa ${TBO_TEST_BASE_URL}.`,
    },
  ],
  // D-TBO-03 A: BYOC puro, sin credenciales de plataforma a las que caer.
  fallsBackToPlatformCredentials: false,
  ownerRestriction: {
    tenantTypes: ['platform', 'consolidator'],
    explanation:
      'TBO Holidays opera sólo con la cuenta del consolidador, que heredan las agencias de su red. Una cuenta propia de agencia no se usa: deja a TBO fuera de sus búsquedas. Si esta agencia tiene una, guárdala Deshabilitada para volver a heredar la del consolidador.',
  },
  initialStatus: 'sandbox',
  draftIssues: tboDraftIssues,
  draftWarnings: tboDraftWarnings,
};

/** Los entornos que publica Despegar (docs/despegar/01 § Conexión). */
export const DESPEGAR_BASE_URLS = {
  sandbox: 'https://api-dev.despegar.com/v3',
  uat: 'https://apis-uat.despegar.com/v3',
  prod: 'https://api.despegar.com/v3',
} as const;

/**
 * Despegar / HotelDO, hoteles (docs/despegar/01 y 02).
 *
 *  - La api key va SÓLO en `credentials` (cifrada). Despegar autentica con el header `x-apikey`.
 *  - Los datos de facturación de la agencia titular también van cifrados: Despegar los exige para
 *    reservar a cuenta corriente, y llevan un documento fiscal.
 *  - El entorno es la `baseUrl` (sandbox, UAT o producción).
 *  - Sin cuenta, la plataforma puede buscar con su propia clave, pero sólo una cuenta cargada aquí
 *    reserva por órdenes.
 */
const DESPEGAR_HOTELS: ProviderForm = {
  label: 'Despegar Hoteles (HotelDO)',
  note: 'Despegar autentica cada llamada con la API key que entrega al dar de alta la cuenta (una para pruebas y otra para producción). Para reservar a cuenta corriente, Despegar factura a nombre de la agencia titular: carga sus datos fiscales. Nace en Sandbox: cuando la credencial esté verificada, edítala y guárdala con estado Activo.',
  credentials: [
    {
      key: 'apiKey',
      label: 'API key',
      secret: true,
      required: true,
      requiredMessage: 'La API key es obligatoria: Despegar rechaza cada llamada sin ella.',
      help: 'Se guarda cifrada y no se muestra de vuelta.',
    },
    {
      key: 'invoiceFiscalStatus',
      label: 'Condición fiscal',
      defaultValue: 'PERSONA_JURIDICA',
      options: [
        { value: 'PERSONA_JURIDICA', label: 'Persona jurídica (empresa)' },
        { value: 'PERSONA_FISICA', label: 'Persona física' },
      ],
      help: 'A nombre de quién factura Despegar las reservas a cuenta corriente.',
    },
    { key: 'invoiceIdType', label: 'Tipo de documento fiscal', placeholder: 'NIT, RUC, CNPJ…' },
    { key: 'invoiceIdNumber', label: 'Número de documento fiscal', maxLength: 40 },
    { key: 'invoiceFiscalName', label: 'Razón social', maxLength: 200 },
    { key: 'invoiceCityId', label: 'Ciudad (id de Despegar)', placeholder: '2345' },
    { key: 'invoiceStreet', label: 'Calle de la dirección fiscal', maxLength: 200 },
    { key: 'invoiceStreetNumber', label: 'Número de la dirección fiscal', maxLength: 20 },
    { key: 'invoiceZipCode', label: 'Código postal', maxLength: 20 },
  ],
  config: [
    {
      key: 'baseUrl',
      label: 'Entorno',
      required: true,
      defaultValue: DESPEGAR_BASE_URLS.sandbox,
      options: [
        { value: DESPEGAR_BASE_URLS.sandbox, label: 'Sandbox (certificación)' },
        { value: DESPEGAR_BASE_URLS.uat, label: 'UAT' },
        { value: DESPEGAR_BASE_URLS.prod, label: 'Producción' },
      ],
      help: 'Las reservas de certificación se hacen en Sandbox. Producción usa la API key de producción.',
    },
    {
      key: 'paymentType',
      label: 'Forma de pago a Despegar',
      defaultValue: 'CURRENT_ACCOUNT',
      options: [
        { value: 'CURRENT_ACCOUNT', label: 'Cuenta corriente' },
        { value: 'DEFERRED', label: 'Pago diferido (si Despegar lo habilitó)' },
      ],
    },
    { key: 'countryCode', label: 'País del punto de venta', placeholder: 'CO', maxLength: 2 },
    {
      key: 'language',
      label: 'Idioma del contenido',
      defaultValue: 'ES',
      options: [
        { value: 'ES', label: 'Español' },
        { value: 'PT', label: 'Portugués' },
        { value: 'EN', label: 'Inglés' },
      ],
    },
  ],
  initialStatus: 'sandbox',
  draftIssues: despegarDraftIssues,
  // Su factory cae a `DESPEGAR_API_KEY` de la plataforma para buscar.
  fallsBackToPlatformCredentials: true,
};

/** Sin documento fiscal no hay reserva a cuenta corriente: o los datos completos, o ninguno. */
function despegarDraftIssues(payload: ProviderAccountPayload): Readonly<Record<string, string>> {
  const c = payload.credentials;
  const issues: Record<string, string> = {};
  const anyInvoice = ['invoiceIdType', 'invoiceIdNumber', 'invoiceFiscalName'].some(
    (k) => (c[k] ?? '').trim() !== '',
  );
  if (anyInvoice) {
    if ((c['invoiceIdType'] ?? '').trim() === '') {
      issues[fieldKey('credentials', 'invoiceIdType')] =
        'Falta el tipo de documento: Despegar lo exige con el número.';
    }
    if ((c['invoiceIdNumber'] ?? '').trim() === '') {
      issues[fieldKey('credentials', 'invoiceIdNumber')] =
        'Falta el número de documento fiscal de la agencia.';
    }
  }
  const country = payload.config['countryCode'];
  if (country !== undefined && !/^[A-Za-z]{2}$/.test(country)) {
    issues[fieldKey('config', 'countryCode')] =
      'El país va en dos letras (ISO 3166-1), por ejemplo CO, PE o BR.';
  }
  return issues;
}

export const PROVIDERS: Readonly<Record<string, ProviderForm>> = {
  'latam-ndc': LATAM_NDC,
  'agent-cars': AGENT_CARS,
  sabre: SABRE,
  travelport: TRAVELPORT,
  'tbo-hotels': TBO_HOTELS,
  'despegar-hotels': DESPEGAR_HOTELS,
};

/** ¿Este nodo puede cargar su propia cuenta del proveedor? Sin restricción declarada, sí. */
export function canOwnAccount(form: ProviderForm, tenantType: string): boolean {
  return (
    form.ownerRestriction === undefined || form.ownerRestriction.tenantTypes.includes(tenantType)
  );
}

/** Los formularios que se le ofrecen a un nodo para dar de ALTA una cuenta propia. */
export function providerFormsForNode(
  tenantType: string,
): readonly (readonly [string, ProviderForm])[] {
  return Object.entries(PROVIDERS).filter(([, form]) => canOwnAccount(form, tenantType));
}

/**
 * El aviso para un nodo que tiene —o abre— una cuenta que no puede ser suya. `null` cuando puede.
 * Una cuenta así existe si se cargó por API: el panel no la ofrece, pero tampoco puede esconderla.
 */
export function ownershipNotice(form: ProviderForm, tenantType: string): Notice | null {
  if (form.ownerRestriction === undefined || canOwnAccount(form, tenantType)) return null;
  return {
    tone: 'warn',
    title: `Este nodo no puede operar ${form.label} con cuenta propia`,
    body: form.ownerRestriction.explanation,
  };
}

/** Avisos del borrador que no impiden guardar. Se calculan sobre lo que se va a mandar. */
export function draftWarnings(form: ProviderForm, draft: DraftSections): readonly Notice[] {
  return form.draftWarnings?.(buildProviderAccountPayload(form, draft)) ?? [];
}

/**
 * Sin fallback, a propósito. La versión anterior caía a LATAM NDC ante un código desconocido y
 * pintaba SUS campos: el operador cargaba API Key y API Secret creyendo que configuraba otro
 * proveedor, la cuenta se guardaba con la forma de credencial equivocada y el fallo recién
 * aparecía en la primera búsqueda. Con un proveedor de vuelos era invisible; con tres es una
 * fuga de credenciales al formulario del proveedor que no es.
 */
export function providerFormFor(code: string): ProviderForm | undefined {
  return PROVIDERS[code];
}

export function providerFields(
  form: ProviderForm,
  section: ProviderSection,
): readonly ProviderField[] {
  return section === 'credentials' ? form.credentials : form.config;
}

/** Clave estable de un campo dentro del formulario: `credentials` y `config` pueden repetir `key`. */
export function fieldKey(section: ProviderSection, key: string): string {
  return `${section}.${key}`;
}

export interface DraftSections {
  readonly credentials: Readonly<Record<string, string>>;
  readonly config: Readonly<Record<string, string>>;
}

export interface DraftValidation {
  readonly ok: boolean;
  /** `credentials.epr` → mensaje. Vacío cuando `ok`. */
  readonly fieldErrors: Readonly<Record<string, string>>;
  /** Resumen anunciable con `role="alert"`; `null` cuando `ok`. */
  readonly summary: string | null;
}

/**
 * Valor efectivo de un campo: lo tecleado —recortado, salvo en un campo `verbatim`— o su default
 * declarado. Sólo espacios cuenta como vacío también en un campo `verbatim`: el API lo cuenta así.
 */
function effectiveValue(field: ProviderField, raw: string | undefined): string {
  const typed = raw ?? '';
  if (typed.trim().length > 0) return field.verbatim === true ? typed : typed.trim();
  return field.defaultValue ?? '';
}

/**
 * Absoluta **y** http(s). Las dos mitades hacen falta: `new URL()` acepta cualquier esquema, así
 * que sin el filtro de protocolo un `javascript:…` o un `file:///…` pasarían por "URL válida" y
 * acabarían guardados como host del proveedor.
 */
function isAbsoluteHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Primer problema del campo, o `null`. El orden importa: "falta" antes que "está mal". */
function fieldIssue(field: ProviderField, value: string): string | null {
  if (value.length === 0) {
    if (!field.required) return null;
    return field.requiredMessage ?? `${field.label} es obligatorio.`;
  }
  if (field.options && !field.options.some((o) => o.value === value)) {
    return `${field.label}: elige una de las opciones disponibles.`;
  }
  if (field.minLength !== undefined && value.length < field.minLength) {
    return `${field.label} necesita al menos ${field.minLength} caracteres.`;
  }
  if (field.maxLength !== undefined && value.length > field.maxLength) {
    return `${field.label} admite como máximo ${field.maxLength} caracteres.`;
  }
  if (field.url === true && !isAbsoluteHttpUrl(value)) {
    return `${field.label} tiene que ser una URL completa (https://…).`;
  }
  return null;
}

/**
 * Valida el borrador contra la forma declarada del proveedor. Es la puerta que evita que una
 * credencial inservible se guarde cifrada y falle recién en la primera cotización.
 */
export function validateProviderDraft(
  form: ProviderForm,
  draft: DraftSections,
  options: { readonly editing?: boolean } = {},
): DraftValidation {
  const fieldErrors: Record<string, string> = {};
  // Al editar, una credencial vacía = conservar la guardada: sólo se valida lo que se tecleó, y el
  // API valida la cuenta entera con las guardadas más lo nuevo.
  const editing = options.editing === true;
  const typed = editing ? typedCredentials(form, draft) : null;

  for (const field of form.credentials) {
    if (typed !== null && typed[field.key] === undefined) continue;
    const value = typed?.[field.key] ?? effectiveValue(field, draft.credentials[field.key]);
    const issue = fieldIssue(field, value);
    if (issue !== null) fieldErrors[fieldKey('credentials', field.key)] = issue;
  }
  for (const field of form.config) {
    const issue = fieldIssue(field, effectiveValue(field, draft.config[field.key]));
    if (issue !== null) fieldErrors[fieldKey('config', field.key)] = issue;
  }

  // Las reglas entre campos van después y no pisan: el problema propio del campo es más concreto.
  // Al editar, una regla sobre una credencial que no se tecleó no se puede juzgar desde aquí —la
  // guardada no se ve—: la aplica el API sobre la cuenta combinada.
  const payload = buildProviderAccountPayload(form, draft);
  const crossField =
    form.draftIssues?.(typed === null ? payload : { credentials: typed, config: payload.config }) ??
    {};
  for (const [key, message] of Object.entries(crossField)) {
    if (typed !== null && key.startsWith('credentials.')) {
      if (typed[key.slice('credentials.'.length)] === undefined) continue;
    }
    fieldErrors[key] ??= message;
  }

  const messages = Object.values(fieldErrors);
  const first = messages[0];
  if (first === undefined) {
    // `UpsertProviderAccountSchema` rechaza `credentials: {}` con «credentials must not be empty».
    // Sin este corte, el caso más común de la edición —abrir una cuenta sólo para cambiarle el
    // estado y no tocar nada más— sale de viaje y vuelve como un 400 crudo del API. Se mira el
    // PAYLOAD y no el borrador porque es literalmente lo que se manda: un campo con sólo espacios
    // pasa el borrador y llega al API como cuerpo vacío igual.
    if (!editing && Object.keys(payload.credentials).length === 0) {
      return {
        ok: false,
        fieldErrors: {},
        summary:
          'Carga al menos una credencial: una cuenta nueva no se puede guardar con las credenciales vacías.',
      };
    }
    return { ok: true, fieldErrors: {}, summary: null };
  }

  return {
    ok: false,
    fieldErrors,
    summary:
      messages.length === 1 ? first : `Revisa ${messages.length} campos antes de guardar. ${first}`,
  };
}

/**
 * Las credenciales que el operador tecleó, SIN defaults: al editar, un campo sin tocar no es «el
 * valor por defecto», es «el que ya está guardado». Mandar el default pisaría el guardado (la
 * condición fiscal de Despegar, por ejemplo) con un valor que nadie eligió.
 */
export function typedCredentials(form: ProviderForm, draft: DraftSections): Record<string, string> {
  const out: Record<string, string> = {};
  for (const field of form.credentials) {
    const raw = draft.credentials[field.key] ?? '';
    if (raw.trim().length === 0) continue;
    out[field.key] = field.verbatim === true ? raw : raw.trim();
  }
  return out;
}

/** La parte del cuerpo del `POST` que lleva las credenciales. */
export type CredentialsForSave =
  /** Alta: la cuenta entera. */
  | { readonly credentials: Record<string, string> }
  /** Edición: se conservan las guardadas y, si viene `credentials`, esos campos las reemplazan. */
  | { readonly keepCredentials: true; readonly credentials?: Record<string, string> };

/**
 * Qué credenciales se mandan al guardar. Al editar se conservan las guardadas y sólo viajan los
 * campos tecleados: cambiar los datos de facturación no obliga a volver a pegar la API key.
 */
export function credentialsForSave(
  form: ProviderForm,
  draft: DraftSections,
  editing: boolean,
): CredentialsForSave {
  if (!editing) return { credentials: buildProviderAccountPayload(form, draft).credentials };
  const changed = typedCredentials(form, draft);
  return Object.keys(changed).length === 0
    ? { keepCredentials: true }
    : { keepCredentials: true, credentials: changed };
}

/**
 * Arma el cuerpo del `POST`, quedándose SÓLO con los campos declarados por el proveedor elegido.
 *
 * El filtrado no es cosmético: el formulario conserva lo tecleado al cambiar de proveedor en el
 * `select`, y sin este filtro un `apiKey` de LATAM acabaría dentro del blob cifrado de la cuenta
 * de Sabre — un secreto guardado en la cuenta del proveedor que no es.
 *
 * Los campos vacíos se omiten en vez de mandarse como `""`: `config` es un JSONB que se devuelve
 * por el listado, y una clave vacía es ruido que después hay que interpretar.
 */
export function buildProviderAccountPayload(
  form: ProviderForm,
  draft: DraftSections,
): ProviderAccountPayload {
  const credentials: Record<string, string> = {};
  const config: Record<string, string> = {};
  const target: Record<ProviderSection, Record<string, string>> = { credentials, config };

  for (const section of ['credentials', 'config'] as const) {
    for (const field of providerFields(form, section)) {
      const value = effectiveValue(field, draft[section][field.key]);
      if (value.length > 0) target[section][field.key] = value;
    }
  }

  return { credentials, config };
}

/** Lo que el editor de una cuenta tiene cargado en un momento dado. */
export interface AccountEditorDraft {
  /** Etiqueta en crudo, tal y como está en el estado del editor. */
  readonly label: string;
  readonly status: ProviderAccountStatus;
  readonly isInheritable: boolean;
  readonly sections: DraftSections;
}

function sameStrings(a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>) {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

/**
 * ¿Cerrar el editor pierde algo? Es lo que decide si Escape o Cancelar piden confirmación.
 *
 * Se compara lo que se MANDARÍA y no lo tecleado: elegir en un select el valor que ya tenía por
 * defecto, o escribir un espacio y borrarlo, no es un cambio, y pedir confirmación por eso enseña a
 * descartar el aviso sin leerlo. Una credencial tecleada sí lo es siempre: no se precargan, así que
 * cualquier credencial en el borrador es trabajo que se pierde al cerrar.
 */
export function accountDraftChanged(
  form: ProviderForm,
  before: AccountEditorDraft,
  after: AccountEditorDraft,
): boolean {
  if (normalizeAccountLabel(before.label) !== normalizeAccountLabel(after.label)) return true;
  if (before.status !== after.status || before.isInheritable !== after.isInheritable) return true;
  const a = buildProviderAccountPayload(form, before.sections);
  const b = buildProviderAccountPayload(form, after.sections);
  return !sameStrings(a.credentials, b.credentials) || !sameStrings(a.config, b.config);
}

/* ---------- cartelería: estado y herencia ---------- */

export type NoticeTone = 'warn' | 'ok' | 'muted';

export interface Notice {
  readonly tone: NoticeTone;
  readonly title: string;
  readonly body: string;
}

/**
 * Lo que significa cada estado EN TÉRMINOS DE SI EL PROVEEDOR FUNCIONA, que es la pregunta que
 * el operador se está haciendo y que la etiqueta "sandbox" no responde.
 */
export function statusNotice(status: ProviderAccountStatus): Notice {
  switch (status) {
    case 'active':
      return {
        tone: 'ok',
        title: 'Activo: es el único estado que habilita el proveedor',
        // No dice "empieza a cotizar": estar activa es condición necesaria, no suficiente. La
        // credencial puede estar incompleta y el ACL dejar al proveedor ausente sin decir nada.
        body: 'La resolución de credenciales sólo mira cuentas activas: al guardar, ésta pasa a ser la cuenta que resuelve esta agencia. Que además aparezca en las búsquedas depende de que las credenciales estén completas, y eso no se comprueba al guardar.',
      };
    case 'sandbox':
      return {
        tone: 'warn',
        title: 'Sandbox NO habilita el proveedor',
        // Dice qué le pasa a ESTA cuenta, no qué le pasa al proveedor: la agencia puede seguir
        // resolviendo por otra cuenta propia activa o por la de un ancestro heredable.
        body: 'La credencial se guarda cifrada, pero la resolución la ignora: esta cuenta no va a habilitar nada y no vas a ver ningún error explicando por qué. Para promoverla, edítala y guárdala con estado Activo: las credenciales guardadas se conservan.',
      };
    case 'disabled':
      return {
        tone: 'muted',
        title: 'Deshabilitado: la cuenta queda guardada pero fuera de servicio',
        body: 'Igual que Sandbox, la resolución la ignora. Si un ancestro tiene una cuenta activa y heredable de este proveedor, la agencia vuelve a cotizar con la del ancestro.',
      };
  }
}

/** Etiqueta que aplica el API cuando el cuerpo no manda ninguna (`label ?? 'default'`). */
export const DEFAULT_ACCOUNT_LABEL = 'default';

/**
 * La etiqueta tal y como va a quedar guardada.
 *
 * Existe porque la etiqueta NO es un adorno: el upsert es por `(tenant_id, provider_code, label)`,
 * así que decide si una cuenta nueva se crea al lado de la que hay o PISA la que hay. Que el aviso
 * y el `POST` normalicen distinto es exactamente el fallo que este módulo tiene que hacer
 * imposible: un campo vacío se guardaba como `default` —pisando la cuenta activa— mientras el
 * aviso, mirando la cadena vacía, decía "no cambia la cuenta que está en uso".
 */
export function normalizeAccountLabel(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : DEFAULT_ACCOUNT_LABEL;
}

/**
 * Qué le pasa a la herencia al guardar. `null` en `resolved` = hoy no resuelve ninguna cuenta
 * para este proveedor (ni propia ni heredada).
 */
interface InheritanceContext {
  readonly resolved: ResolvedAccountRef | null;
  readonly nextStatus: ProviderAccountStatus;
  /** Ya normalizada con {@link normalizeAccountLabel}: la misma que va a viajar en el `POST`. */
  readonly nextLabel: string;
}

/** La cuenta que `resolve_provider_account` devuelve hoy para este tenant y proveedor. */
export interface ResolvedAccountRef {
  readonly inherited: boolean;
  readonly label: string;
}

export type InheritanceEffect =
  /** Hoy hereda del padre; al guardar activa, pasa a usar la propia. */
  | 'overrides-inherited'
  /** Hoy hereda del padre y lo va a seguir haciendo: sandbox/disabled no resuelven. */
  | 'keeps-inherited'
  /** No resolvía nada; esta cuenta activa pasa a ser la que resuelve. */
  | 'first-own'
  /** Ya tenía cuenta propia activa CON ESTA MISMA ETIQUETA: el upsert la pisa de verdad. */
  | 'replaces-own'
  /** Ya tenía cuenta propia activa con OTRA etiqueta: quedan dos activas y el desempate no existe. */
  | 'rivals-own'
  /** Ya tenía cuenta propia activa CON ESTA MISMA ETIQUETA y se guarda inactiva: la apaga. */
  | 'downgrades-own'
  /** Ya tiene otra cuenta propia activa con otra etiqueta; ésta, inactiva, no la toca. */
  | 'keeps-own'
  /** Guardar inactiva sin nada resuelto: no cambia nada operativo. */
  | 'no-effect';

/**
 * Se deduce del mismo criterio que aplica `resolve_provider_account` (migración 0012):
 *
 * ```sql
 * ORDER BY nlevel(t.path) DESC
 * LIMIT 1
 * ```
 *
 * El único criterio de orden es la PROFUNDIDAD DEL TENANT dueño. Eso ordena propia-vs-heredada
 * (la propia cuelga más abajo), pero entre dos cuentas del MISMO tenant las dos filas empatan y
 * la consulta no tiene desempate: Postgres devuelve la que quiera. De ahí `rivals-own`, separado
 * de `replaces-own`: sólo la misma etiqueta reemplaza de verdad, porque el upsert es por
 * `(tenant, provider_code, label)` y sobrescribe esa fila. Con otra etiqueta no se reemplaza
 * nada — se añade una segunda cuenta activa y deja de saberse cuál se usa.
 */
function inheritanceEffect(ctx: InheritanceContext): InheritanceEffect {
  const active = statusEnablesProvider(ctx.nextStatus);
  const resolved = ctx.resolved;

  if (resolved === null) return active ? 'first-own' : 'no-effect';
  if (resolved.inherited) return active ? 'overrides-inherited' : 'keeps-inherited';

  const sameRow = resolved.label === ctx.nextLabel;
  if (active) return sameRow ? 'replaces-own' : 'rivals-own';
  return sameRow ? 'downgrades-own' : 'keeps-own';
}

interface InheritanceNames {
  readonly tenantName: string;
  /** Nombre del tenant dueño de la cuenta heredada, si se conoce. */
  readonly ownerName: string;
  readonly providerLabel: string;
  /** Etiqueta normalizada de la cuenta que se está por guardar. */
  readonly nextLabel: string;
  /** Etiqueta de la cuenta que resuelve hoy; `null` cuando no resuelve ninguna. */
  readonly resolvedLabel: string | null;
  /** Ver `ProviderForm.fallsBackToPlatformCredentials`. Decide si «sin cuenta no aparece» es cierto. */
  readonly fallsBackToPlatform: boolean;
}

/** El efecto, redactado para alguien que no conoce el modelo interno. */
function inheritanceMessage(effect: InheritanceEffect, names: InheritanceNames): Notice {
  const { tenantName, ownerName, providerLabel, nextLabel, resolvedLabel } = names;
  switch (effect) {
    case 'overrides-inherited':
      return {
        tone: 'warn',
        title: `${tenantName} va a dejar de usar las credenciales de ${ownerName}`,
        body: `Hoy ${tenantName} cotiza ${providerLabel} con la cuenta de ${ownerName}. Al guardar ésta como Activa, pasa a resolver la suya propia —cuelga más abajo en el árbol, así que gana— y la heredada deja de aplicarse. Si la borras más adelante, vuelve a heredar.`,
      };
    case 'keeps-inherited':
      return {
        tone: 'muted',
        title: `${tenantName} sigue usando las credenciales de ${ownerName}`,
        body: `Guardada en un estado que no habilita el proveedor, esta cuenta no reemplaza a la heredada: ${tenantName} sigue cotizando ${providerLabel} con la cuenta de ${ownerName}.`,
      };
    case 'first-own':
      return {
        tone: 'ok',
        title: `${providerLabel} pasa a resolver para ${tenantName}`,
        // Esta pantalla garantiza QUÉ CUENTA RESUELVE. No garantiza que el proveedor aparezca en
        // la búsqueda, y por eso no lo promete: hace falta además que la credencial esté completa
        // y que el proveedor esté habilitado en la plataforma (`PLATFORM_DEFAULT_FLIGHT_PROVIDERS`
        // y su `callPolicy`), dos interruptores del servidor que este panel ni ve ni controla.
        body:
          `Hoy ${tenantName} no resuelve ninguna cuenta de ${providerLabel} —ni propia ni heredada—. ` +
          (names.fallsBackToPlatform
            ? `${providerLabel} puede estar cotizando igual con las credenciales de la plataforma. `
            : `${providerLabel} no aparece en las búsquedas de ${tenantName}. `) +
          `Al guardar, ésta pasa a ser la cuenta que resuelve. Que además aparezca en la búsqueda depende de que las credenciales estén completas y de que el proveedor esté habilitado en la plataforma.`,
      };
    case 'replaces-own':
      return {
        tone: 'warn',
        title: `Reemplaza la cuenta «${nextLabel}», que es la que está en uso`,
        body: `${tenantName} ya cotiza ${providerLabel} con su cuenta propia «${nextLabel}». Guardar con esa misma etiqueta SOBRESCRIBE esa cuenta: las credenciales de ahora se pierden y quedan éstas. Si querías conservarla, cambia la etiqueta.`,
      };
    case 'rivals-own':
      return {
        tone: 'warn',
        title: `${tenantName} va a quedar con dos cuentas activas de ${providerLabel}`,
        // La afirmación honesta: NO sabemos cuál gana. La resolución sólo desempata por
        // profundidad del tenant, y dos cuentas del mismo tenant empatan.
        body: `Hoy resuelve la cuenta propia «${resolvedLabel ?? DEFAULT_ACCOUNT_LABEL}» y ésta se guarda como «${nextLabel}», así que quedan las dos activas. Esto NO reemplaza a la que está en uso: la resolución sólo desempata por nivel en el árbol, y entre dos cuentas de la misma agencia no hay criterio — no podemos decirte cuál va a usar. Si lo que quieres es reemplazarla, guarda con la etiqueta «${resolvedLabel ?? DEFAULT_ACCOUNT_LABEL}»; si quieres convivir con las dos, desactiva una.`,
      };
    case 'downgrades-own':
      return {
        tone: 'warn',
        title: `Vas a sacar de servicio la cuenta de ${providerLabel} que ${tenantName} usa hoy`,
        // No promete que el proveedor desaparezca: puede caer a otra cuenta propia activa o a la
        // de un ancestro heredable, y esta pantalla no sabe si alguna de las dos existe.
        body:
          `Estás reguardando la cuenta propia «${nextLabel}», que hoy es la que resuelve, en un estado que no habilita el proveedor. Al guardar deja de estar en uso: ${tenantName} va a caer en la que siga —otra cuenta propia activa, o la de un ancestro heredable— y, si no hay ninguna, ` +
          (names.fallsBackToPlatform
            ? `${providerLabel} pasa a depender de las credenciales de la plataforma.`
            : `${providerLabel} deja de aparecer en sus búsquedas.`),
      };
    case 'keeps-own':
      return {
        tone: 'muted',
        title: 'No cambia la cuenta que está en uso',
        body: `${tenantName} seguirá cotizando ${providerLabel} con su cuenta propia «${resolvedLabel ?? DEFAULT_ACCOUNT_LABEL}»: ésta se guarda con otra etiqueta («${nextLabel}») y en un estado que no habilita el proveedor.`,
      };
    case 'no-effect':
      return {
        tone: 'muted',
        title: 'Se guarda, pero no habilita nada todavía',
        body: `${providerLabel} sigue sin resolver ninguna cuenta para ${tenantName}. Guarda con estado Activo cuando quieras que ésta sea la cuenta que resuelve.`,
      };
  }
}

/* ---------- editar una cuenta ya guardada ---------- */

/**
 * Una cuenta tal y como la devuelve `GET /provider-accounts`.
 *
 * `config` llega YA saneada por el servidor (`safeConfigView`): sólo trae las claves que el
 * proveedor declaró seguras. De las demás llegan los NOMBRES en `redactedConfigKeys` y nada más,
 * y ese detalle es la mitad de por qué {@link prefillFromAccount} tiene que declarar pérdidas.
 */
export interface SavedAccountView {
  readonly label: string;
  readonly status: string;
  readonly isInheritable: boolean;
  readonly config: Record<string, unknown>;
  readonly redactedConfigKeys?: readonly string[];
}

export interface AccountPrefill {
  readonly label: string;
  readonly status: ProviderAccountStatus;
  readonly isInheritable: boolean;
  /** Sección `config` del borrador. NO hay sección `credentials`: ver {@link prefillFromAccount}. */
  readonly config: Readonly<Record<string, string>>;
  /**
   * Claves de `config` que la cuenta guardada tiene y que este formulario NO va a reenviar. Como
   * el upsert reemplaza la `config` entera, al guardar desaparecen. NOMBRES, nunca valores.
   */
  readonly droppedConfigKeys: readonly string[];
}

/**
 * La mitad NO SECRETA de una cuenta guardada, lista para recargar el formulario.
 *
 * No devuelve `credentials` y no es una omisión que se pueda arreglar: el blob va cifrado y ni el
 * listado ni `/resolve` lo devuelven. Editar, por tanto, es volver a cargar la cuenta entera. Lo
 * que sí se recupera —etiqueta, estado, herencia y la `config` visible— es la diferencia entre
 * eso y empezar de cero.
 *
 * Todo lo que no se pueda recargar sale por `droppedConfigKeys` en vez de desaparecer callado: el
 * upsert pisa la `config` completa, así que una clave que no se reenvía es una clave borrada.
 * Cae ahí lo que el servidor no devolvió (`redactedConfigKeys`), lo que este formulario no declara
 * —`callPolicy` o `mock` de una cuenta cargada por API, que `buildProviderAccountPayload` filtra— y
 * lo que no es texto: recargar `mock: true` como `"true"` lo convertiría en un string y la cuenta
 * pasaría de simulada a real sin que nadie lo pidiera.
 */
export function prefillFromAccount(form: ProviderForm, account: SavedAccountView): AccountPrefill {
  const loadable = new Map(
    form.config.filter((field) => field.secret !== true).map((field) => [field.key, field]),
  );
  const config: Record<string, string> = {};
  const dropped = new Set<string>(account.redactedConfigKeys ?? []);

  for (const [key, raw] of Object.entries(account.config)) {
    if (!loadable.has(key) || typeof raw !== 'string') {
      dropped.add(key);
      continue;
    }
    // Una cadena vacía no se precarga y tampoco se anuncia como pérdida: no hay nada que perder.
    if (raw.trim().length > 0) config[key] = raw;
  }

  return {
    label: account.label,
    // El CHECK de la migración 0012 sólo admite estos tres. Otra cosa sería un API más nuevo que
    // este panel; `sandbox` es el único de los tres que no habilita nada, y el select lo muestra.
    status: isProviderAccountStatus(account.status) ? account.status : 'sandbox',
    isInheritable: account.isInheritable,
    config,
    droppedConfigKeys: [...dropped].sort(),
  };
}

export type EditOutcome =
  /** Misma etiqueta: el upsert reescribe esa fila. Es editar de verdad. */
  | 'rewrites'
  /** Otra etiqueta: se crea una segunda cuenta y la original queda intacta. No es editar. */
  | 'forks';

export interface EditPlan {
  readonly outcome: EditOutcome;
  readonly notice: Notice;
}

/** La cuenta que se abrió para editar. */
export interface EditingAccountRef {
  readonly label: string;
  /** De {@link prefillFromAccount}: claves de `config` que este guardado no reenvía. */
  readonly droppedConfigKeys?: readonly string[];
}

function editMessage(
  outcome: EditOutcome,
  names: {
    readonly originalLabel: string;
    readonly nextLabel: string;
    readonly providerLabel: string;
    readonly dropped: readonly string[];
  },
): Notice {
  if (outcome === 'forks') {
    return {
      tone: 'warn',
      title: `Con la etiqueta «${names.nextLabel}» esto deja de editar «${names.originalLabel}»`,
      body: `El guardado va por agencia + proveedor + etiqueta, así que se crea una segunda cuenta de ${names.providerLabel} y «${names.originalLabel}» queda como está, con las credenciales que ya tenía. Para modificar «${names.originalLabel}», déjale su etiqueta.`,
    };
  }
  return {
    tone: 'warn',
    title: `Reescribe la cuenta «${names.originalLabel}» entera`,
    body:
      'Guardar reemplaza el estado, la herencia y la configuración de esa cuenta por lo que haya en este formulario. Las credenciales guardadas no se muestran —van cifradas y el API no las devuelve—: los campos que dejes vacíos se conservan y sólo se reemplazan los que cargues. Si cambias el entorno o la URL, las guardadas no viajan al destino nuevo: carga las credenciales completas.' +
      (names.dropped.length > 0
        ? ` Y la cuenta guardada tiene configuración que este formulario no reenvía (${listar(names.dropped)}): al guardar se pierde.`
        : ''),
  };
}

function editPlan(
  form: ProviderForm,
  editing: EditingAccountRef | null,
  nextLabel: string,
): EditPlan | null {
  if (editing === null) return null;
  const outcome: EditOutcome = editing.label === nextLabel ? 'rewrites' : 'forks';
  return {
    outcome,
    notice: editMessage(outcome, {
      originalLabel: editing.label,
      nextLabel,
      providerLabel: form.label,
      dropped: editing.droppedConfigKeys ?? [],
    }),
  };
}

/* ---------- la única puerta de guardado ---------- */

export interface AccountDraft {
  /** Etiqueta en crudo, tal y como está en el input. */
  readonly label: string;
  readonly status: ProviderAccountStatus;
  readonly sections: DraftSections;
}

export interface SubmissionContext {
  readonly resolved: ResolvedAccountRef | null;
  readonly tenantName: string;
  /** Nombre del dueño de la cuenta heredada; sólo se usa cuando `resolved.inherited`. */
  readonly ownerName: string;
  /** La cuenta abierta para editar. Ausente o `null` en un alta. */
  readonly editing?: EditingAccountRef | null;
}

export interface AccountSubmission {
  /** Etiqueta normalizada. La MISMA que se anuncia y la que hay que mandar en el `POST`. */
  readonly label: string;
  readonly effect: InheritanceEffect;
  readonly notice: Notice;
  /**
   * Qué le pasa a la cuenta que se abrió a editar. `null` en un alta.
   *
   * No duplica a `notice`: `notice` habla de la cuenta que RESUELVE hoy, que puede no ser la que
   * se está editando —editar una cuenta en sandbox mientras resuelve otra activa deja `notice` en
   * "no cambia la cuenta que está en uso", que es verdad y no dice nada sobre la que se reescribe—.
   */
  readonly edit: EditPlan | null;
  readonly payload: ProviderAccountPayload;
}

/**
 * Arma de una sola vez lo que se le dice al operador y lo que se le manda al API.
 *
 * `inheritanceEffect` e `inheritanceMessage` no se exportan a propósito: el fallo que motivó esta
 * función fue tener dos caminos —el aviso miraba la etiqueta en crudo, el `POST` la normalizada— y
 * el aviso terminaba describiendo un guardado que no era el que iba a ocurrir. Con una sola puerta
 * eso no se puede volver a escribir; con dos funciones exportadas, sí.
 *
 * Editar entra por acá y no por un camino paralelo, por lo mismo: la edición se guarda con el
 * MISMO upsert, así que tiene que anunciarse con la misma etiqueta normalizada y el mismo cálculo
 * de herencia. Lo único que añade es `edit`, que responde la pregunta que el alta no tiene.
 */
export function prepareAccountSubmission(
  form: ProviderForm,
  draft: AccountDraft,
  ctx: SubmissionContext,
): AccountSubmission {
  const label = normalizeAccountLabel(draft.label);
  const effect = inheritanceEffect({
    resolved: ctx.resolved,
    nextStatus: draft.status,
    nextLabel: label,
  });

  return {
    label,
    effect,
    edit: editPlan(form, ctx.editing ?? null, label),
    notice: inheritanceMessage(effect, {
      tenantName: ctx.tenantName,
      ownerName: ctx.ownerName,
      providerLabel: form.label,
      nextLabel: label,
      resolvedLabel: ctx.resolved?.label ?? null,
      fallsBackToPlatform: form.fallsBackToPlatformCredentials,
    }),
    payload: buildProviderAccountPayload(form, draft.sections),
  };
}

/* ---------- qué se puede AFIRMAR de una cuenta ya resuelta ---------- */

/**
 * Lo que el panel puede decir sobre si una cuenta resuelta sirve, además de que pasó el filtro
 * `status = 'active'`.
 *
 *  - `complete`: el servidor comprobó los obligatorios contra el ACL y están todos.
 *  - `simulated`: la cuenta se declaró simulada; devuelve fixtures, no tarifas del proveedor.
 *  - `missing-fields`: obligatorios que faltan, dicho por el servidor o vistos en la `config`.
 *  - `unverifiable`: obligatorios que nadie confirmó. No es lo mismo que "está bien".
 *  - `nothing-required`: el proveedor no declara obligatorios; no hay nada que comprobar.
 */
export type AccountCertainty =
  | { readonly kind: 'complete' }
  | { readonly kind: 'simulated' }
  | { readonly kind: 'missing-fields'; readonly fields: readonly string[] }
  | { readonly kind: 'unverifiable'; readonly fields: readonly string[] }
  | { readonly kind: 'nothing-required' };

/** Veredicto de `GET /provider-accounts/resolve` sobre la cuenta resuelta. */
export type AccountReadiness = 'complete' | 'incomplete' | 'simulated' | 'unknown';

/**
 * El veredicto tal y como llega por la red: sin tipar, porque un API que todavía no lo manda o
 * que manda otra cosa NO puede convertirse en una afirmación de esta pantalla.
 */
export interface ServerReadinessInput {
  readonly readiness?: unknown;
  readonly missingRequiredFields?: unknown;
}

function isAccountReadiness(value: unknown): value is AccountReadiness {
  return (
    value === 'complete' || value === 'incomplete' || value === 'simulated' || value === 'unknown'
  );
}

/** Nombres de campo tal y como los manda el servidor (claves, no etiquetas). */
function readMissingFieldKeys(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === 'string' && v.length > 0);
}

/** La etiqueta del campo si el formulario lo conoce; si no, la clave cruda, que es mejor que nada. */
function fieldLabelFor(form: ProviderForm, key: string): string {
  const field = [...form.credentials, ...form.config].find((f) => f.key === key);
  return field?.label ?? key;
}

/**
 * Qué se puede comprobar de la cuenta resuelta, con dos fuentes de distinta autoridad.
 *
 * 1. `server`: el veredicto de `GET /provider-accounts/resolve`. Es el único que ve el blob
 *    descifrado y lo compara contra los obligatorios del ACL, así que cuando se pronuncia manda.
 *    Llega sin tipar y se valida acá: un despliegue del API que todavía no lo mande, o que mande
 *    un valor que no reconocemos, NO puede convertirse en "la cuenta está bien".
 *
 * 2. Lo poco que se deduce sin él. `visibleConfig` es la `config` de la cuenta, o `undefined`
 *    cuando el panel no la ve: caso de una cuenta HEREDADA, cuya fila pertenece a un ancestro y la
 *    RLS de `provider_accounts` no deja leer (migración 0012). Los campos de la sección
 *    `credentials` nunca son comprobables por esta vía: van en `credentials_enc` y el listado no
 *    los devuelve. Por eso, sin el veredicto del servidor, los tres obligatorios de Sabre (EPR,
 *    contraseña, PCC) caen en `unverifiable` — que es lo que hay que decir, no "funciona".
 *
 * Un obligatorio de `config` con `defaultValue` no cuenta como ausente: tiene un valor declarado
 * al que caer, así que gritar "le falta" sería otra afirmación falsa.
 */
export function accountCertainty(
  form: ProviderForm,
  visibleConfig: Record<string, unknown> | undefined,
  server?: ServerReadinessInput,
): AccountCertainty {
  // El servidor SÍ ve el blob descifrado y compara contra la lista de obligatorios del ACL. Si
  // se pronuncia, manda: lo de abajo es lo poco que se puede deducir sin verlo.
  if (isAccountReadiness(server?.readiness)) {
    switch (server.readiness) {
      case 'complete':
        return { kind: 'complete' };
      case 'simulated':
        return { kind: 'simulated' };
      case 'incomplete': {
        const keys = readMissingFieldKeys(server.missingRequiredFields);
        // Un `incomplete` sin campos no se puede convertir en "le falta X" — se degrada a duda.
        if (keys.length > 0) {
          return { kind: 'missing-fields', fields: keys.map((k) => fieldLabelFor(form, k)) };
        }
        break;
      }
      case 'unknown':
        break;
    }
  }

  const missing: string[] = [];
  const unverifiable: string[] = [];

  for (const field of form.credentials) {
    if (field.required === true) unverifiable.push(field.label);
  }

  for (const field of form.config) {
    if (field.required !== true) continue;
    if (field.defaultValue !== undefined) continue;
    if (visibleConfig === undefined) {
      unverifiable.push(field.label);
      continue;
    }
    const raw = visibleConfig[field.key];
    if (typeof raw !== 'string' || raw.trim().length === 0) missing.push(field.label);
  }

  // Un defecto conocido manda sobre una duda: si ya sabemos que algo falta, decirlo es más útil.
  if (missing.length > 0) return { kind: 'missing-fields', fields: missing };
  if (unverifiable.length > 0) return { kind: 'unverifiable', fields: unverifiable };
  return { kind: 'nothing-required' };
}

/**
 * La advertencia que acompaña al origen. `null` = no hay nada honesto que añadir.
 *
 * Ninguna rama dice "funciona": esta pantalla no tiene con qué saberlo.
 */
export function accountCertaintyNotice(
  certainty: AccountCertainty,
): { readonly tone: NoticeTone; readonly text: string } | null {
  switch (certainty.kind) {
    case 'complete':
      return {
        tone: 'ok',
        // "Completa", no "funciona": que estén los campos no dice que la contraseña sea buena ni
        // que el proveedor esté activado para este tenant.
        text: 'Completa: tiene cargados todos los campos obligatorios del proveedor.',
      };
    case 'simulated':
      return {
        tone: 'warn',
        text: 'Declarada como simulada: devuelve resultados de prueba, no tarifas reales del proveedor.',
      };
    case 'missing-fields':
      return {
        tone: 'warn',
        text: `Incompleta: le falta ${listar(certainty.fields)}. Está activa, pero no tiene todo lo que el proveedor exige.`,
      };
    case 'unverifiable':
      return {
        tone: 'muted',
        // El motivo cambia según el campo (blob cifrado, o fila de un ancestro que la RLS oculta),
        // pero la consecuencia para el operador es una sola: el API no lo devuelve.
        text: `Pasa el filtro de estado; si está completa, no lo podemos ver: el API no devuelve ${listar(certainty.fields)}. Si el proveedor no aparece en las búsquedas, vuelve a cargar la cuenta entera.`,
      };
    case 'nothing-required':
      return null;
  }
}

/** "a, b y c" — para enumerar campos dentro de una frase. */
function listar(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} y ${items[items.length - 1]}`;
}

/**
 * Qué significa marcar la cuenta como heredable, dicho en función de si este nodo tiene hijos.
 * Un checkbox mudo en una agencia hoja no dice nada; en el consolidador decide toda la red.
 */
export function inheritableHelp(childCount: number): string {
  if (childCount <= 0) {
    return 'Esta agencia todavía no tiene sub-agencias, así que hoy no cambia nada. Déjalo marcado y las que cuelgues después van a poder heredar estas credenciales si no cargan las suyas.';
  }
  const sub = childCount === 1 ? 'su sub-agencia' : `sus ${childCount} sub-agencias`;
  // "pueden heredar", no "van a cotizar con": heredar es lo que se decide acá; cuál cuenta gana
  // depende además del estado, de lo que carguen ellas y de si hay un nodo intermedio con la suya.
  return `Marcado, ${sub} —y todo lo que cuelgue de ellas— pueden heredar estas credenciales mientras no carguen las propias, no haya un nodo intermedio con las suyas, y esta cuenta esté Activa. Desmarcado, dejan de poder heredarla: pasan a la del ancestro heredable que siga, y si no hay ninguno, se quedan sin este proveedor.`;
}

/**
 * Resumen legible de la `config` guardada, para la lista de cuentas. Sólo campos declarados y no
 * secretos: `config` viaja en claro y se devuelve por el listado, pero eso no es excusa para
 * pintar cualquier clave que alguien haya metido por API.
 */
export function accountConfigSummary(
  form: ProviderForm,
  config: Record<string, unknown>,
): readonly string[] {
  const out: string[] = [];
  for (const field of form.config) {
    if (field.secret === true) continue;
    const raw = config[field.key];
    if (typeof raw !== 'string' || raw.length === 0) continue;
    const option = field.options?.find((o) => o.value === raw);
    out.push(`${field.label.replace(/\s*\(opcional\)$/, '')}: ${option?.label ?? raw}`);
  }
  return out;
}
