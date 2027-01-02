# AgentCars API v2 — Referencia de integración

> Fuente: docs/cars/ (páginas oficiales + colección Postman) y la guía v2.0 del portal de
> desarrolladores (`https://api.dev.agentcars.com/site/login` → Spanish Api Doc), revisada el
> 2026-09-30 (§9).
> Entorno inicial: **desarrollo**

> **Estado de implementación al 2026-11-05 (verificado contra el código).** Todas las operaciones de §3 están
> implementadas: ACL en `providers/agent-cars/src/` (las rutas que llama coinciden con §8, incluidas
> `/release-reservation` y `/get-daily-report`, que allí figuran como "verificar"), adapter y factory BYOC en
> `apps/api/src/providers-agent-cars/`, REST propio en `apps/api/src/cars/` (§8.bis, las 11 rutas coinciden con
> `cars.controller.ts`) y pantallas en `apps/web-b2b/src/app/(app)/autos` (búsqueda, `oficinas/`, `reporte/`). El
> token va en el query (`access-token`), como dice §1. §7 es el orden de construcción original y quedó cumplido.
> Las variables de entorno reales llevan guion bajo (`AGENT_CARS_*`, ver §6).

---

## 1. Configuración base

| Ítem                | Valor                                                |
| ------------------- | ---------------------------------------------------- |
| Base URL **dev**    | `https://api.dev.agentcars.com/v2/sites`             |
| Base URL **prod**   | `https://api.agentcars.com/v2/sites`                 |
| Suggest URL         | `https://suggest.agentcars.com/suggest/`             |
| Autenticación       | IP registrada + `?access-token=` en cada request     |
| Formato default     | JSON                                                 |
| Formato alternativo | Agregar `_format=xml` al query                       |
| Idiomas             | `en`, `es`, `ja`, `ko`, `pt`, `de`, `fr`, `it`, `ar` |

**Todas las peticiones necesitan:** el token y `source=<ISO2>`, y salir de la IP que AgentCars tiene
registrada para ese token ("Authentication IP + token", guía v2.0). Desde otra IP, cualquier token
responde `401 invalid credentials`, igual que uno inventado. El token va en el query
(`?access-token=`), la única forma que documenta la guía: `66b3437` lo había pasado a una cabecera
sin verificar que AgentCars la leyera, y se volvió al query el 2026-09-30. Nuestros logs y errores
llevan la URL sin query, y el suggest (público) no recibe el token.

**La URL base es la raíz de la API, `https://<host>/v2/sites`**: a esa base se le concatena cada
operación (`/get-matrix`, `/rates`…). La colección Postman publica sólo el host
(`api_url = https://api.agentcars.com`) y escribe `/v2/sites` en cada request. El 2026-09-30 la cuenta
de producción tenía la URL base sin `/v2/sites`: todas las llamadas iban a
`https://api.agentcars.com/get-matrix`, AgentCars contestaba su página HTML de 404 ("Page not found.",
Yii) y la búsqueda salía vacía con el mensaje equivocado de "sesión expirada". Desde entonces
`normalizeAgentCarsBaseUrl` (`providers/agent-cars/src/config.ts`) completa `/v2/sites` si llega sólo el
host o `/v2`, recorta una operación pegada al final y quita barras, query y fragmento; una ruta de
proxy propia se respeta. Cómo distinguir los dos casos sin credenciales:

| Respuesta                                          | Qué significa                                        |
| -------------------------------------------------- | ---------------------------------------------------- |
| `401` JSON "invalid credentials"                   | la ruta existe; el token falta o no vale             |
| `404` **HTML** "Not Found (#404) / Page not found" | la ruta no existe: la URL base no es `…/v2/sites`    |
| `404` JSON                                         | el API existe y no encontró el recurso (una reserva) |

---

## 2. Flujo completo (orden obligatorio)

```
[Suggest]          → autocomplete ubicaciones
     ↓
[FindOffices]      → verificar oficinas disponibles (opcional)
     ↓
[Rates]            → obtener tipos de tarifa válidos para origen/destino
     ↓
[GetMatrix]        → buscar autos disponibles con precios
     ↓
[GetSelection]     → seleccionar auto específico → genera uniqid (TTL: 15 min)
     ↓
[GetRateInformation] → detalle completo del precio seleccionado
     ↓
[Confirmation]     → confirmar reserva → retorna confirmationCode
     ↓
[MyReservation]    → recuperar voucher completo
     ↓
[Cancel]           → cancelar (si aplica)
[Release]          → activar reserva ON HOLD (si aplica)
[GetDailyReport]   → reporte consolidado diario
```

---

## 3. Endpoints detallados

### 3.1 Suggest — Autocomplete ubicaciones

```
GET https://suggest.agentcars.com/suggest/
```

**Params:**

| Parámetro | Requerido | Descripción                    |
| --------- | --------- | ------------------------------ |
| `query`   | SÍ        | Texto a buscar (ej: `"miami"`) |
| `lang`    | NO        | ISO idioma (ej: `es`)          |

**Response fields:**

| Campo                    | Descripción                                  |
| ------------------------ | -------------------------------------------- |
| `airport`                | `true/false` — es aeropuerto                 |
| `cityLoc`                | `true/false` — es ubicación ciudad           |
| `countryCode`            | Código país (ej: `US`)                       |
| `hasoffice`              | Cantidad de oficinas cercanas                |
| `iata`                   | Código IATA si aplica                        |
| `latitude` / `longitude` | Coordenadas                                  |
| `timezone`               | Ej: `America/New_York`                       |
| `value`                  | Nombre display: `NOMBRE, IATA, ESTADO, PAÍS` |

---

### 3.2 FindOffices — Buscar oficinas

```
GET /find-offices
```

**Params:**

| Parámetro     | Requerido | Descripción                                               |
| ------------- | --------- | --------------------------------------------------------- |
| `distance`    | SÍ        | Distancia en millas                                       |
| `source`      | SÍ        | País origen, código alpha-2 (ej: `CO`)                    |
| `lat`         | SÍ\*      | Latitud (\*si se envían coordenadas)                      |
| `lng`         | SÍ\*      | Longitud (\*si se envían coordenadas)                     |
| `cityCode`    | SÍ\*\*    | Código ciudad ej: `MIA` (\*\*si NO se envían coordenadas) |
| `companyCode` | NO        | Filtrar por empresa específica                            |

**Response fields por oficina:**

| Campo                                | Descripción                                |
| ------------------------------------ | ------------------------------------------ |
| `office_code`                        | Código de oficina (6 letras, ej: `MIAE08`) |
| `company_code` / `company_name`      | Empresa                                    |
| `address`                            | Dirección                                  |
| `city_name`, `state`, `country_code` | Ubicación                                  |
| `lat`, `lng`                         | Coordenadas                                |
| `zip_code`                           | Código postal                              |
| `distance`                           | Distancia desde búsqueda                   |
| `schedule`                           | Objeto con días 1–7 (1=Lunes, 7=Domingo)   |
| `schedule[n].opening` / `.close`     | Horario en formato 24h                     |

---

### 3.3 Rates — Tipos de tarifa

```
GET /rates
```

**Params:**

| Parámetro  | Requerido | Descripción         |
| ---------- | --------- | ------------------- |
| `country`  | SÍ        | Código país destino |
| `source`   | SÍ        | Código país origen  |
| `language` | NO        | ISO idioma          |

**Uso del resultado:** los IDs retornados se usan como valor de `rateType` en GetMatrix/GetSelection.
También se puede usar `rateType=best` (tarifa más económica disponible).

---

### 3.4 GetMatrix — Buscar autos disponibles

```
GET /get-matrix
```

**Params:**

| Parámetro                   | Requerido | Descripción                                                                   |
| --------------------------- | --------- | ----------------------------------------------------------------------------- |
| `pickUpLocation`            | SÍ        | Código IATA aeropuerto (ej: `MIA`) O código oficina (ej: `MIAC04`) O `"City"` |
| `dropOffLocation`           | SÍ        | Igual que pickUp; usar `"City2"` si devolución en ciudad diferente            |
| `pickUpDate`                | SÍ        | `yyyy-mm-dd`                                                                  |
| `dropOffDate`               | SÍ        | `yyyy-mm-dd`                                                                  |
| `pickUpHour`                | SÍ        | Militar HHMM (ej: `0800`, `1600`)                                             |
| `dropOffHour`               | SÍ        | Militar HHMM                                                                  |
| `rateType`                  | SÍ        | `"best"` o ID de /rates                                                       |
| `country`                   | SÍ        | Código país destino                                                           |
| `source`                    | SÍ        | Código país origen                                                            |
| `lat` / `lng`               | SÍ\*\*    | Coordenadas recogida (\*\*requerido en búsqueda ciudad)                       |
| `latDropOff` / `lngDropOff` | SÍ\*\*    | Coordenadas devolución (\*\*requerido si ciudad diferente)                    |
| `companyCode`               | NO        | Filtrar por empresa                                                           |
| `cdCode`                    | NO        | Código de descuento                                                           |
| `pcCode`                    | NO        | Código de promoción                                                           |
| `paymentType`               | NO        | `ppd` (pago ahora) o `pod` (pago en destino)                                  |
| `language`                  | NO        | ISO idioma                                                                    |

**Tipos de ubicación:**

- **Aeropuerto:** código IATA 3 letras (`MIA`, `LAX`, `BOG`)
- **Oficina específica:** código 6 letras (`MIAE08`, `MIAC72`)
- **Ciudad (mismo punto):** `"City"` + `lat`/`lng`
- **Ciudad (puntos diferentes):** pickup=`"City"`, dropoff=`"City2"` + coordenadas ambos

**Response fields por auto:**

| Campo                         | Descripción                           |
| ----------------------------- | ------------------------------------- |
| `category`                    | Categoría del auto                    |
| `sippCode`                    | Código SIPP (ej: `ECAR`, `CCAR`)      |
| `companyCode` / `companyName` | Empresa arrendadora                   |
| `rateAmount`                  | Precio                                |
| `currency`                    | Moneda (ej: `USD`, `COP`)             |
| `paymentOption`               | Índice de tarifa, no el tipo de pago  |
| `carModel`                    | Modelo                                |
| `doors`                       | Puertas                               |
| `passengers`                  | Capacidad                             |
| `bags`                        | Maletas                               |
| `trans`                       | Transmisión                           |
| `air`                         | Aire acondicionado                    |
| `kmIncluded`                  | Kilómetros incluidos                  |
| `baseAprox`                   | Base aproximada                       |
| `taxAprox`                    | Impuestos aproximados                 |
| `convertedCurrency`           | Moneda convertida                     |
| `convertedRateAmount`         | Precio en moneda convertida           |
| `ccrc`                        | Token interno (pasar en GetSelection) |

---

### 3.5 GetSelection — Seleccionar auto específico

```
GET /get-selection
```

**Params:** mismos que GetMatrix **+**

| Parámetro                          | Requerido | Descripción                                  |
| ---------------------------------- | --------- | -------------------------------------------- |
| `companyCode`                      | SÍ        | Código empresa seleccionada                  |
| `sippCode`                         | SÍ        | Código SIPP del auto seleccionado            |
| `ccrc`                             | SÍ        | Token del auto (viene de GetMatrix response) |
| `pickUpAddress` / `dropOffAddress` | SÍ        | `NA` si no aplica (§9)                       |
| `tp`                               | NO        | Tipo de pago específico                      |
| `coupon`                           | NO        | Cupón de descuento                           |

**Response key:**

| Campo                                          | Descripción                          |
| ---------------------------------------------- | ------------------------------------ |
| `uniqid`                                       | ID de sesión — **válido 15 minutos** |
| (resto de campos de auto + desglose de precio) |                                      |

> ⚠️ Si el `uniqid` expira, se debe llamar nuevamente a GetSelection.

---

### 3.6 GetRateInformation — Detalle de tarifa

```
GET /get-rate-information
```

**Params:**

| Parámetro     | Requerido | Descripción          |
| ------------- | --------- | -------------------- |
| `uniqid`      | SÍ        | De GetSelection      |
| `paymentType` | SÍ        | `ppd` o `pod`        |
| `rateType`    | SÍ        | Tipo de tarifa usado |

**Response fields clave:**

| Campo                            | Descripción                     |
| -------------------------------- | ------------------------------- |
| `base`                           | Monto que el cliente paga ahora |
| `tax`                            | Monto a pagar en mostrador      |
| (desglose de cargos adicionales) |                                 |

> Para comisiones usar: `realBase` (comisionable) + `realTax` (no comisionable)

---

### 3.7 Confirmation — Confirmar reserva

```
POST /confirmation
Content-Type: multipart/form-data
```

**Body (form-data):**

| Parámetro         | Requerido | Tipo    | Descripción / Ejemplo                                                                         |
| ----------------- | --------- | ------- | --------------------------------------------------------------------------------------------- |
| `uniqid`          | SÍ        | string  | De GetSelection (ej: `58e7a97b506d4`)                                                         |
| `paymentType`     | SÍ        | string  | `ppd` o `pod`                                                                                 |
| `rateType`        | SÍ        | string  | Índice de tarifa (ej: `3`)                                                                    |
| `companyCode`     | SÍ        | string  | Empresa (ej: `ZT`)                                                                            |
| `sippCode`        | SÍ        | string  | SIPP (ej: `CCAR`)                                                                             |
| `pickUpLocation`  | SÍ        | string  | Código IATA/oficina (ej: `LAX`)                                                               |
| `dropOffLocation` | SÍ        | string  | (ej: `LAX`)                                                                                   |
| `pickUpDate`      | SÍ        | string  | `yyyy-mm-dd`                                                                                  |
| `dropOffDate`     | SÍ        | string  | `yyyy-mm-dd`                                                                                  |
| `pickUpHour`      | SÍ        | string  | HHMM (ej: `1200`)                                                                             |
| `dropOffHour`     | SÍ        | string  | HHMM                                                                                          |
| `pickUpAddress`   | SÍ        | string  | Dirección completa o `NA`                                                                     |
| `dropOffAddress`  | SÍ        | string  | Dirección completa o `NA`                                                                     |
| `firstName`       | SÍ        | string  | Nombre del conductor                                                                          |
| `lastName`        | SÍ        | string  | Apellido del conductor                                                                        |
| `age`             | SÍ        | int     | La tabla de AgentCars pide `1`/`2`/`3`; su ejemplo manda la edad, que es lo que mandamos (§9) |
| `email`           | SÍ        | string  | Email del cliente                                                                             |
| `realBase`        | SÍ        | decimal | Base comisionable (ej: `118.00`)                                                              |
| `realTax`         | SÍ        | decimal | Impuestos no comisionables (ej: `20.00`)                                                      |
| `total`           | SÍ        | decimal | Total con impuestos                                                                           |
| `currency`        | SÍ        | string  | Moneda (ej: `USD`)                                                                            |
| `ccrc`            | NO        | string  | Token del auto (de GetMatrix/GetSelection)                                                    |
| `rateIdentifier`  | SÍ        | string  | El de la oferta de GetMatrix; sin él, `INCOMPLETE_REQUEST` (§9)                               |
| `cdCode`          | NO        | string  | Código descuento                                                                              |
| `pcCode`          | NO        | string  | Código promoción                                                                              |
| `cbs`             | NO        | string  | Silla niño 2-5 años: `"1"` / null                                                             |
| `cst`             | NO        | string  | Silla bebé 0-2 años: `"1"` / null                                                             |
| `gps`             | NO        | string  | GPS: `"1"` / null                                                                             |
| `skyracks`        | NO        | string  | Portaesquís: `"1"` / null                                                                     |
| `flight_number`   | NO        | string  | Número de vuelo (ej: `AA1234`)                                                                |
| `fFlyerNbr`       | NO        | string  | Número viajero frecuente                                                                      |
| `fFlyerCarrier`   | NO        | string  | Aerolínea viajero frecuente                                                                   |
| `fmember`         | NO        | string  | Membresía (Avis, Hertz, National)                                                             |
| `on_hold`         | NO        | string  | `"1"` para crear reserva ON HOLD                                                              |
| `language`        | NO        | string  | ISO idioma respuesta                                                                          |

**Response fields:**

| Campo              | Descripción                                  |
| ------------------ | -------------------------------------------- |
| `confirmationCode` | Código de confirmación de la reserva         |
| `sippCode`         | SIPP del auto confirmado                     |
| `rateCode`         | Código de tarifa                             |
| `status`           | Estado: `confirmed`, `on_hold`, `on_request` |

---

### 3.8 Release — Activar reserva ON HOLD

```
POST /release-reservation
Content-Type: multipart/form-data
```

| Parámetro       | Requerido | Descripción                        |
| --------------- | --------- | ---------------------------------- |
| `lastName`      | SÍ        | Apellido del conductor             |
| `referenceCode` | SÍ        | Código de referencia de la reserva |

**Response:** igual que confirmation (`confirmationCode`, `status` → `"activated"`)

> ⚠️ Reservas ON HOLD deben confirmarse al menos **48 horas antes** del pickup, o son auto-canceladas.

---

### 3.9 ON REQUEST — Reservas en espera

Cuando `status = "on_request"`:

- Reservas prepagadas se pueden cancelar sin cargo hasta 2 días antes del pickup
- Cancelaciones con menos de 2 días tienen penalización
- No-show en prepagadas: se retiene todo el valor del voucher

---

### 3.10 MyReservation — Consultar reserva

```
POST /my-reservation
Content-Type: multipart/form-data
```

| Parámetro          | Requerido | Descripción                      |
| ------------------ | --------- | -------------------------------- |
| `lastName`         | SÍ        | Apellido del conductor           |
| `confirmationCode` | SÍ        | Código de la empresa arrendadora |
| `language`         | NO        | ISO idioma                       |

**Response:** información completa + nodo `voucherInformation`

> ⚠️ Obligatorio mostrar **toda** la información del nodo `voucherInformation` al cliente.

> `voucherNumber` aparece en reservas prepagadas (PPD).

---

### 3.11 Cancel — Cancelar reserva

```
POST /cancel
Content-Type: multipart/form-data
```

| Parámetro          | Requerido | Descripción            |
| ------------------ | --------- | ---------------------- |
| `lastName`         | SÍ        | Apellido del conductor |
| `confirmationCode` | SÍ        | Código de confirmación |

---

### 3.12 GetDailyReport — Reporte diario consolidado

```
GET /get-daily-report  (o equivalente)
```

**Response fields:**

| Campo              | Descripción            |
| ------------------ | ---------------------- |
| `confirmationCode` | Código de cada reserva |
| `pickUpDate`       | Fecha recogida         |
| `dropOffDate`      | Fecha devolución       |
| `date`             | Fecha del reporte      |
| `status`           | Estado de la reserva   |

---

## 4. DeepLink / Get URL — Generar URL de búsqueda

```
GET https://www.agentcars.com/subsite/{lang}/site/get-url/
```

| Parámetro         | Requerido | Descripción   |
| ----------------- | --------- | ------------- |
| `pickUpLocation`  | SÍ        | IATA          |
| `dropOffLocation` | SÍ        | IATA          |
| `pickUpDate`      | NO        | `yyyy-mm-dd`  |
| `dropOffDate`     | NO        | `yyyy-mm-dd`  |
| `pickUpHour`      | NO        | HHMM          |
| `dropOffHour`     | NO        | HHMM          |
| `source`          | NO        | País origen   |
| `country`         | NO        | País destino  |
| `paymentType`     | NO        | `ppd` / `pod` |
| `lang`            | NO        | ISO idioma    |

**Response:** `{ "url": "https://..." }`

---

## 5. Reglas de negocio clave

| Regla            | Detalle                                                                     |
| ---------------- | --------------------------------------------------------------------------- |
| `uniqid` TTL     | **15 minutos** desde GetSelection; si expira → llamar GetSelection de nuevo |
| `rateType=best`  | Siempre disponible = tarifa más económica                                   |
| Formato horas    | Militar HHMM: `0800`=8am, `1200`=12pm, `1600`=4pm                           |
| Formato fechas   | `yyyy-mm-dd`                                                                |
| `age` valores    | `1`=mayor 25 / `2`=21-24 años / `3`=menor 21                                |
| Comisiones       | `realBase` (comisionable) + `realTax` (no comisionable)                     |
| ON HOLD deadline | Confirmar mínimo **48h antes** del pickup                                   |
| Voucher display  | Mostrar **todo** el nodo `voucherInformation` al cliente                    |
| `voucherNumber`  | Solo aparece en reservas PPD (prepagadas)                                   |
| XML              | Agregar `_format=xml` a cualquier endpoint                                  |

---

## 6. Variables de entorno (Postman → `.env`)

> **Nota 2026-11-05.** El bloque de abajo son los nombres de la colección Postman, no los que lee la API. La API
> (`apps/api/src/providers-agent-cars/agent-cars.factory.ts`) y `infrastructure/hostinger/docker-compose.prod.yml`
> usan `AGENT_CARS_BASE_URL`, `AGENT_CARS_SUGGEST_URL`, `AGENT_CARS_ACCESS_TOKEN`, `AGENT_CARS_SOURCE` y
> `AGENT_CARS_LANGUAGE`. Sin `AGENT_CARS_BASE_URL`, la API usa la URL de desarrollo (constante `AGENT_CARS_BASE_URLS`). Los valores "default para testing" no existen
> en el código. Con BYOC, la cuenta del tenant en la bóveda manda sobre las variables.

```bash
# Dev
AGENTCARS_BASE_URL=https://api.dev.agentcars.com/v2/sites
AGENTCARS_SUGGEST_URL=https://suggest.agentcars.com/suggest
AGENTCARS_ACCESS_TOKEN=<token-dev>
AGENTCARS_SOURCE=CO        # país de origen del agente
AGENTCARS_COUNTRY=US       # país destino default

# Valores default para testing
AGENTCARS_PICKUP_LOCATION=MIA
AGENTCARS_DROPOFF_LOCATION=MIA
AGENTCARS_PICKUP_HOUR=1000
AGENTCARS_DROPOFF_HOUR=1000
AGENTCARS_RATE_TYPE=best
AGENTCARS_COMPANY_CODE=ZI
AGENTCARS_SIPP_CODE=ECAR
```

---

## 7. Orden de construcción del módulo (prioridad)

1. **Config + HttpClient** — base URL, auth interceptor, error handler
2. **SuggestService** — autocomplete (UX entrada)
3. **RatesService** — obtener tipos de tarifa disponibles
4. **GetMatrixService** — búsqueda de autos (endpoint principal)
5. **GetSelectionService** — selección + gestión de `uniqid`
6. **GetRateInformationService** — detalle de precio antes de confirmar
7. **ConfirmationService** — booking
8. **MyReservationService** — voucher post-booking
9. **CancelService** — cancelación
10. **FindOfficesService** — mapa de oficinas (opcional en fase 1)
11. **ReleaseService** — ON HOLD flow
12. **GetDailyReportService** — backoffice

---

## 8.bis Surface REST interno (CarsModule de nuestra API)

El módulo `apps/api/src/cars/` expone el flujo de AgentCars como REST propio (auth global, multi-tenant
BYOC). `source` (origen) lo completa el adapter desde la cuenta del tenant si no se envía; `country`
(destino) es **requerido** en search/rates/selection. Montos a `Money` canónico (`{amountMinor,currency}`).

| Método | Ruta                         | Body/Query                                           | Adapter          |
| ------ | ---------------------------- | ---------------------------------------------------- | ---------------- |
| GET    | `/cars/suggestions`          | `?q=&lang=`                                          | `suggest`        |
| GET    | `/cars/offices`              | `?distance=&(lat&lng│cityCode)&source?&companyCode?` | `findOffices`    |
| GET    | `/cars/rates`                | `?country=&source?&language?`                        | `getRates`       |
| POST   | `/cars/search`               | matrix (country req.; City/City2 exige coords)       | `getMatrix`      |
| POST   | `/cars/selection`            | search + `companyCode,sippCode`                      | `getSelection`   |
| GET    | `/cars/rate-detail`          | `?uniqid=&paymentType=&rateType=`                    | `getRateDetail`  |
| POST   | `/cars/book`                 | confirmación (montos numéricos→Money)                | `confirm`        |
| POST   | `/cars/reservation`          | `{lastName,confirmationCode,language?}`              | `myReservation`  |
| POST   | `/cars/reservations/cancel`  | `{lastName,confirmationCode}`                        | `cancel`         |
| POST   | `/cars/reservations/release` | `{lastName,referenceCode}`                           | `release`        |
| GET    | `/cars/daily-report`         | `?date?&language?`                                   | `getDailyReport` |

**Provider package:** `@sales-travel/agent-cars` (`providers/agent-cars/`). Factory BYOC + env:
`apps/api/src/providers-agent-cars/agent-cars.factory.ts`. El `source` autoritativo sale de
`AGENT_CARS_SOURCE` / `config.sourceCountry` de la cuenta.

---

## 8.ter Errores al usuario (`apps/api/src/cars/agent-cars-errors.ts`)

El filtro de excepciones devuelve `502` con un mensaje en español ("tú") según el status, el cuerpo y
**la operación**: el mismo "not found" no dice lo mismo en una búsqueda que en una confirmación.

- `404` HTML (ruta inexistente) → configuración: revisar la URL base.
- "Not found"/vencido en `/get-rate-information` o `/confirmation` → la sesión de la tarifa (`uniqid`,
  15 min) expiró. En `/get-matrix` nunca: ahí todavía no hay sesión.
- Vacío o "not found" en `/get-matrix` → no hay autos para esos datos; en `/get-selection`, el auto ya
  no está con esa tarifa.
- "Not found" en `/my-reservation`, `/cancel`, `/release-reservation` → revisar apellido y código.

El log guarda la URL llamada sin query (el token viaja en el query `access-token` desde el 2026-09-30, §1) y, de una página HTML, sólo su
título y su motivo.

## 8.quater Pantalla de autos (`apps/web-b2b/src/app/(app)/autos`)

Rediseñada el 2026-09-30 con el esquema de hoteles:

- **Buscador** que se pliega detrás de la barra de la búsqueda al llegar resultados ("Editar búsqueda").
  Lugares por autocompletado (aeropuerto por IATA; ciudad como `City`/`City2` con coordenadas),
  horarios cada 30 min, forma de pago y tipo de tarifa. La validación usa la hora del lugar de
  recogida (`timezone` del suggest), no la del vendedor.
- **Resultados** con filtros del lado del cliente y en la URL (precio total máximo, clase, transmisión,
  pasajeros, kilometraje ilimitado, aire, arrendadora), hoja de filtros en el teléfono, orden y una
  tira de clases con su precio "desde". Clase, transmisión y combustible salen del SIPP (ACRISS), no
  del texto del proveedor. Tarjeta con foto, modelo "o similar", total del alquiler y precio por día.
- **Conductor**: la tarifa vale 15 min y el contador está a la vista; al vencer, "Renovar tarifa"
  repite la selección del mismo auto sin perder lo cargado. Extras, número de vuelo y ON HOLD (sólo
  con más de 48 h al retiro, con el plazo para activarla). El reparto del precio no muestra el neto
  del proveedor: lo del mostrador pasa tal cual y el markup va en lo que se cobra al reservar.
- **Confirmación** con el código grande y copiable, el voucher a un toque y "Nueva búsqueda".

## 8. Endpoints resumen (colección Postman)

| Endpoint               | Método   | Path                                        |
| ---------------------- | -------- | ------------------------------------------- |
| FindOffices            | GET      | `/v2/sites/find-offices`                    |
| Rates                  | GET      | `/v2/sites/rates`                           |
| GetMatrix (aeropuerto) | GET      | `/v2/sites/get-matrix`                      |
| GetMatrix (ciudad)     | GET      | `/v2/sites/get-matrix`                      |
| GetSelection           | GET      | `/v2/sites/get-selection`                   |
| GetRateInformation     | GET      | `/v2/sites/get-rate-information`            |
| Confirmation           | POST     | `/v2/sites/confirmation`                    |
| Cancel                 | POST     | `/v2/sites/cancel`                          |
| MyReservation          | POST     | `/v2/sites/my-reservation`                  |
| Release                | POST     | `/v2/sites/release-reservation` (verificar) |
| GetDailyReport         | GET/POST | `/v2/sites/get-daily-report` (verificar)    |

---

## 9. Revisión de la guía v2.0 (2026-09-30)

Con la cuenta de desarrollo de Regional Yopal (usuario del portal y token de pruebas los tiene el
founder). Lo que cambió o no estaba en esta referencia:

- **Autenticación IP + token.** Cada token vale sólo desde la IP registrada. El token de pruebas dio
  `401` en dev, prod y `api2`, en query, cabecera, Bearer y Basic, desde la IP de desarrollo y desde
  el servidor: hay que pedirle a AgentCars que registre la IP pública del servidor.
- **URLs contradictorias.** La introducción publica `https://api.agentcars.com/api2/v2/sites` y, para
  desarrollo, `https://api.dev.agencars.com/api2/v2/sites` (sin la "t"). Cada servicio publica
  `https://api.dev.agentcars.com/v2/sites/…` y `https://api.agentcars.com/v2/sites/…`. Probado el
  2026-09-30: `agencars.com` no resuelve y `/api2/v2/sites` da el 404 HTML en los dos hosts; sólo
  `/v2/sites` existe. Detalle de get-rate-information publica además `www.agentcars.com/api2/…`.
- **Obligatorios nuevos.** `pickUpAddress` y `dropOffAddress` (por defecto `NA`) en getMatrix y
  getSelection, y `ccrc` en getSelection. Sin un obligatorio, AgentCars contesta "The requested page
  does not exist2.". El ACL manda `NA`.
- **Errores de búsqueda desde el 2026-10-13 (breaking).** getMatrix, getSelection y rateInformation
  pasan a `{ success: false, error, message, code, data }`: "sin tarifas" es HTTP 200 con code 13000
  (antes 412) y parámetros inválidos es 422 con code 13001 (antes 412, o 200 con `{"error": {campo:
[...]}}` en getMatrix). El cliente HTTP trata como error cualquier 2xx con esa forma o con
  `{"error": "..."}` (antes la matriz inventaba un auto vacío y una cancelación rechazada se daba por
  hecha), getMatrix devuelve la búsqueda vacía para "sin tarifas" en los dos formatos, y los mensajes
  leen el detalle por campo de `data`.
- **Confirmación.** La página de errores dice que sin `rateIdentifier` responde `INCOMPLETE_REQUEST`,
  aunque la tabla de parámetros no lo lista y el changelog dice que no es contractual: se lleva el de
  la oferta de getMatrix tal cual. `age`: la tabla pide un código (1: más de 25, 2: 21-24, 3: menos de 21) y el ejemplo manda la edad (`30`); se sigue mandando la edad, como en junio. Pregunta abierta
  para AgentCars.
- **Imágenes.** Sin foto de la rentadora, `img` trae `default-noimage.png`: el mapper lo trata como sin
  foto.
- **Certificación.** Pruebas MIA-MIA (Hertz), FLL-FLL (Budget), MIA-LAX (Alamo), MCO-MCO (Sixt),
  CDG-CDG (Avis), MAD-MAD (Europcar) y Miami Beach por ciudad, con logs de request/response,
  capturas y el voucher en PDF. Las reservas de prueba van con `lastName = Test` (AgentCars las
  cancela solas) y hay que cancelarlas. El voucher prepago debe mostrar `voucherAmount` y todo
  `voucherInformation`: el voucher en PDF y `voucherAmount` todavía no están.
