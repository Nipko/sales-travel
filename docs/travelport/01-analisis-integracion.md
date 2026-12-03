---
titulo: 'Travelport TripServices (JSON Air v11): análisis para integrarlo junto a Sabre y LATAM NDC'
fecha: 2026-11-26
estado: borrador 1 — leído contra la documentación pública, sin credenciales ni llamadas reales
---

# Travelport: análisis de integración como tercer carril aéreo

> **Estado al 2026-11-26:** F1–F3 GDS implementados sin credenciales (búsqueda, precio, reserva,
> lectura, cancelación, emisión y void; los dos últimos apagados). Qué quedó, qué asume y qué hay que
> confirmar en el sandbox: [02-referencia-api.md](./02-referencia-api.md).

## 0. Cómo leer este documento

Convención de evidencia, la misma de `docs/sabre/00-fuentes.md`:

- **VERIFICADO-DOC**: leído en la ayuda oficial de Travelport (Air v11) o en developer.travelport.com el 2026-11-26.
- **[INFERIDO]**: deducción nuestra a partir de lo leído o del código del repo.
- **DESCONOCIDO**: no lo dice ninguna página pública que leímos. Se confirma con Travelport o en el sandbox.

Fuentes leídas (todas el 2026-11-26):

- Portal nuevo: <https://developer.travelport.com/home> (productos Flights, Stays, Pay).
- Ayuda Air v11: <https://support.travelport.com/webhelp/JSONAPIs/Airv11/Content/Air11/AirGuides.htm> y sus guías de
  autenticación (`GeneralProject/Oauth.htm`), primeros pasos, cabeceras comunes (`General/CommonAirHeaders.htm`),
  lista de endpoints (`General/AirEndpointsList11.htm`), búsqueda, precio, reglas tarifarias, reserva, recuperación,
  emisión, cambio/reembolso/anulación, NDC, asientos, ancillaries/EMD y errores.
- Demo: <https://api-demo.travelport.com/trip-segment/type>. Es una aplicación de una sola página; sin navegador sólo
  devuelve el título «API Demo». **No aporta nada a este análisis** hasta abrirla con credenciales.

Lo que **no** se leyó: las páginas de referencia campo a campo (`APIRef_*`), Stays, Pay, y el artículo de la base de
conocimiento con la matriz de capacidades por aerolínea NDC (exige login de cliente). Por eso los cuerpos de request
de §4 son parciales.

> Aviso: la ayuda `support.travelport.com` declara que la reemplaza el portal nuevo y que quedará «parcialmente
> mantenida». Hoy sigue siendo la referencia más completa, pero las rutas de los enlaces van a moverse.

---

## 1. Resumen ejecutivo

1. **Qué aporta Travelport que no tenemos.** Tres cosas, en este orden de valor [INFERIDO]:
   - **BYOC de agencias que viven en Galileo/Worldspan.** Hoy una agencia de la red sólo puede traer credenciales Sabre
     o LATAM. Las que trabajan con un PCC Travelport (1G/1P/1V) y sus tarifas privadas quedan fuera. Es el argumento
     de consolidador de `docs/platform/12-modelo-consolidador-y-plan.md` §3: el PCC define qué tarifas ve el nodo.
   - **Un segundo GDS para comparar precio** sobre las mismas rutas ATPCO. El fan-out, el circuit breaker y
     `offer-dedupe` ya existen para N proveedores (`apps/api/src/search/`).
   - **NDC de aerolíneas de EE. UU. y Europa** (AA, UA, IB, AF/KL, LH Group, BA, etc.) por una sola integración.
2. **Qué NO aporta.** La lista NDC publicada de Air v11 **no incluye LATAM, Avianca, Copa, GOL ni Azul**
   (VERIFICADO-DOC, página NDC Guide). LATAM la seguimos cubriendo directo con `providers/latam-ndc`; para el resto de
   aerolíneas regionales Travelport las vende como **contenido GDS (ATPCO)**, igual que Sabre. Que no estén en la lista
   no significa que no existan: es DESCONOCIDO hasta preguntar.
3. **La API encaja en nuestros puertos**, pero con una diferencia de fondo: la reserva es **con estado** (un
   _workbench_ que vive 30 minutos y se arma con 4 a 7 llamadas antes del `commit`), donde Sabre `createBooking` es una
   sola llamada. El trabajo nuevo está en ese saga y su compensación, no en el mapeo de datos.
4. **Brecha importante de posventa:** la ayuda dice que TripServices **no soporta reembolsos de tiquetes GDS**; sólo
   anulación (void) en ventana y cambios. Reembolso NDC sí. Esto pesa si la meta es posventa point-and-click
   (`docs/platform/12` §4.1).
5. **Esfuerzo estimado:** del orden de la mitad del carril Sabre, porque los seams multi-proveedor, la bóveda de
   credenciales, el kill-switch y el modelo canónico ya existen [INFERIDO]. Bloqueante real: contrato + PCC. Lo
   técnico puede arrancar ya con credenciales de prueba (`my.travelport.com/v2/get-trial`, VERIFICADO-DOC).

**Recomendación:** pedir hoy las credenciales de prueba y en paralelo la conversación comercial con tres preguntas
cerradas (§9). Construir F1 (búsqueda + precio, sólo GDS) en cuanto haya credenciales; decidir F2+ con las respuestas
comerciales en la mano.

---

## 2. Dónde encaja frente a lo que ya tenemos

| Capacidad                  | LATAM NDC (directo)       | Sabre (GDS + NDC vía Sabre)           | Travelport (propuesta)                                                      |
| -------------------------- | ------------------------- | ------------------------------------- | --------------------------------------------------------------------------- |
| Contenido                  | Sólo LA/JJ, NDC 21.3 XML  | ATPCO multi-aerolínea                 | ATPCO (1G) + NDC de ~22 aerolíneas + «Low Cost» (VERIFICADO-DOC, portal)    |
| Formato                    | XML NDC                   | REST JSON (BFM, Booking Management)   | REST JSON propio (Catalog/Offer/Reservation), **no NDC XML**                |
| Reserva                    | `OrderCreate` (1 llamada) | `createBooking` (1 llamada)           | Workbench: crear → oferta → viajeros → contacto → commit (stateful, 30 min) |
| Emisión                    | Aerolínea                 | `fulfillTickets` desde PCC de emisión | GDS: Travelport; NDC: la aerolínea. Mismo `commit` con pago en el workbench |
| Void                       | `OrderCancel`             | `cancelBooking` + void                | GDS `PUT ticket/tickets/updatestatus/{id}`; NDC cancel en workbench         |
| Reembolso                  | Parcial                   | Por construir                         | **GDS no soportado por la API**; NDC sí (refund quote + cancel)             |
| Asientos / ancillaries     | `ServiceList`             | Hecho (`seats/`, `ancillaries/`)      | Sí, GDS y NDC; sólo EMD-A                                                   |
| Credencial por nodo (BYOC) | Cuenta LATAM              | EPR + PCC + PCC de emisión            | OAuth (user/pass/client) + access group o `TVP-PCC-CORE` `{PCC}_{GDS}`      |

Consecuencia para la búsqueda [INFERIDO]: un mismo vuelo LA puede llegar por tres carriles (LATAM NDC, Sabre ATPCO,
Travelport ATPCO). `offer-dedupe.ts` tiene que seguir prefiriendo la tarifa más barata **y** desempatar por la fuente
preferida del tenant; hay que revisar que la clave de dedupe no dependa de campos que sólo trae Sabre.

---

## 3. Autenticación, entornos y cabeceras

**OAuth 2.0 password grant** (VERIFICADO-DOC, `Oauth.htm`):

- `POST https://auth.pp.travelport.net/oauth/token` (preproducción) / `https://auth.travelport.net/oauth/token`
  (producción). Formulario: `grant_type=password`, `username`, `password`, `client_id`, `client_secret`.
- Token de **24 h**. Se cachea y reutiliza; límite de 50 pedidos de token por segundo por IP.
- Credenciales: la prueba las manda por correo; un cliente recibe `client_id`/`client_secret` y crea identidades en
  MyTravelport (Credential Access Manager), separadas para producción y preproducción.

**Base:** `https://api.pp.travelport.net/11/air/` y `https://api.travelport.net/11/air/`. Algunas rutas cuelgan de
`/11/` sin `/air` (cancelar ítems del workbench, documentos, void en lote, elegibilidad y búsqueda de cambio GDS).
⚠️ La guía de recuperación escribe el host con `.com`; el resto con `.net`. DESCONOCIDO cuál vale: confirmarlo en el
sandbox antes de fijarlo en `config.ts`.

**Cabeceras** (VERIFICADO-DOC, `CommonAirHeaders.htm`):

| Cabecera                                             | Uso                                                                                                     |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `Authorization: Bearer …`                            | Siempre                                                                                                 |
| `XAUTH_TRAVELPORT_ACCESSGROUP` o `TVP-PCC-CORE`      | Una de las dos. `TVP-PCC-CORE` = `{PCC}_{GDS}` (p. ej. `79JP_1G`). Si van las dos, gana el access group |
| `Accept-Encoding: gzip, deflate`                     | **Obligatoria.** Sin ella Travelport no habilita tráfico productivo (error 2514)                        |
| `Accept-Version` / `Content-Version`                 | `11` o `11_1`. Búsqueda y precio llevan `Accept-Version`; reserva, asientos y emisión `Content-Version` |
| `TraceId`                                            | Opcional; vuelve en `traceId`. Sirve para correlacionar con nuestro `request-context`                   |
| `TVP-Feature-Set`, `ActionContextCode`, `RetainFlag` | Sólo en cambios/cancelación NDC                                                                         |

**Lectura para BYOC** [INFERIDO]: el access group va atado a la identidad OAuth y trae PCC, moneda, punto de venta e
impresoras. `TVP-PCC-CORE` permite elegir el PCC por llamada con el mismo token. Eso habilita el patrón consolidador
(una identidad del consolidador operando en el PCC de cada agencia) **sólo si Travelport autoriza esos PCC a esa
identidad** — DESCONOCIDO, y es justo el equivalente del _branch access_ de Sabre. Pregunta comercial obligatoria.

**Spec de credenciales propuesta** para `apps/api/src/provider-credentials/provider-specs.ts`:

| Clave          | Secreto | Nota                                                                  |
| -------------- | ------- | --------------------------------------------------------------------- |
| `username`     | no      |                                                                       |
| `password`     | sí      |                                                                       |
| `clientId`     | no      |                                                                       |
| `clientSecret` | sí      |                                                                       |
| `accessGroup`  | no      | Opcional si va `pcc` + `gds`                                          |
| `pcc`, `gds`   | no      | `gds` ∈ `1G`/`1P`/`1V`; arman `TVP-PCC-CORE`                          |
| `environment`  | no      | `PP`/`PROD`, **derivado de los hosts** como hace `sabreAccountIssues` |

El token se cachea por `provider_account` (no global), igual que el de Sabre: dos agencias BYOC nunca comparten token.

---

## 4. Ciclo de vida y mapeo a nuestros puertos

Rutas relativas a `/11/air/` salvo aviso. Puertos en `packages/domain/src/ports/`.

### 4.1 Búsqueda → `FlightSearchPort` (+ `FlightReturnSearchPort`, `FlightMoreFaresPort`)

- `POST catalog/search/catalogproductofferings` (VERIFICADO-DOC). `contentSourceList`: `GDS`, `NDC` o ambos; **sin
  `NDC` sólo vuelve GDS**. `SearchRepresentation` `Journey` (por defecto) o `Leg`.
- Ida y vuelta por tramos: `.../catalogproductofferings/buildnext` → candidato natural para `FlightReturnSearchPort`.
- Más tarifas/marcas de un vuelo: `.../buildoptions` (sólo GDS, hasta 99 upsells) → `FlightMoreFaresPort`.
- Respuesta: `CatalogProductOfferings` + `ReferenceList` (vuelos, productos, marcas, términos) + `Result`.
- **Trampas:**
  - En `Journey` hay que mandar `offersPerPage` o fallan las llamadas posteriores por referencia.
  - Caché de búsqueda en Travelport: **12 min GDS / 34 min NDC**. Precio y alta en workbench por referencia tienen que
    ocurrir dentro de esa ventana. **Nuestra caché de búsqueda (`search-cache.adapter.ts`) no puede servir ofertas
    Travelport más viejas que eso** [INFERIDO]; o el TTL por proveedor baja a < 12 min, o el precio cae a la variante
    de payload completo (`buildfromproducts`), que no depende de la caché.
  - Desde Air Offer 25.11.51.3 el precio se lee de `BestCombinablePrice`; `ProductBrandOffering/Price` desapareció.
  - Multidestino: hasta 6 O&D en GDS, 3 en NDC.
  - Los IDs (`o0`, `p0`; en NDC con prefijo de aerolínea, `QF_CPO0`) son **relativos a la respuesta**: el `offerRef`
    tiene que llevar el identificador del catálogo + el de la oferta, y el resto ir a `provider.raw`, como ya se hace
    en LATAM tras el hallazgo de los 255 caracteres.

### 4.2 Precio → `OfferPricePort`

- Por referencia: `POST price/offers/buildfromcatalogproductofferings`. Completo: `POST price/offers/buildfromproducts`.
- Obligatorio para low cost y parte de NDC; recomendado para el resto. Mandar modificadores en el precio **reemplaza**
  los de la búsqueda.
- Modificadores útiles: `fareType` (`PublicAndPrivateFares` por defecto, `NetFaresOnly` en GDS), `currencyCode`,
  `validatingCarrier`, `OrganizationIdentifier` (account code), `SellCity`.
- Con el BIN de la tarjeta (4–6 dígitos) devuelve cargos OB. **No mandamos BIN** en fase 1 (sin tarjetas, §6).
- Reglas: `GET farerule/farerules` (corto, largo o estructurado ATPCO Cat 31/33/16). En NDC sólo penalidades.

### 4.3 Reserva → `OrderCreatePort` + `AuditedOrderCreatePort`

Secuencia (VERIFICADO-DOC, Booking Guide):

1. `POST book/session/reservationworkbench` → `workbenchID`.
2. `POST book/airoffer/reservationworkbench/{id}/offers/buildfromcatalogofferings` (o `buildfromproducts`).
3. `POST book/traveler/reservationworkbench/{id}/travelers/list` (todos los viajeros en una llamada; INF exige ADT).
4. `POST book/primarycontact/reservationworkbench/{id}/primarycontacts`.
5. Opcional: SSR (`specialservices/list`), remarks (`reservationcomments/list`), accounting, travel agency.
6. `POST book/reservation/reservations/{id}` → **commit**: crea la reserva retenida (o emite si hay pago, §4.5).

Alternativa: **Unified Checkout** `POST book/reservation/reservations/build`, una sola llamada sin workbench
(VERIFICADO-DOC que existe; DESCONOCIDO qué soporta). Si cubre GDS y NDC, simplifica el saga a la forma de Sabre.
**Es lo primero a probar en el sandbox.**

Diseño del saga [INFERIDO]:

- El workbench vive **30 min**; el saga tiene que terminar dentro, con el reloj desde el paso 1.
- **El precio se calcula en el commit, no al agregar la oferta**: un modificador sin tarifa revienta en el commit
  («No Fare Found»). El `OfferPricePort` previo no garantiza el commit.
- Compensación antes del commit: `DELETE book/session/reservationworkbench/{id}`. Después del commit no hay rollback:
  se cancela la reserva (§4.4).
- Commit en dos pasos (sólo GDS): `enableTwoStepCommitInd=true` + `errorWhenOfferPriceChangesInd` y
  `errorWhenScheduleChangesInd`. Encaja con nuestro principio «fail loud»: **activarlo en GDS** y devolver el cambio de
  precio al vendedor en vez de aceptarlo en silencio. NDC no lo soporta.
- `autoDeleteDate` (≤ 331 días) y la reserva «cascarón» en GDS si falla: decidir si lo queremos; un cascarón es un PNR
  que alguien tiene que limpiar.
- Localizador en `Receipt[].Confirmation.Locator.value`. **NDC devuelve dos**: el de la aerolínea y el pasivo de
  Travelport (`source` 1G/1P/1V). Se guarda el de Travelport para releer y el de la aerolínea para el cliente.
- Límite de emisión (~24 h) en `PaymentTimeLimit` y `TermsAndConditionsFull/ExpiryDate`, en UTC → alimenta el TTL que
  ya maneja `orders` para Sabre.
- `audit` / `providerRaw`: lista blanca con workbenchID, locators, `twoStepCommit`, y los `SourceCode` de warnings.

### 4.4 Lectura, modificación y cancelación → `OrderManagePort`, `OrderModificationReadPort`, `OrderModifyPort`

- Leer: `GET book/reservation/reservations/{locator}?detailViewInd=true`.
- Toda posventa pasa por un **workbench post-commit**: `POST book/session/reservationworkbench/buildfromlocator?Locator=…`
  y luego `commit`.
- Cancelar segmentos/ítems: `POST /11/book/reservationworkbench/{id}/reservations/cancelitems` (**sin `/air`**). No
  sirve para modificar NDC.
- Historial: `GET book/reservation/bookingfilehistory/{locator}` → útil para conciliación y para el «UNVERIFIED» de
  `OrderCancelAudit`: si un cancel da timeout, se relee aquí antes de reintentar.

### 4.5 Emisión, void y reembolso → `TicketingPort`

- Emitir: workbench post-commit → `POST payment/reservationworkbench/{id}/formofpayment` → `POST
paymentoffer/reservationworkbench/{id}/payments` (referencia a los offer IDs, una FOP por request) → commit.
- Listar/leer tiquetes: `GET receipt/reservations/{locator}/receipts`, `POST ticket/tickets/getbylocator`.
- **Void GDS:** `PUT ticket/tickets/updatestatus/{ticketID}` o en lote `POST /11/documents/void`. Encaja directo con
  `TICKET_OPERATIONS = ['VOID']` de `apps/api/src/providers/provider.types.ts`.
- **Void/cancel NDC:** workbench post-commit → `POST receipt/reservation/{id}/receipts?OfferIdentifier=…`
  (⚠️ la cabecera común escribe `receipt/reservations`; confirmar).
- **Reembolso:** NDC sí (`.../offers/canceloffer` como cotización y luego cancel; va a la FOP original). **GDS: la
  ayuda dice que TripServices no lo soporta.** Reembolso manual e involuntario tampoco. → El reembolso de un tiquete
  GDS Travelport sería back-office en Smartpoint, fuera de la plataforma.
- Colas: `POST queue/queue`, `/list`, `/remove` → material para el ítem «colas operativas» (`docs/platform/12` §4.1).

### 4.6 Asientos y ancillaries → `SeatMapPort`, `AncillaryPort`

- Mapa: `search/seat/catalogofferingsancillaries/seatavailabilities` (⚠️ la doc lo da como GET en un sitio y POST en
  otro). Reserva de asiento por segmento con `buildancillaryoffersfromcatalogofferings`.
- Ancillaries: `POST ancillaryshop/catalogofferingsancillaries`; precio obligatorio en NDC
  (`ancillaryprice/...`), no soportado en GDS.
- Sólo **EMD-A**. En NDC todos los asientos se reservan en la misma sesión de workbench, y algunas aerolíneas exigen
  el pago ahí mismo.
- Estados de asiento `A`/`O`/`R`/`N` → mapeo directo a `packages/canonical/src/seat-map.ts`.

### 4.7 Cambios (exchange)

- GDS: `POST /11/eligibility/ticketchangeeligibilities` → `POST /11/exchangesearch/catalogofferingsairchange` (hasta
  100 ofertas) → oferta al workbench → FOP si hay cobro → pago (aunque sea cero) → commit con `payLaterInd`.
- NDC: `change/catalogofferingsairchange` → `reprice/...` → `POST modify/reservations/{locator}`, con
  `TVP-Feature-Set: EnhancedAirChangeWorkflow`.
- Es un flujo propio; hoy `OrderModifyPort` sólo cubre lo que hace Sabre. Fase 4.

---

## 5. Errores: mismo problema que Sabre, ya resuelto allá

- Errores en `Result/Error`, avisos en `Result/Warning`, con `StatusCode`, `Message`, `SourceID` (`API`, `1G` o la
  aerolínea) y `SourceCode` por rangos: 2000 sistema/cabeceras/auth, 3000 precio, 4000 reserva, 8000 ancillaries,
  9000 búsqueda, 20000 cambios, 21000 elegibilidad (VERIFICADO-DOC, lista parcial).
- **Muchos errores llegan con HTTP 200.** La caída de comunicación con el host es `StatusCode` 200, «COMMUNICATION
  ERROR», `SourceCode` 2599.
- Reutilizar la arquitectura de `providers/sabre/src/errors.ts` (recorrer el sobre, vocabulario cerrado, éxito
  parcial, severidad declarada) y la de `redaction.ts` (nunca texto libre del proveedor a `domain_events`). No copiar
  el código: extraer lo genérico a un helper compartido cuando aparezca el segundo uso real [INFERIDO].
- Mapear a 422 los rechazos de negocio (como LATAM, §5b de su doc) y a 502 sólo los de transporte/host.

---

## 6. Pagos y PCI

- Fase 1 es SAQ-A: nunca PAN/CVV en servidor (`CLAUDE.md`). Con Travelport la emisión GDS se hace con FOP
  **cash/agencia/factura** a BSP, igual que el carril Sabre. Las FOP con tarjeta quedan fuera.
- Travelport Pay (tokenización, 3-D Secure) existe en el portal. **No lo evaluamos**; sería una decisión con el
  founder porque introduce un proveedor de pagos que no está en el stack.
- Algunas FOP están restringidas por punto de venta (error 1593): lo descubre el sandbox.

---

## 7. Multimoneda y LATAM

- La moneda por defecto la fija el PCC/access group; hay override en los modificadores de precio. La ayuda sólo
  muestra USD/GBP/AUD/HKD; **COP, BRL y PEN no aparecen en ninguna página leída** (DESCONOCIDO).
- Emisión fuera del país de venta: tarifa base en moneda de origen y total en moneda de emisión → hay que guardar las
  dos en el canónico, como ya hace `money.ts` con LATAM cotizando en BRL desde punto de venta CO [INFERIDO].
- Punto de venta = PCC (no la moneda). Mantener la regla que ya aplicamos en LATAM (`b069b31`): el país sale de la
  cuenta, nunca de la moneda.

---

## 8. Plan propuesto

| Fase | Alcance                                                                                                                                                                                                                                                                               | Depende de                  | Tamaño                                |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ------------------------------------- |
| F0   | Credenciales de prueba; arnés de sandbox (como `cert-run` de Sabre) que graba evidencia redactada                                                                                                                                                                                     | Alta en `get-trial`         | S                                     |
| F1   | `providers/travelport/`: config + auth con caché de token por cuenta, cliente HTTP (gzip, versiones, TraceId), errores; `FlightSearchPort` + `OfferPricePort` sólo GDS; spec de credenciales; registro en `flight-provider.registry.ts` detrás de kill-switch; dedupe con Sabre/LATAM | F0                          | M                                     |
| F2   | `OrderCreatePort` con saga de workbench (o Unified Checkout si alcanza), retenida sin emitir; leer y cancelar                                                                                                                                                                         | F1, PCC real de una agencia | M                                     |
| F3   | `TicketingPort` (FOP agencia, commit, void GDS), asientos y ancillaries GDS, colas                                                                                                                                                                                                    | F2, IATA/BSP en ese PCC     | M                                     |
| F4   | NDC (`contentSourceList: NDC`), cambios GDS/NDC, reembolso NDC                                                                                                                                                                                                                        | Provisión NDC por aerolínea | L                                     |
| Cert | Certificación con Travelport y paso a producción                                                                                                                                                                                                                                      | Contrato                    | 8–16 semanas según `docs/research/03` |

Reglas de diseño que arrastramos de Sabre y LATAM:

- Sin modo simulado: sin credenciales usables, Travelport queda fuera de la búsqueda (`UnavailableProvider`).
- Entorno derivado del host, no declarado.
- Tests: fixtures sintéticos marcados como tales, más capturas reales redactadas del sandbox en cuanto existan.
- Guardas existentes que el nuevo proveedor tiene que pasar: `provider-neutrality.guard`, `adapter-cache-isolation`,
  `kill-switch-wiring.guard`, `sin-ofertas-fabricadas.guard`.

---

## 9. Preguntas abiertas (para Travelport y para el founder)

**Comerciales, bloquean F2+:**

1. ¿Puede una identidad del consolidador operar en el PCC de cada agencia de la red con `TVP-PCC-CORE`? ¿Cómo se
   autoriza (equivalente al _branch access_ de Sabre)?
2. ¿Qué contenido NDC tienen habilitado para puntos de venta CO, BR y PE? En concreto LATAM, Avianca, Copa, GOL, Azul
   y JetSMART, y si «Low Cost» incluye alguna aerolínea regional.
3. Modelo de costo (por segmento, por búsqueda, look-to-book) y si hay cuota de búsquedas sin reserva.

**Técnicas, las resuelve el sandbox:**

4. Host `.net` o `.com`; método del mapa de asientos; ruta `receipt/reservation` vs `receipts`.
5. ¿Unified Checkout cubre GDS y NDC con viajeros, contacto y SSR? Si sí, el saga se simplifica a una llamada.
6. ¿Hay límites de tasa en Air más allá del token? Ninguna página los da.
7. ¿Hay alguna opción por cuenta que rompa en producción, como el TJR de Sabre (H-07)? Preguntarlo explícitamente.

**Para el founder:**

8. ¿Travelport entra por demanda de agencias concretas (BYOC) o como segundo GDS propio? Cambia el orden: BYOC
   prioriza la pregunta 1; segundo GDS prioriza precio y la pregunta 3.
9. Sin reembolso GDS por API, ¿aceptamos que ese caso quede en back-office fuera de la plataforma?
