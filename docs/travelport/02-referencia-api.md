---
titulo: 'Travelport JSON Air v11: referencia usada por el ACL y pendientes de sandbox'
fecha: 2026-11-26
estado: implementado y probado en preproducción en diciembre de 2026 (docs/qa/02); contrastado con el DevKit v26.11.1 y con las notas de versión hasta el 2027-01-02
---

# Travelport: referencia de la API y pendientes de sandbox

Complementa [01-analisis-integracion.md](./01-analisis-integracion.md). Aquí está **lo que el código de
`providers/travelport` asume** sobre la API, con su fuente, y la lista de cosas que hay que confirmar la
primera vez que haya credenciales.

Fuente: ayuda Air v11 (`support.travelport.com/webhelp/JSONAPIs/Airv11/Content/Air11/…`), leída el
2026-11-26. Las páginas de referencia son largas y no se pudieron leer completas; donde dice
**sin ejemplo** es que la estructura sale de la tabla de campos y no de un cuerpo de ejemplo.

## 1. Qué quedó construido

| Pieza                                                                   | Dónde                                                            | Estado                                       |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------- |
| ACL: config, token OAuth, cliente HTTP, errores                         | `providers/travelport/src/{config,auth,http,errors}.ts`          | Hecho, con tests                             |
| Búsqueda → `Offer` canónica (solo ida, ida y vuelta, multidestino)      | `src/shop/`                                                      | Hecho, fixtures sintéticos                   |
| AirPrice por referencia → revalidación                                  | `src/price/`                                                     | Hecho                                        |
| Reserva por workbench (crear → oferta → viajeros → commit en dos pasos) | `src/booking/`, `travelport-flight.adapter.ts`                   | Hecho                                        |
| Lectura, cancelación (post-commit + `cancelitems`)                      | idem                                                             | Hecho                                        |
| Emisión (FOP cash/factura + pago + commit), verificación de tiquetes    | `src/ticketing/`                                                 | Hecho, **apagado** (`TRAVELPORT_OPERATIONS`) |
| Void GDS en lote + cancelación (`cancelOrderAudited` con `VOID`)        | idem                                                             | Hecho, **apagado**                           |
| Factory BYOC, filtro de errores, registro                               | `apps/api/src/providers-travelport/`, `providers.module.ts`      | Hecho, `opt-in`                              |
| Spec de credenciales, catálogo de gobierno                              | `provider-specs.ts`, `packages/domain/src/governance/catalog.ts` | Hecho                                        |
| Formulario y ficha en el panel                                          | `apps/web-b2b/src/lib/provider-{forms,display}.ts`               | Hecho                                        |
| Asientos, ancillaries, cambios, reembolso NDC, NDC en general           | —                                                                | **No construido**                            |

Cómo se enciende para probar (cuando haya credenciales):

1. Cargar la cuenta en Mi Red → Credenciales → Travelport (entorno `pp`, estado `active`).
2. Encender Travelport para ese tenant en el panel de superadmin (nace `opt-in`).
3. Para emisión y void: `TRAVELPORT_OPERATIONS=issue,void` en el entorno de la API.

## 2. Estructuras que asume el código

### Autenticación

`POST https://auth.pp.travelport.net/oauth/token`, formulario `grant_type=password`, `username`, `password`,
`client_id`, `client_secret`. Respuesta `access_token`, `expires_in`. **Verificado en la guía.**

### Cabeceras

`Authorization`, `Accept-Encoding: gzip, deflate`, `Accept-Version`, `Content-Version`, `Cache-Control`,
`TraceId` (nuestro `requestId`) y `XAUTH_TRAVELPORT_ACCESSGROUP` **o** `TVP-PCC-CORE: {PCC}_{GDS}`.

### Búsqueda — `POST /11/air/catalog/search/catalogproductofferings`

```
CatalogProductOfferingsQueryRequest
  CatalogProductOfferingsRequest {@type CatalogProductOfferingsRequestAir}
    offersPerPage, maxNumberOfUpsellsToReturn, contentSourceList[]
    PassengerCriteria[] {number, passengerTypeCode, age}
    SearchCriteriaFlight[] {departureDate, legSequence, From{value}, To{value}}
    SearchModifiersAir.CabinPreference[] {preferenceType, cabins[]}
    PricingModifiersAir {currencyCode}
    CustomResponseModifiersAir {SearchRepresentation: Journey}
```

Respuesta: `CatalogProductOfferings{Identifier, CatalogProductOffering[]{id, sequence, ProductBrandOptions[]
{ProductBrandOffering[]{Brand.BrandRef, Product[].productRef, TermsAndConditions.termsAndConditionsRef,
CombinabilityCode[], BestCombinablePrice, ContentSource}}}}` + `ReferenceList[]` (Flight, Product, Brand,
TermsAndConditions). **Estructura verificada; cuerpo completo de ida y vuelta sin ejemplo.**

### AirPrice — `POST /11/air/price/offers/buildfromcatalogproductofferings`

`OfferQueryBuildFromCatalogProductOfferings.BuildFromCatalogProductOfferingsRequest{CatalogProductOfferingsIdentifier,
CatalogProductOfferingSelection[]{CatalogProductOfferingIdentifier, ProductIdentifier[]}}`. Respuesta
`OfferListResponse{Identifier (termina en _PC), OfferID[]{id, Price, TermsAndConditionsFull[]}}`. **Verificado.**

### Workbench

| Paso        | Llamada                                                                                                                          | Fuente                                |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Crear       | `POST /11/air/book/session/reservationworkbench` cuerpo `{"@type":"ReservationID"}`                                              | Verificado                            |
| Oferta      | `POST …/book/airoffer/reservationworkbench/{id}/offers/buildfromcatalogproductofferings`                                         | Verificado                            |
| Viajeros    | `POST …/book/traveler/reservationworkbench/{id}/travelers`, uno por llamada                                                      | Verificado (sin ejemplo de respuesta) |
| Commit      | `POST /11/air/book/reservation/reservations/{id}` + `ReservationQueryCommitReservation`                                          | Verificado                            |
| Descartar   | `DELETE /11/air/book/session/reservationworkbench/{id}`                                                                          | Lista de endpoints                    |
| Post-commit | `POST …/reservationworkbench/buildfromlocator?Locator=` sin cuerpo                                                               | Verificado                            |
| Cancelar    | `POST /11/book/reservationworkbench/{id}/reservations/cancelitems` (sin `/air`), `{"@type":"CancelRequest","cancelAllInd":true}` | Verificado                            |
| Leer        | `GET /11/air/book/reservation/reservations/{locator}`                                                                            | Verificado                            |

### Emisión y void

- FOP: `POST /11/air/payment/reservationworkbench/{id}/formofpayment` con `FormOfPaymentCash` o
  `FormOfPaymentInvoice` (la doc exige `InvoiceNumber`: la cuenta no se guarda ni emite sin él, y en NDC se corta antes de pagar); respuesta `FormofPaymentResponse.Identifier` (así escrito en la doc).
- Pago: `POST /11/air/paymentoffer/reservationworkbench/{id}/payments` con
  `Payment{Amount{code,value}, FormOfPaymentIdentifier, OfferIdentifier[]}`.
- Commit: el tiquete vuelve en `Receipt[@type=ReceiptPayment].Document[].Number`.
- Void: `POST /11/documents/void` con `{locator{value}, documentVoid[{documentType}]}`. **Se usa el lote y no
  `PUT ticket/tickets/updatestatus/{n}` porque la doc dice que el individual es sólo ARC, y LATAM liquida por BSP.**

## 3. Contraste con el DevKit oficial (2026-11-27)

Travelport mandó los enlaces del portal. Los DevKits son públicos: se descargó «V11 JSON API Dev Kit GDS
Air Reference Payload Path v26.11.1» (colección Postman con 96 respuestas de ejemplo) y el de NDC v25.11.2.
Las respuestas recortadas que usan los tests están en `providers/travelport/src/__fixtures__/devkit-*.json`
y `src/devkit.test.ts` las recorre.

**Confirmado con datos reales:**

- Horas locales **sin offset** (`"time": "08:20:00"`): la tabla de zonas de `shop/airport-time.ts` era
  necesaria. ORD/DEN salen con -06:00/-07:00.
- `BestCombinablePrice` es el precio **del viaje completo**: la ida y su vuelta combinable (mismo
  `CombinabilityCode`) traen el mismo total.
- El desglose es **por pasajero** con `quantity` (2 × 460,90 = 921,80).
- Cabinas `Economy`, `Business`, `First`; PTC `CNN` con edad e `INF`.
- Localizadores: `Receipt[].Confirmation.Locator` con `source: 1G` y el de la aerolínea aparte;
  `PaymentTimeLimit` en UTC con `Z`; tiquete en `ReceiptPayment.Document[].Number`.
- Cancelación: `cancelitems` sin `/air` con `{"@type":"CancelRequest","cancelAllInd":true}` + commit.
- Errores: `ErrorDetail{category, StatusCode, Message, SourceID, SourceCode}` dentro de HTTP 200.

**Corregido en el código** (habría fallado en el sandbox):

1. Los cuerpos llevan `"@type"` **en la raíz**, sin clave envolvente: búsqueda
   (`CatalogProductOfferingsQueryRequest`), AirPrice y alta de oferta (`OfferQueryBuildFromCatalogProductOfferings`),
   workbench (`{"@type":"ReservationID"}`), commit (`ReservationQueryCommitReservation`), forma de pago y pago.
2. AirPrice y alta de oferta van bajo **`BuildFromCatalogProductOfferingsRequestAir`** (no `…Request`), y el alta
   usa el catálogo **de la búsqueda** aunque haya habido AirPrice.
3. Viajeros **uno por pedido** en `…/travelers` (no `/list`), **antes** de la oferta; el documento usa
   `PersonName`, sin `Nationality`. Se agrega el **contacto primario** (`…/primarycontacts`) con el identificador
   del viajero que devuelve su alta.
4. El ID de la forma de pago vuelve en **`FormOfPaymentResponse.FormOfPayment.Identifier`**; el pago lleva
   `minorUnit`, `currencySource: Charged` y el `id` local de la oferta (`offer_1`).
5. `BrandAttribute.inclusion` llega como **`"Not Offered"`** con espacio; la marca trae `code` (`MAIN`).
6. Una reserva **emitida y luego cancelada** queda sin `Offer`, con `ReceiptCancellation` y el tiquete aún en
   `ReceiptPayment`: se lee como cancelada, no emitida.

## 4. Pendientes de sandbox

1. **Host** `.net` (el DevKit usa variables; las URLs de autenticación son `.net`).
2. **Viajeros**: si GDS acepta `NationalIdentityDocument` (cédula) y cómo se asocia un INF a su ADT (el DevKit no
   lo muestra).
3. **Commit en dos pasos**: forma exacta de «Not Processed» con cambio de precio (sin ejemplo en el DevKit).
4. (Resuelto en diciembre de 2026: el void en lote funciona; un tiquete no anulable da el error 2999.) **Void en lote con BSP** y `DocumentVoidListResponse` (el DevKit sólo trae el void individual, ARC).
5. **Códigos de error reales** de «sin disponibilidad», «oferta vencida», «reserva no encontrada».
6. **Opciones por cuenta** que rompan en producción, como el TJR de Sabre (H-07).
7. **Credenciales**: Travelport manda sólo `client_id`/`client_secret`; usuario y contraseña los crea el admin
   en MyTravelport → Credential Access Manager, y el access group/PCC sale con el aprovisionamiento.

## 5. Qué falta construir

- Asientos (`search/seat/catalogofferingsancillaries/seatavailabilities`) y su reserva en el workbench.
- Ancillaries/EMD, cambios GDS y NDC, reembolso NDC.
- NDC en general: el código acepta `contentSources: GDS,NDC`, pero ningún flujo NDC está probado.
- Arnés de sandbox con evidencia redactada, como `apps/api/src/providers-sabre/cert-run/`.
