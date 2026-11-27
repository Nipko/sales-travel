---
titulo: 'Travelport JSON Air v11: referencia usada por el ACL y pendientes de sandbox'
fecha: 2026-11-26
estado: implementado sin credenciales — todo lo de abajo sale de la ayuda pública, nada de una llamada real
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
| Crear       | `POST /11/air/book/session/reservationworkbench` cuerpo `{"ReservationID":{}}`                                                   | Verificado                            |
| Oferta      | `POST …/book/airoffer/reservationworkbench/{id}/offers/buildfromcatalogproductofferings`                                         | Verificado                            |
| Viajeros    | `POST …/book/traveler/reservationworkbench/{id}/travelers/list` con `TravelerListRequest`                                        | Verificado (sin ejemplo de respuesta) |
| Commit      | `POST /11/air/book/reservation/reservations/{id}` + `ReservationQueryCommitReservation`                                          | Verificado                            |
| Descartar   | `DELETE /11/air/book/session/reservationworkbench/{id}`                                                                          | Lista de endpoints                    |
| Post-commit | `POST …/reservationworkbench/buildfromlocator?Locator=` sin cuerpo                                                               | Verificado                            |
| Cancelar    | `POST /11/book/reservationworkbench/{id}/reservations/cancelitems` (sin `/air`), `{"@type":"CancelRequest","cancelAllInd":true}` | Verificado                            |
| Leer        | `GET /11/air/book/reservation/reservations/{locator}`                                                                            | Verificado                            |

### Emisión y void

- FOP: `POST /11/air/payment/reservationworkbench/{id}/formofpayment` con `FormOfPaymentCash` o
  `FormOfPaymentInvoice`; respuesta `FormofPaymentResponse.Identifier` (así escrito en la doc).
- Pago: `POST /11/air/paymentoffer/reservationworkbench/{id}/payments` con
  `Payment{Amount{code,value}, FormOfPaymentIdentifier, OfferIdentifier[]}`.
- Commit: el tiquete vuelve en `Receipt[@type=ReceiptPayment].Document[].Number`.
- Void: `POST /11/documents/void` con `{locator{value}, documentVoid[{documentType}]}`. **Se usa el lote y no
  `PUT ticket/tickets/updatestatus/{n}` porque la doc dice que el individual es sólo ARC, y LATAM liquida por BSP.**

## 3. Pendientes de sandbox (en orden)

Cada uno tiene un test con fixture sintético que lo fija; si el sandbox dice otra cosa, se cambia el fixture
por la captura real y se corrige el mapper.

1. **Host `.net` vs `.com`.** El código usa `.net`.
2. **Formato de hora** en `Departure/Arrival.time`: ¿trae offset? Si no, se usa la tabla de zonas de
   `shop/airport-time.ts` y, si falta el aeropuerto, la duración del vuelo. Un segmento sin forma de calcular
   el offset se descarta con aviso `missing-utc-offset`.
3. **`BestCombinablePrice`**: el código asume que es el precio del viaje completo, y que el desglose por
   pasajero es por persona con `quantity`. Si no cuadra, el desglose se omite y AirPrice corrige el total.
4. **Combinación de ida y vuelta por `CombinabilityCode`**: se arma una oferta por ida con la vuelta
   combinable más barata. Confirmar que así se obtiene el precio que luego da AirPrice.
5. **Valores de cabina** (`Economy`, `PremiumEconomy`, `Business`, `First`) en `CabinPreference.cabins`.
6. **Viajeros**: forma de `Nationality`, si GDS acepta `NationalIdentityDocument` (cédula) y cómo asocia un
   INF a su ADT.
7. **Commit en dos pasos**: forma exacta de la respuesta «Not Processed» con cambio de precio.
8. **Contacto**: va en el primer adulto (`Email`, `Telephone`); no se encontró la API de contacto primario.
9. **Void en lote con BSP** y su respuesta `DocumentVoidListResponse.documentStatus[]`.
10. **Códigos de error reales** (`SourceCode`) de «sin disponibilidad», «oferta vencida» y «reserva no
    encontrada»: hoy cualquier `Result/Error` es un rechazo de negocio 422.
11. **Opciones por cuenta** que rompan en producción, como el TJR de Sabre (H-07). Preguntarlo a Travelport.

## 4. Qué falta construir

- Asientos (`search/seat/catalogofferingsancillaries/seatavailabilities`) y su reserva en el workbench.
- Ancillaries/EMD, cambios GDS y NDC, reembolso NDC.
- NDC en general: el código acepta `contentSources: GDS,NDC`, pero ningún flujo NDC está probado.
- Arnés de sandbox con evidencia redactada, como `apps/api/src/providers-sabre/cert-run/`.
