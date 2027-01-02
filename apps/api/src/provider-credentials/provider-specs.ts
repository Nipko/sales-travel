/**
 * Reglas DECLARADAS por proveedor para las cuentas BYOC: qué campos necesita una cuenta para
 * poder autenticar, dónde puede viajar cada uno, y qué claves de `config` es seguro devolver
 * por el listado.
 *
 * Vive en un módulo aparte y como TABLA a propósito. El borde real del API (`dto.ts`) no puede
 * volverse una cadena de `if (providerCode === 'sabre')`: un proveedor nuevo se agrega acá y no
 * se toca nada más. Y el mismo dato sirve para las dos preguntas —qué se exige al entrar y qué
 * se echa de vuelta al salir—, así que no pueden divergir.
 *
 * Un proveedor SIN entrada acá se sigue aceptando **exactamente como hasta hoy**: no se inventan
 * requisitos que nadie verificó contra su ACL. A cambio, tampoco se afirma nada sobre él (ver
 * `safeConfigView` y `accountReadiness`).
 */

import {
  SABRE_CUSTOM_PAYMENT_CODE_PATTERN,
  SABRE_HOSTS,
  sabreHostEnvironment,
} from '@sales-travel/sabre';
import { TboConfigError, parseTboConfig } from '@sales-travel/tbo-hotels';
import { travelportHostEnvironment } from '@sales-travel/travelport';

/** De dónde puede venir el valor de un campo. */
export type FieldOrigin =
  /**
   * Sólo del blob CIFRADO. En `config` es un error: `config` es un JSONB que se guarda en claro
   * y que además se devuelve por el listado.
   */
  | 'encrypted-only'
  /** Del blob cifrado o de `config`, porque es lo que el factory del proveedor lee hoy. */
  | 'encrypted-or-config';

export interface ProviderFieldRule {
  readonly key: string;
  readonly origin: FieldOrigin;
  /**
   * POR QUÉ el campo importa. Viaja LITERAL al 400: es lo único que va a leer quien carga la
   * cuenta por API, que es como se cargan hoy. "campo requerido" no le dice nada.
   */
  readonly reason: string;
  readonly required?: boolean;
  readonly minLength?: number;
  readonly maxLength?: number;
}

export interface ProviderSpec {
  readonly label: string;
  /**
   * Forma de la cuenta. `undefined` = no se declaró: no se exige nada y no se sabe si una
   * cuenta guardada está completa.
   */
  readonly fields?: readonly ProviderFieldRule[];
  /**
   * Claves de `config` cuyo VALOR es seguro devolver por el listado. `undefined` = no se
   * declararon: no se devuelve ningún valor de `config`, sólo los nombres de las claves.
   */
  readonly safeConfigKeys?: readonly string[];
  /**
   * Clave de `config` que, puesta en `true`, declara la cuenta como simulada. Una cuenta así no
   * autentica contra nadie, así que las reglas de obligatoriedad no aplican.
   */
  readonly mockConfigKey?: string;
  /**
   * Reglas ENTRE campos que `fields` no puede expresar —p. ej. qué URL admite cada entorno—.
   * Existe para que el borde aplique la MISMA regla que el ACL aplica al construir el adapter, en
   * vez de una copia que se separa de ella. Los mensajes nunca llevan el valor recibido.
   */
  readonly accountIssues?: (account: {
    readonly credentials: Record<string, unknown>;
    readonly config: Record<string, unknown>;
  }) => readonly ProviderAccountIssue[];
  /**
   * Los campos que dicen A QUÉ cuenta del proveedor apunta la credencial, y no sólo cómo se
   * autentica. Las reservas existen en esa cuenta y en ese entorno: cambiarlos en una cuenta activa
   * con reservas vivas las deja sin la única cuenta con la que el proveedor deja leerlas y
   * cancelarlas, igual que desactivarla (RF-29 CA 2). La contraseña del mismo usuario no está: rotarla
   * sigue siendo la misma cuenta. `undefined` = no se declaró, y cambiar cualquier campo se permite
   * como hasta hoy.
   */
  readonly accountIdentity?: {
    readonly credentialKeys: readonly string[];
    readonly configKeys: readonly string[];
    /**
     * Campos `encrypted-or-config` de la identidad: el factory los lee del blob y, si no están, de
     * `config`. Se comparan por ese valor efectivo, así que mudarlos de un lado al otro con el mismo
     * valor no es otra cuenta. Con el blob guardado ilegible no se comparan, como `credentialKeys`.
     */
    readonly eitherKeys?: readonly string[];
    /**
     * El valor con que el factory lee un campo de `configKeys` que no vino: ausente y ese valor son
     * la misma cuenta. Sin esto, guardar desde la pantalla (que siempre manda el entorno) una cuenta
     * cargada por API sin él contaría como cambio de entorno.
     */
    readonly configDefaults?: Readonly<Record<string, string>>;
  };
  /**
   * Claves de `config` que deciden ADÓNDE viaja el secreto guardado (host, URL, puerto, TLS) o A
   * NOMBRE DE QUIÉN se presenta (usuario, oficina). Editar con `credentials: 'keep'` reutiliza el
   * secreto sin volver a pedirlo: si además se pudiera cambiar una de estas, un admin que nunca vio la
   * contraseña la mandaría a un servidor suyo en la siguiente llamada. Cambiar cualquiera exige volver
   * a cargar el secreto. Se suman a `accountIdentity.configKeys` y `eitherKeys`. Un proveedor sin
   * entrada en `PROVIDER_SPECS` no sabe cuáles son, y ahí cualquier cambio de `config` las toca.
   */
  readonly secretTargetConfigKeys?: readonly string[];
}

const SABRE_INVALID_ENVIRONMENT =
  '`environment` vale `cert` o `prod`: decide a qué Sabre va la credencial y si la cuenta es de pruebas. Cualquier otro valor se leía como CERT sin que nadie lo notara.';

/** El host de CERT que corresponde a cada campo, para decir cuál se puede cargar. */
const SABRE_CERT_HOST_FOR: Readonly<Record<'host' | 'soapHost', string>> = {
  host: SABRE_HOSTS.cert.rest,
  soapHost: SABRE_HOSTS.cert.soap,
};

/**
 * `environment` contra los hosts de una cuenta de Sabre (revisión de SAB-10).
 *
 * El factory ya no se fía de lo declarado: deriva el entorno de los hosts con `sabreHostEnvironment`
 * del ACL (`sabreEnvironmentOfHosts`), y una cuenta marcada CERT con un host que no es el de CERT no
 * vende (ni como de pruebas, que no retendría cartera, ni como real, que le quitaría la marca de
 * prueba). Esto es la misma regla un paso antes: lo que el factory leería distinto de lo declarado
 * no se guarda, y el motivo lo dice. Un host vacío no se mira: el factory pone el del entorno
 * declarado, que siempre coincide.
 *
 * - CERT (o sin entorno, que es CERT) sólo con los hosts de CERT: con uno de producción, o con uno que
 *   no es de Sabre, no se puede comprobar que la cuenta sea de pruebas.
 * - Producción no puede apuntar a CERT: las reservas irían a un sistema que no emite ni factura y se
 *   mostrarían como reales. Un host propio que no es de Sabre sí se admite, como hasta hoy.
 *
 * Los mensajes no llevan el valor recibido.
 */
function sabreAccountIssues(account: {
  readonly credentials: Record<string, unknown>;
  readonly config: Record<string, unknown>;
}): readonly ProviderAccountIssue[] {
  const { config } = account;
  const raw = config['environment'];
  if (raw !== undefined && raw !== null && raw !== '' && raw !== 'cert' && raw !== 'prod') {
    // Sin saber qué entorno se quiso, no se puede juzgar si los hosts coinciden.
    return [{ path: ['config', 'environment'], message: SABRE_INVALID_ENVIRONMENT }];
  }
  const declared = raw === 'prod' ? 'prod' : 'cert';

  const issues: ProviderAccountIssue[] = [];
  for (const key of ['host', 'soapHost'] as const) {
    const value = config[key];
    if (value === undefined || value === null || value === '') continue;
    const hostEnvironment = typeof value === 'string' ? sabreHostEnvironment(value) : undefined;
    if (declared === 'cert' && hostEnvironment === 'prod') {
      issues.push({
        path: ['config', key],
        message: `\`${key}\` es un host de producción de Sabre y la cuenta declara \`environment: cert\`. Una cuenta de pruebas no retiene cartera, así que con ese host la plataforma no vendería con ella: elige \`environment: prod\` o deja el host vacío para usar el de CERT.`,
      });
    } else if (declared === 'cert' && hostEnvironment !== 'cert') {
      issues.push({
        path: ['config', key],
        message: `Con \`environment: cert\` el \`${key}\` sólo puede ser el de CERT de Sabre (${SABRE_CERT_HOST_FOR[key]}) o quedar vacío: con otro host no se puede comprobar que la cuenta sea de pruebas, y la plataforma no vendería con ella.`,
      });
    } else if (declared === 'prod' && hostEnvironment === 'cert') {
      issues.push({
        path: ['config', key],
        message: `\`${key}\` es el host de CERT y la cuenta declara \`environment: prod\`. Las reservas irían a CERT, que no emite ni factura, y se mostrarían como reales: elige \`environment: cert\` o deja el host vacío para usar el de producción.`,
      });
    }
  }
  const accountCode = config['ticketingAccountCode'];
  const hasCode = nonEmptyString(accountCode);
  if (hasCode && !SABRE_CUSTOM_PAYMENT_CODE_PATTERN.test(accountCode)) {
    issues.push({
      path: ['config', 'ticketingAccountCode'],
      message:
        'El código de pago a cuenta admite letras, números, espacio y los signos . / * -, hasta 40 caracteres y sin 9 números seguidos.',
    });
  }
  if (config['ticketingFormOfPayment'] === 'ON_ACCOUNT' && !hasCode) {
    issues.push({
      path: ['config', 'ticketingAccountCode'],
      message:
        'Para emitir a cuenta (ON_ACCOUNT) Sabre exige un código de pago. Cárgalo o elige otra forma de pago.',
    });
  }
  return issues;
}

/**
 * Sabre. Los tres obligatorios son los mismos que `missingSabreCredentials` exige en el ACL
 * (`providers/sabre/src/config.ts`): sin uno solo de ellos no hay `clientId` y por tanto no hay
 * token. Hoy la cuenta se guardaba igual, la búsqueda caía a fixtures, el factory lo detectaba y
 * dejaba a Sabre AUSENTE — sin error para nadie.
 *
 * `password` es `encrypted-only`: el factory se niega a leerla de `config`, y esta regla cierra
 * la misma puerta un paso antes, al guardar.
 *
 * `epr` es `encrypted-or-config` porque `SabreProviderFactory.toConfig` lo acepta de ambos
 * sitios, y el DTO no puede rechazar una forma que el sistema sí honra. Pero NO está en
 * `safeConfigKeys`: el EPR es el usuario de la oficina, la mitad de la credencial que acompaña a
 * la contraseña, y devolverlo al navegador no aporta nada que compense.
 *
 * Los límites de 3–4 de los PCC son los de `SabreConfigSchema`: fuera de rango, `parseSabreConfig`
 * lanza en la primera búsqueda y no al guardar.
 *
 * Sin `mockConfigKey` y sin `mock` en la lista blanca: el modo simulado de Sabre ya no existe —el
 * factory no construye el ACL sin `epr`, `password` y `homePcc`, declare lo que declare `config`—.
 * Dejar la clave aquí eximía de los obligatorios a una cuenta que luego nunca autenticaba y la
 * listaba como `simulated`, prometiendo fixtures que nadie sirve.
 */
const SABRE: ProviderSpec = {
  label: 'Sabre',
  fields: [
    {
      key: 'epr',
      origin: 'encrypted-or-config',
      required: true,
      reason:
        'Falta `epr` (usuario de la oficina). Sabre arma el clientId como V1:{EPR}:{PCC}:AA, así que sin EPR no se puede pedir el token y la cuenta queda inservible.',
    },
    {
      key: 'password',
      origin: 'encrypted-only',
      required: true,
      reason:
        'Falta `password`. Es el secreto con el que se firma la petición del token; sin ella la cuenta se guarda pero nunca autentica.',
    },
    {
      key: 'homePcc',
      origin: 'encrypted-or-config',
      required: true,
      minLength: 3,
      maxLength: 4,
      reason:
        'Falta `homePcc` (PCC de la oficina). Va DENTRO del clientId del que se deriva el token (V1:{EPR}:{PCC}:AA), así que sin él no hay autenticación posible: la cuenta se guarda, Sabre desaparece de las búsquedas y nadie ve un error.',
    },
    {
      key: 'redSignInPcc',
      origin: 'encrypted-or-config',
      minLength: 3,
      maxLength: 4,
      reason:
        'El PCC de acceso a Sabre Red es un pseudo-city de 3 o 4 caracteres. Se conserva como referencia de certificación y no se usa para autenticar ni para emitir por API.',
    },
    {
      key: 'ticketingPcc',
      origin: 'encrypted-or-config',
      minLength: 3,
      maxLength: 4,
      reason:
        'El PCC de emisión es un pseudo-city de 3 o 4 caracteres. Es el PCC que emite cuando la política es emisión futura. Con plazo de emisión (por defecto), emite la misma oficina que reserva.',
    },
    {
      key: 'sabreGroup',
      origin: 'encrypted-or-config',
      minLength: 3,
      maxLength: 4,
      reason:
        'X-Sabre-Group es un pseudo-city de 3 o 4 caracteres. Fuera de rango, la cuenta se guarda y revienta en la primera búsqueda.',
    },
    {
      key: 'sabreCurrentCity',
      origin: 'encrypted-or-config',
      minLength: 3,
      maxLength: 4,
      reason:
        'X-Sabre-Current-City es un pseudo-city de 3 o 4 caracteres. Fuera de rango, la cuenta se guarda y revienta en la primera búsqueda.',
    },
  ],
  safeConfigKeys: [
    'environment',
    'host',
    'soapHost',
    'agencyIata',
    'domain',
    'applicationId',
    'sabreGroup',
    'sabreCurrentCity',
    'homePcc',
    'redSignInPcc',
    'ticketingPcc',
    'callPolicy',
    'brandedFares',
    'brandLadderRounds',
    'upsellLimit',
    'multipleFares',
    'ndcContent',
    'allowCardBinPricing',
    'maxConcurrentRequests',
    // La política de emisión (`sabreTicketingSettingsFromAccountConfig`). Sin estar aquí el panel
    // no podría precargarla al editar y el siguiente guardado la devolvería a los defaults.
    'ticketingPolicy',
    'ticketingLeadHours',
    'ticketingFormOfPayment',
    'ticketingAccountCode',
    'pccTimeZone',
    // Las impresoras de la emisión (`sabrePrintersFromAccountConfig`).
    'ticketPrinterCountry',
    'hardcopyPrinter',
    // ⚠️ Rodeo temporal de H-07 (`sabreBookOnTicketingPcc`, docs/sabre/12).
    'bookOnTicketingPcc',
  ],
  accountIssues: sabreAccountIssues,
  // El host del token y el de SOAP reciben la contraseña; el EPR es el usuario que la acompaña.
  secretTargetConfigKeys: ['environment', 'host', 'soapHost', 'homePcc', 'epr'],
  // Un PNR vive en la oficina (PCC) y en el sistema (CERT o producción, o el host que lo
  // reemplaza) donde se creó. Las órdenes guardan esta cuenta y operan su post-venta con ella
  // (RF-29): cambiarle el PCC o el entorno con reservas vivas las dejaría sin la única oficina que
  // las reconoce. El EPR no está: es un usuario DENTRO de la oficina, y cambiarlo, como rotar la
  // contraseña, sigue siendo la misma cuenta. Sin entorno, el factory lee CERT.
  accountIdentity: {
    credentialKeys: [],
    configKeys: ['environment', 'host', 'soapHost'],
    eitherKeys: ['homePcc'],
    configDefaults: { environment: 'cert' },
  },
};

/**
 * Los proveedores que YA guardan cuentas declaran sólo su lista blanca de `config`, sin reglas
 * de obligatoriedad.
 *
 * No es pereza: exigir campos que no se verificaron contra cada ACL rechazaría cuentas que hoy
 * funcionan, y la tanda entera trata justo de no afirmar lo que no se puede sostener. Las claves
 * de abajo salen de leer qué lee cada factory de `config` — todas no secretas.
 */
const LATAM_NDC: ProviderSpec = {
  label: 'LATAM NDC',
  safeConfigKeys: [
    'apiUrl',
    'agencyId',
    'agencyIata',
    'agencyName',
    'travelAgentId',
    'country',
    'accountCode',
    'applicationName',
    'posCity',
    'environment',
    'mock',
  ],
  // `apiUrl` recibe la api key y el secreto; los demás dicen a nombre de qué agencia se presentan.
  secretTargetConfigKeys: ['apiUrl', 'agencyId', 'agencyIata', 'travelAgentId', 'accountCode'],
};

const AGENT_CARS: ProviderSpec = {
  label: 'AgentCars',
  safeConfigKeys: ['baseUrl', 'suggestUrl', 'sourceCountry', 'language'],
  // El token viaja a las dos URLs.
  secretTargetConfigKeys: ['baseUrl', 'suggestUrl'],
};

/** Tope de cada campo de la factura: los mismos de `InvoiceConfigSchema` en el factory. */
const DESPEGAR_INVOICE_MAX: Readonly<Record<string, number>> = {
  invoiceFiscalStatus: 40,
  invoiceIdType: 20,
  invoiceIdNumber: 40,
  invoiceFiscalName: 200,
  invoiceStreet: 200,
  invoiceStreetNumber: 20,
  invoiceCityId: 20,
  invoiceZipCode: 20,
};

const DESPEGAR_INVOICE_LABELS: Readonly<Record<string, string>> = {
  invoiceFiscalStatus: 'la condición fiscal',
  invoiceIdType: 'el tipo de documento fiscal',
  invoiceIdNumber: 'el número de documento fiscal',
  invoiceFiscalName: 'la razón social',
  invoiceStreet: 'la calle',
  invoiceStreetNumber: 'el número de la dirección',
  invoiceCityId: 'la ciudad',
  invoiceZipCode: 'el código postal',
};

/**
 * La factura de la agencia, con la MISMA regla con la que el factory la lee al reservar. Sin esto
 * una factura a medias (sin tipo de documento, por ejemplo) se guardaba sin protestar, el factory
 * la descartaba en silencio y la reserva decía «no están cargados los datos de facturación» aunque
 * el operador los acababa de cargar. Al editar se aplica sobre la cuenta combinada (guardadas +
 * lo nuevo), que es la única que ve todos los campos. Los mensajes nunca llevan el valor.
 */
function despegarAccountIssues(account: {
  readonly credentials: Record<string, unknown>;
}): readonly ProviderAccountIssue[] {
  const c = account.credentials;
  const text = (k: string): string => (typeof c[k] === 'string' ? c[k].trim() : '');
  const loaded = Object.keys(DESPEGAR_INVOICE_MAX).some((k) => text(k) !== '');
  if (!loaded) return [];

  const issues: ProviderAccountIssue[] = [];
  for (const key of ['invoiceIdType', 'invoiceIdNumber'] as const) {
    if (text(key) === '') {
      issues.push({
        path: ['credentials', key],
        message: `Falta ${DESPEGAR_INVOICE_LABELS[key]}: Despegar no factura sin tipo y número de documento, y la reserva a cuenta corriente se rechaza.`,
      });
    }
  }
  for (const [key, max] of Object.entries(DESPEGAR_INVOICE_MAX)) {
    if (text(key).length > max) {
      issues.push({
        path: ['credentials', key],
        message: `${DESPEGAR_INVOICE_LABELS[key] ?? key} admite como máximo ${max} caracteres.`,
      });
    }
  }
  const country = text('invoiceIssueCountry');
  if (country !== '' && !/^[A-Za-z]{2}$/.test(country)) {
    issues.push({
      path: ['credentials', 'invoiceIssueCountry'],
      message: 'El país del documento fiscal va en dos letras (ISO 3166-1), por ejemplo CO.',
    });
  }
  return issues;
}

const DESPEGAR_HOTELS: ProviderSpec = {
  label: 'Despegar Hotels',
  accountIssues: despegarAccountIssues,
  // `paymentType` es cómo se le paga a Despegar (cuenta corriente, diferido): no es secreto. Los
  // datos de facturación (`invoice*`) van en el blob cifrado.
  safeConfigKeys: ['baseUrl', 'language', 'countryCode', 'currency', 'locale', 'paymentType'],
  secretTargetConfigKeys: ['baseUrl'],
  // Las reservas viven en el entorno de Despegar donde se crearon: cambiar la URL de una cuenta
  // con reservas vivas las deja sin post-venta. La api key no está: rotarla es la misma cuenta.
  accountIdentity: {
    credentialKeys: [],
    configKeys: ['baseUrl'],
    eitherKeys: [],
    configDefaults: { baseUrl: 'https://api-dev.despegar.com/v3' },
  },
};

/**
 * Reglas de `environment` y `baseUrl` de una cuenta TBO (D-TBO-30 A; docs/tbo/08 RF-01).
 *
 * No se reescriben acá: se le pasa la cuenta a `parseTboConfig`, el mismo esquema con el que el
 * factory construye el adapter, y sólo se traduce cada `ruta:código` a un motivo legible. Así "se
 * rechaza al guardar y al construir el adapter" es UNA regla y no dos que se separan con el tiempo.
 * Se le pasa lo que el factory lee y de donde lo lee: `environment` y `baseUrl` de `config`, el
 * usuario del blob. La contraseña no: su única regla es existir, y esa ya la cubre `fields`.
 */
const TBO_URL_REASONS: Readonly<Record<string, string>> = {
  https_required:
    'En `live` la `baseUrl` tiene que ser `https`: TBO autentica con Basic Auth, que viaja legible, y la contraseña de producción no puede cruzar internet en claro.',
  http_only_on_test_host:
    '`http` sólo se admite con `environment: test` y el host de pruebas de TBO (api.tbotechnology.in), que es el único que TBO publica sin TLS. Cualquier otro host tiene que ser `https`.',
  live_on_test_endpoint:
    'Una cuenta `live` no puede apuntar al endpoint de pruebas de TBO: la contraseña de producción terminaría en el entorno de test. Carga la URL de producción que te dio TBO.',
  credentials_in_url:
    'La `baseUrl` no puede llevar usuario ni contraseña: quedarían en cualquier log de la URL. Van en `credentials`, que se cifra.',
  query_or_fragment:
    'La `baseUrl` no puede llevar query (`?…`) ni fragmento (`#…`): a esa base se le concatena el nombre de cada operación.',
};

const TBO_INVALID_URL =
  'La `baseUrl` tiene que ser una URL absoluta http(s), por ejemplo https://…/HotelAPI. A esa base se le concatena el nombre de cada operación de TBO.';

const TBO_INVALID_ENVIRONMENT =
  '`environment` es obligatorio y vale `test` o `live`: decide a qué entorno de TBO va la credencial y si se admite `http`. No hay valor por defecto a propósito.';

const TBO_LIVE_WITHOUT_BASE_URL =
  'En `live` la `baseUrl` es obligatoria: TBO no publica la URL de producción y no hay valor por defecto, para que una credencial de producción nunca termine en el host de pruebas.';

const TBO_COLON_IN_USERNAME =
  'El `username` no puede contener `:`. Basic Auth separa usuario y contraseña con ese carácter, así que TBO recibiría otro usuario.';

function tboIssue(ref: string): ProviderAccountIssue {
  const cut = ref.indexOf(':');
  const field = cut === -1 ? ref : ref.slice(0, cut);
  const code = cut === -1 ? '' : ref.slice(cut + 1);
  switch (field) {
    case 'environment':
      return { path: ['config', 'environment'], message: TBO_INVALID_ENVIRONMENT };
    case 'baseUrl':
      return { path: ['config', 'baseUrl'], message: TBO_URL_REASONS[code] ?? TBO_INVALID_URL };
    case 'username':
      return {
        path: ['credentials', 'username'],
        message:
          code === 'colon_in_username'
            ? TBO_COLON_IN_USERNAME
            : 'El `username` tiene que ser texto: es el usuario que TBO asignó a la cuenta.',
      };
    default:
      // Una regla nueva del esquema que todavía no tiene motivo redactado: se nombra el campo y el
      // código —vocabulario nuestro— en vez de perderla.
      return {
        path: ['config', field],
        message: `\`${field}\` no es válido para TBO (${code || 'sin código'}).`,
      };
  }
}

function tboAccountIssues(account: {
  readonly credentials: Record<string, unknown>;
  readonly config: Record<string, unknown>;
}): readonly ProviderAccountIssue[] {
  const { credentials, config } = account;
  const username = credentials['username'];
  const baseUrl = config['baseUrl'];
  const issues: ProviderAccountIssue[] = [];

  try {
    parseTboConfig({
      environment: config['environment'],
      // Una cadena vacía es "no vino", como la lee el factory; cualquier otra cosa se valida.
      baseUrl: baseUrl === '' ? undefined : baseUrl,
      // Sólo si trae algo: la ausencia ya la reporta `fields` con su motivo.
      username: nonEmptyString(username) ? username : undefined,
    });
  } catch (err) {
    if (!(err instanceof TboConfigError)) throw err;
    issues.push(...err.issues.map(tboIssue));
  }

  if (config['environment'] === 'live' && (baseUrl === undefined || baseUrl === '')) {
    issues.push({ path: ['config', 'baseUrl'], message: TBO_LIVE_WITHOUT_BASE_URL });
  }
  return issues;
}

/**
 * TBO Holidays, hoteles (docs/tbo/08 RF-37 y RF-01).
 *
 * `username` y `password` son `encrypted-only`: el factory los lee SÓLO del blob cifrado, y el
 * usuario es la mitad de la credencial que acompaña a la contraseña en la cabecera Basic —igual
 * que el `epr` de Sabre, no se devuelve—. `environment` y `baseUrl` no son secretos y viven en
 * `config`, así que son lo único que el listado puede devolver.
 *
 * Nada se recorta: el borde valida pero guarda lo que llegó, porque un espacio puede ser parte de
 * la contraseña (Q-06). Sin `mockConfigKey`: TBO no tiene modo simulado que ocupe su lugar.
 */
const TBO_HOTELS: ProviderSpec = {
  label: 'TBO Holidays',
  fields: [
    {
      key: 'username',
      origin: 'encrypted-only',
      required: true,
      reason:
        'Falta `username` (usuario de la API de TBO). TBO autentica cada llamada con usuario y contraseña; sin usuario la cuenta se guarda pero TBO queda fuera de las búsquedas.',
    },
    {
      key: 'password',
      origin: 'encrypted-only',
      required: true,
      reason:
        'Falta `password`. Es la mitad secreta de la autenticación Basic de TBO; sin ella la cuenta se guarda pero nunca autentica.',
    },
  ],
  safeConfigKeys: ['environment', 'baseUrl'],
  accountIssues: tboAccountIssues,
  secretTargetConfigKeys: ['environment', 'baseUrl'],
  // Otro `username` es otra cuenta de TBO; otro `environment` o `baseUrl`, otro sistema: las
  // reservas hechas con la cuenta anterior no existen para ninguno de los dos.
  accountIdentity: { credentialKeys: ['username'], configKeys: ['environment', 'baseUrl'] },
};

function travelportAccountIssues(account: {
  readonly credentials: Record<string, unknown>;
  readonly config: Record<string, unknown>;
}): readonly ProviderAccountIssue[] {
  const { config } = account;
  const issues: ProviderAccountIssue[] = [];
  const env = config['environment'];
  if (env !== undefined && env !== 'pp' && env !== 'prod') {
    issues.push({
      path: ['config', 'environment'],
      message:
        '`environment` vale `pp` (preproducción) o `prod`. Decide a qué Travelport va la credencial y si la cuenta es de pruebas.',
    });
  }
  const declared = env === 'prod' ? 'prod' : 'pp';
  for (const key of ['apiHost', 'authUrl'] as const) {
    const url = config[key];
    if (url === undefined || url === '') continue;
    const hostEnv = typeof url === 'string' ? travelportHostEnvironment(url) : undefined;
    if (hostEnv !== declared) {
      issues.push({
        path: ['config', key],
        message: `\`${key}\` no es un host de Travelport del entorno declarado. Déjalo vacío para usar el del entorno.`,
      });
    }
  }
  const gds = config['gds'];
  if (gds !== undefined && gds !== '' && gds !== '1G' && gds !== '1P' && gds !== '1V') {
    issues.push({
      path: ['config', 'gds'],
      message: '`gds` vale `1G` (Galileo), `1P` (Worldspan) o `1V` (Apollo).',
    });
  }
  const pcc = config['pcc'] ?? account.credentials['pcc'];
  const accessGroup = config['accessGroup'] ?? account.credentials['accessGroup'];
  if (!nonEmptyString(pcc) && !nonEmptyString(accessGroup)) {
    issues.push({
      path: ['config', 'pcc'],
      message:
        'Falta `pcc` o `accessGroup`. Travelport exige uno de los dos en cada llamada (XAUTH_TRAVELPORT_ACCESSGROUP o TVP-PCC-CORE); sin ellos la cuenta autentica pero toda búsqueda falla.',
    });
  }
  if (config['ticketingFormOfPayment'] === 'INVOICE' && !nonEmptyString(config['invoiceNumber'])) {
    issues.push({
      path: ['config', 'invoiceNumber'],
      message:
        'Para emitir con factura Travelport exige el número de factura. Cárgalo o elige efectivo.',
    });
  }
  return issues;
}

/**
 * Travelport TripServices (docs/travelport/01 §3). OAuth password grant: `username` + `password`
 * + `clientId` + `clientSecret`. Los dos secretos son `encrypted-only`. El PCC o el access group
 * decide la oficina, las tarifas privadas y la moneda: es la identidad de la cuenta.
 */
const TRAVELPORT: ProviderSpec = {
  label: 'Travelport',
  fields: [
    {
      key: 'username',
      origin: 'encrypted-or-config',
      required: true,
      reason:
        'Falta `username` (usuario de TripServices). Sin él no se puede pedir el token OAuth.',
    },
    {
      key: 'password',
      origin: 'encrypted-only',
      required: true,
      reason:
        'Falta `password`. Es el secreto del usuario en el token OAuth; sin ella la cuenta nunca autentica.',
    },
    {
      key: 'clientId',
      origin: 'encrypted-or-config',
      required: true,
      reason:
        'Falta `clientId`. Travelport lo entrega al aprovisionar la cuenta y va en cada pedido de token.',
    },
    {
      key: 'clientSecret',
      origin: 'encrypted-only',
      required: true,
      reason: 'Falta `clientSecret`. Es la mitad secreta del cliente OAuth; sin él no hay token.',
    },
    {
      key: 'pcc',
      origin: 'encrypted-or-config',
      minLength: 3,
      maxLength: 4,
      reason: 'El PCC de Travelport es un pseudo-city de 3 o 4 caracteres.',
    },
  ],
  safeConfigKeys: [
    'environment',
    'apiHost',
    'authUrl',
    'pcc',
    'gds',
    'accessGroup',
    'contentSources',
    'ticketingFormOfPayment',
    'invoiceNumber',
  ],
  accountIssues: travelportAccountIssues,
  // `authUrl` recibe usuario, contraseña y client secret en el pedido del token.
  secretTargetConfigKeys: [
    'environment',
    'apiHost',
    'authUrl',
    'gds',
    'pcc',
    'accessGroup',
    'username',
    'clientId',
  ],
  accountIdentity: {
    credentialKeys: [],
    configKeys: ['environment', 'apiHost', 'gds'],
    eitherKeys: ['pcc', 'accessGroup'],
    configDefaults: { environment: 'pp', gds: '1G' },
  },
};

/** BYO-email. `host`/`port`/`secure`/`from*` son datos de servidor; usuario y clave van cifrados. */
const EMAIL: ProviderSpec = {
  label: 'Email (SMTP)',
  safeConfigKeys: ['host', 'port', 'secure', 'fromEmail', 'fromName'],
  // Apagar `secure` o cambiar de puerto puede mandar el usuario y la clave sin TLS.
  secretTargetConfigKeys: ['host', 'port', 'secure'],
};

export const PROVIDER_SPECS: Readonly<Record<string, ProviderSpec>> = {
  sabre: SABRE,
  'latam-ndc': LATAM_NDC,
  'agent-cars': AGENT_CARS,
  'despegar-hotels': DESPEGAR_HOTELS,
  'tbo-hotels': TBO_HOTELS,
  travelport: TRAVELPORT,
  email: EMAIL,
};

export function providerSpecFor(code: string): ProviderSpec | undefined {
  return PROVIDER_SPECS[code];
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export interface ProviderAccountIssue {
  /** Ruta dentro del cuerpo del POST, tal cual la espera Zod. */
  readonly path: readonly ['credentials' | 'config', string];
  readonly message: string;
}

/** ¿Esta cuenta se declaró simulada? Una cuenta simulada no autentica contra nadie. */
function isSimulated(spec: ProviderSpec, config: Record<string, unknown>): boolean {
  return spec.mockConfigKey !== undefined && config[spec.mockConfigKey] === true;
}

/**
 * Lo que está mal en una cuenta según las reglas DECLARADAS de su proveedor.
 *
 * Devuelve lista vacía cuando el proveedor no declara `fields` ni `accountIssues`: aceptar como
 * hoy es la respuesta correcta ahí, no inventar requisitos.
 */
export function providerAccountIssues(input: {
  providerCode: string;
  credentials: Record<string, unknown>;
  config?: Record<string, unknown> | undefined;
}): readonly ProviderAccountIssue[] {
  const spec = providerSpecFor(input.providerCode);
  if (!spec) return [];

  const config = input.config ?? {};
  return [
    ...fieldIssues(spec, input.credentials, config),
    ...(spec.accountIssues?.({ credentials: input.credentials, config }) ?? []),
  ];
}

function fieldIssues(
  spec: ProviderSpec,
  credentials: Record<string, unknown>,
  config: Record<string, unknown>,
): readonly ProviderAccountIssue[] {
  if (!spec.fields) return [];

  const simulated = isSimulated(spec, config);
  const issues: ProviderAccountIssue[] = [];

  for (const rule of spec.fields) {
    // Un secreto en `config` es un error incluso si además vino cifrado: `config` se persiste en
    // claro y se devuelve por el listado, así que basta con que ESTÉ ahí para que ya se filtró.
    if (rule.origin === 'encrypted-only' && rule.key in config) {
      issues.push({
        path: ['config', rule.key],
        message: `\`${rule.key}\` no puede viajar en \`config\`: config se guarda sin cifrar y se devuelve por el listado de cuentas. Mándalo dentro de \`credentials\`, que sí va cifrado.`,
      });
    }

    const fromCredentials = credentials[rule.key];
    const fromConfig = rule.origin === 'encrypted-or-config' ? config[rule.key] : undefined;
    const value = nonEmptyString(fromCredentials)
      ? fromCredentials.trim()
      : nonEmptyString(fromConfig)
        ? fromConfig.trim()
        : null;

    if (value === null) {
      // Sin valor sólo se protesta si el campo es obligatorio, y una cuenta declarada simulada
      // está exenta: no va a autenticar contra nada, y el factory la sirve marcada como tal.
      if (rule.required === true && !simulated) {
        issues.push({ path: ['credentials', rule.key], message: rule.reason });
      }
      continue;
    }

    const section = nonEmptyString(fromCredentials) ? 'credentials' : 'config';
    if (rule.minLength !== undefined && value.length < rule.minLength) {
      issues.push({
        path: [section, rule.key],
        message: `\`${rule.key}\` necesita al menos ${rule.minLength} caracteres. ${rule.reason}`,
      });
    } else if (rule.maxLength !== undefined && value.length > rule.maxLength) {
      issues.push({
        path: [section, rule.key],
        message: `\`${rule.key}\` admite como máximo ${rule.maxLength} caracteres. ${rule.reason}`,
      });
    }
  }

  return issues;
}

/** Ausente, `null` y la cadena vacía son lo mismo: el campo no vino (así lo lee el factory). */
function identityValue(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function sameIdentity(
  keys: readonly string[],
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  defaults: Readonly<Record<string, string>> = {},
): boolean {
  return keys.every(
    (key) =>
      (identityValue(before[key]) ?? defaults[key]) ===
      (identityValue(after[key]) ?? defaults[key]),
  );
}

/** El valor de un campo `encrypted-or-config` como lo lee el factory: el del blob o, sin él, el de `config`. */
function effectiveIdentity(
  key: string,
  credentials: Record<string, unknown>,
  config: Record<string, unknown>,
): string | undefined {
  return identityValue(credentials[key]) ?? identityValue(config[key]);
}

/**
 * ¿El cambio apunta la cuenta a OTRA cuenta del proveedor (ver `ProviderSpec.accountIdentity`)?
 * Compara valores exactos, sin recortar ni normalizar URLs: la credencial se manda tal cual se guardó
 * (Q-06), y un espacio de más en el usuario es otro usuario para el proveedor. Dos valores que quizá
 * apuntan a lo mismo cuentan como distintos: ante la duda, no se suelta la cuenta.
 *
 * `before.credentials` descifra el blob guardado sólo si hace falta. `null` = no se pudo leer: sólo
 * cuentan los campos de `config`. Esa cuenta ya no autentica, y exigir el usuario de siempre para
 * arreglarla la dejaría inservible justo mientras tiene reservas que atender.
 */
export function accountIdentityChanged(
  providerCode: string,
  before: {
    readonly credentials: () => Record<string, unknown> | null;
    readonly config: Record<string, unknown>;
  },
  after: {
    readonly credentials: Record<string, unknown>;
    readonly config: Record<string, unknown>;
  },
): boolean {
  const identity = providerSpecFor(providerCode)?.accountIdentity;
  if (identity === undefined) return false;
  if (!sameIdentity(identity.configKeys, before.config, after.config, identity.configDefaults)) {
    return true;
  }
  const eitherKeys = identity.eitherKeys ?? [];
  if (identity.credentialKeys.length === 0 && eitherKeys.length === 0) return false;
  const stored = before.credentials();
  if (stored === null) return false;
  if (!sameIdentity(identity.credentialKeys, stored, after.credentials)) return true;
  return eitherKeys.some(
    (key) =>
      effectiveIdentity(key, stored, before.config) !==
      effectiveIdentity(key, after.credentials, after.config),
  );
}

/**
 * Las claves de `config` que `after` trae con un valor distinto del de `before` y que deciden adónde
 * viaja el secreto guardado o a nombre de quién se presenta (`secretTargetConfigKeys` más la
 * identidad de la cuenta). Vacío = se puede editar conservando el secreto. Sólo NOMBRES de clave,
 * nunca valores.
 *
 * Un proveedor sin spec no declara cuáles son: cualquier clave que cambie cuenta, porque cualquiera
 * podría ser la URL a la que el factory manda el secreto.
 */
export function secretTargetChanges(
  providerCode: string,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): readonly string[] {
  const spec = providerSpecFor(providerCode);
  const keys =
    spec === undefined
      ? new Set([...Object.keys(before), ...Object.keys(after)])
      : new Set([
          ...(spec.secretTargetConfigKeys ?? []),
          ...(spec.accountIdentity?.configKeys ?? []),
          ...(spec.accountIdentity?.eitherKeys ?? []),
        ]);
  const defaults = spec?.accountIdentity?.configDefaults ?? {};
  // Quitar la clave no cuenta: el factory vuelve al destino que fija la plataforma, no a uno que
  // elija quien edita. Y el formulario no puede reenviar lo que el listado esconde (el `epr` que
  // viajó en `config`), así que contarlo bloquearía cualquier edición de esas cuentas.
  return [...keys]
    .filter(
      (key) =>
        identityValue(after[key]) !== undefined && !sameIdentity([key], before, after, defaults),
    )
    .sort();
}

export interface SafeConfigView {
  /** Sólo las claves declaradas seguras, con su valor tal cual se guardó. */
  readonly config: Record<string, unknown>;
  /**
   * Nombres —NUNCA valores— de las claves de `config` que no se pudieron declarar seguras.
   * Es lo que permite que la pantalla diga "hay algo acá que no sé si puedo mostrar" en vez de
   * afirmar que la config está vacía.
   */
  readonly redactedConfigKeys: readonly string[];
  /** `false` cuando el proveedor no declara lista blanca: no se sabe qué es seguro mostrar. */
  readonly configVerified: boolean;
}

/**
 * Saneado de `config` para salir por el API.
 *
 * LISTA BLANCA por proveedor, no lista negra de nombres. Una lista negra (`/secret|password|
 * token/i`) protege exactamente contra los nombres que alguien pensó el día que la escribió: el
 * primer proveedor que llame a su secreto `epr`, `accountCode` o `apiKeyId` lo filtra, y nadie se
 * entera hasta que ya viajó. La lista blanca falla al revés: un campo nuevo no se muestra hasta
 * que alguien lo declara seguro. El coste del fallo es que la pantalla enseñe de menos —visible,
 * corregible con una línea— en vez de filtrar un secreto, que es irreversible.
 *
 * Y un proveedor SIN lista blanca no se trata como "todo seguro" ni como "no hay nada": se
 * devuelven los NOMBRES de sus claves con `configVerified: false`. Devolver `{}` a secas sería la
 * pantalla afirmando que la cuenta no tiene configuración, que es justo la clase de mentira que
 * esta tanda persigue.
 */
export function safeConfigView(
  providerCode: string,
  config: Record<string, unknown>,
): SafeConfigView {
  const allowed = providerSpecFor(providerCode)?.safeConfigKeys;
  const keys = Object.keys(config);

  if (!allowed) {
    return { config: {}, redactedConfigKeys: keys, configVerified: false };
  }

  const safe: Record<string, unknown> = {};
  const redacted: string[] = [];
  for (const key of keys) {
    if (allowed.includes(key)) safe[key] = config[key];
    else redacted.push(key);
  }
  return { config: safe, redactedConfigKeys: redacted, configVerified: true };
}

/**
 * Qué se sabe sobre si la cuenta puede autenticar.
 *
 * - `complete`   — están todos los campos que el proveedor declara obligatorios.
 * - `incomplete` — falta al menos uno; `missingRequiredFields` los NOMBRA (nunca sus valores).
 * - `simulated`  — la cuenta se declaró mock: sirve fixtures, no cotiza tarifas reales.
 * - `unknown`    — el proveedor no declara reglas, o el blob cifrado no se pudo leer.
 */
export type ProviderAccountReadiness = 'complete' | 'incomplete' | 'simulated' | 'unknown';

export interface ProviderAccountCompleteness {
  readonly readiness: ProviderAccountReadiness;
  /** Vacío salvo en `incomplete`. Sólo nombres de campo. */
  readonly missingRequiredFields: readonly string[];
}

/**
 * Completitud a partir de los NOMBRES de las claves con valor en el blob cifrado. El llamador
 * descifra, saca los nombres y descarta el texto plano: acá no entra ningún valor de credencial,
 * y por tanto ninguno puede salir.
 *
 * `presentCredentialKeys === null` significa "no se pudo leer el blob" ⇒ `unknown`. No es lo
 * mismo que "no falta nada", y colapsarlos sería afirmar que la cuenta está bien sin haberlo
 * mirado.
 */
export function accountReadiness(
  providerCode: string,
  presentCredentialKeys: readonly string[] | null,
  config: Record<string, unknown>,
): ProviderAccountCompleteness {
  const spec = providerSpecFor(providerCode);
  if (!spec?.fields) return { readiness: 'unknown', missingRequiredFields: [] };
  if (isSimulated(spec, config)) return { readiness: 'simulated', missingRequiredFields: [] };
  if (presentCredentialKeys === null) return { readiness: 'unknown', missingRequiredFields: [] };

  const missing = spec.fields
    .filter((rule) => rule.required === true)
    .filter((rule) => {
      if (presentCredentialKeys.includes(rule.key)) return false;
      return rule.origin === 'encrypted-or-config' ? !nonEmptyString(config[rule.key]) : true;
    })
    .map((rule) => rule.key);

  return missing.length === 0
    ? { readiness: 'complete', missingRequiredFields: [] }
    : { readiness: 'incomplete', missingRequiredFields: missing };
}
