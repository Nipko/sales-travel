# 23 — Tablero de formas de pago: qué ofrece cada API y cómo se controla

> Estudio del **2027-01-02** sobre los 7 proveedores implementados. La fuente viva es el código: `packages/domain/src/governance/payment-offer.ts`. Este documento explica cómo se usa, qué cambió en cada API y qué falta decidir.

## 1. Cómo funciona

**Plataforma → Formas de pago** (`/admin/plataforma/formas-de-pago`, sólo superadmin) muestra, por proveedor, todas las formas de pago que su API ofrece, las usemos o no.

- **Con interruptor:** las que el código usa y exige. El interruptor escribe la **regla global** de siempre ([17](./17-opciones-de-pago.md)): misma auditoría y misma aprobación si el superadmin es supervisado.
- **Sin interruptor:** las que no están integradas, con el motivo. Un interruptor que no hace nada es peor que ninguno.
- **Alcance real:** en cuántos nodos queda encendida y cuáles deciden distinto. Un perfil o una regla de un nodo le gana a la global, así que apagar acá **no** apaga a un nodo que la encendió por su cuenta. El tablero nombra a esos nodos.
- **«Sin efecto»:** está encendida, pero el proveedor está apagado, hay un apagado de emergencia o falta una variable del servidor.

| Pieza                      | Archivo                                                               |
| -------------------------- | --------------------------------------------------------------------- |
| Estudio (qué existe)       | `packages/domain/src/governance/payment-offer.ts`                     |
| Catálogo (qué se enciende) | `packages/domain/src/governance/catalog.ts`                           |
| API                        | `GET /admin/governance/payment-board` · `PUT /admin/governance/rules` |
| Pantalla                   | `apps/web-b2b/src/app/(app)/admin/plataforma/formas-de-pago/`         |
| Que se exija de verdad     | `apps/api/src/governance/payment-enforcement.test.ts`                 |

## 2. Resultado por API

«Sin cambios» quiere decir que se leyó la documentación vigente. Donde dice «no verificable», el código coincide con la copia que tenemos, pero no se pudo ver si el proveedor cambió algo.

| API                  | ¿Cambió?                                      | Con interruptor                                 | Ofrece y no tenemos                                                                                                     |
| -------------------- | --------------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| LATAM NDC 19.2       | No verificable: el portal pide iniciar sesión | Enlace de pago, efectivo, GOV, tarjeta digitada | Cuotas, pagar al reservar                                                                                               |
| Sabre Booking Mgmt   | Sí: 1.34 vigente, tenemos 1.33                | Efectivo, a cuenta, factura                     | Cheque, misceláneo, tarjeta virtual, forma guardada, cuotas (Brasil), tarjeta, docket, GTR                              |
| Travelport v11       | Sí: mismas rutas, campos y formas nuevas      | Efectivo, factura                               | Efectivo no reembolsable, cheque, tarjeta, cuotas, EasyPay, Flight Pass; sin confirmar: cuenta, BSP, documento, virtual |
| Despegar hoteles v3  | Sí: la cancelación pasó a ser asíncrona       | Cuenta corriente, diferido, tarjeta con token   | Puntos; sin confirmar: efectivo                                                                                         |
| Despegar actividades | Sí: guía y Orlando                            | Cuenta corriente                                | Tarjeta con token, puntos                                                                                               |
| TBO 2.1              | No verificable: documentación no pública      | Ninguna: el cupo va con el proveedor            | Tarjeta nueva y guardada (bloqueadas a propósito: piden CVV)                                                            |
| AgentCars v2         | No verificable: la guía pide iniciar sesión   | Prepago, pago en destino                        | —                                                                                                                       |

## 3. Qué se corrigió con este trabajo

- **Despegar hoteles:** el interruptor de tarjeta no hacía nada y las dos formas que sí se usan (cuenta corriente y diferido) no se podían controlar. Ahora las tres se exigen en PreBook, Book y recuperación. La migración `0116` las deja encendidas donde Despegar ya lo estaba, para no cortar ventas.
- **Despegar actividades:** no estaba en el gobierno. Ahora sí, y nace apagada. Además sigue necesitando `DESPEGAR_ACTIVITIES_ENABLED`.
- **AgentCars:** una forma de pago apagada se avisa al buscar y no recién al reservar.

Y los problemas que encontró el estudio (2027-01-02):

- **Despegar, cancelación:** desde el 2026-12-01 el 200 sólo confirma que recibieron la solicitud. Hoteles y actividades ya no dan la reserva por cancelada hasta que una relectura de `/reservations` la muestra `CANCELLED`. En hoteles, si todavía no lo está, sigue el calendario de verificación de siempre y la cartera se libera al confirmarse. En actividades la orden queda pendiente, no se puede pedir dos veces y se cierra la próxima vez que alguien consulta la reserva: **no hay barrido automático**.
- **Sabre, `ON_ACCOUNT`:** la cuenta tiene un campo nuevo, «Código de pago a cuenta» (`ticketingAccountCode`), que viaja como `customPaymentCode`. Sin él no se guarda la cuenta ni se emite, y el error lo dice. La fuente es la nota 1.33: «The ON_ACCOUNT FOP requires customPaymentCode details».
- **Travelport, factura:** el número de factura es obligatorio en la cuenta si emite con factura, y una reserva NDC se corta antes de pagar.
- **Travelport, fechas UTC:** se revisó y no hacía falta cambiar nada: se respeta la zona cuando viene y se lee como UTC cuando no.
- **Despegar, menores:** se muestra si el precio incluye el IVA cuando Despegar lo informa (`iva_condition`), y se dejó de leer `guaranteed`.

- **AgentCars, cartera (CAMP-166, decisión del founder del 2027-01-02):** se retiene sólo lo que AgentCars le cobra a la agencia. Con pago en destino (`pod`) no se retiene nada ni hace falta cartera. En prepago (`ppd`) se retiene la venta menos lo que el cliente paga en el mostrador, en todos los niveles de la red (migración `0117`). La orden guarda siempre el precio completo.

## 4. Pendientes que encontró el estudio

Lo demás quedó corregido (§3).

| Prioridad | API        | Qué pasa                                                                                                                              | Qué hacer                                                                 |
| --------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Alta      | Sabre      | `ON_ACCOUNT` con su código nunca se probó contra Sabre.                                                                               | Conseguir el código de la cuenta y probar en CERT. No encender hasta ahí. |
| Media     | Travelport | La factura con su número nunca se probó en preproducción.                                                                             | Probar una emisión GDS antes de encenderla.                               |
| Media     | AgentCars  | Lo que se descuenta como mostrador en prepago sale de `taxAprox`, que AgentCars llama «impuestos aproximados».                        | Cotejarlo con el cobro real de la primera reserva prepagada.              |
| Baja      | Despegar   | Una cancelación de actividad en curso sólo se cierra al consultar la reserva.                                                         | Sumar un barrido cuando se abra el acceso a actividades.                  |
| Baja      | Sabre      | Versiones nuevas: Flight Check 2.0, Offer Price 2.x, Get Seats 3.1, ancillaries 1.2. Ninguna de las que usamos tiene fecha de retiro. | Planificar la actualización.                                              |

## 5. Preguntas para los proveedores

- **LATAM:** ¿cambió algo de pagos desde nuestra colección? ¿Qué es `GOV` y quién liquida? ¿Perú exige `TrxDataText`? ¿Por qué el enlace de pago responde vacío o 500 en sandbox?
- **Travelport:** ¿cuándo valen `AgencyAccount`, `BSP`, `Document` y `VirtualPaymentAccount`, y en GDS o NDC?
- **Despegar:** ¿sirve el SDK de Koin para no recibir número ni CVV en nuestro servidor? ¿Se puede usar `CASH`? ¿Cuándo dan acceso a actividades?
- **TBO:** el PDF vigente de la Hotel API.
- **AgentCars:** ¿cómo cobran el prepago a la agencia: crédito, depósito o factura?

## 6. Fuentes

- Sabre: [1.33](https://developer.sabre.com/rest-api/booking-management-api/v1/release-notes/update/1.33-July-14-2026.html), [1.34](https://developer.sabre.com/rest-api/booking-management-api/v1/release-notes/update/1.34-October-22-2026.html), [calendario de retiros](https://developer.sabre.com/guide/api-retirement-schedule/api-retirement-schedule.html).
- Travelport: [notas de versión](https://support.travelport.com/webhelp/JSONAPIs/Airv11/Content/Air11/General/AirReleaseNotes.htm), [formas de pago](https://developer.travelport.com/apis/flights/ticketing/addformofpayment).
- Despegar: [api-docs.despegar.com](https://api-docs.despegar.com).
- LATAM, TBO y AgentCars: sólo las copias del repo (`docs/latam-ndc`, `docs/tbo`, `docs/cars`).

No se llamó a la API de ningún proveedor para este estudio.

## 7. Cómo volver a revisar

1. Leer las notas de versión de cada API (§6) desde la fecha de `reviewedAt`.
2. Actualizar en `payment-offer.ts` la fecha, el resultado y las formas de pago que cambiaron.
3. Para dar interruptor a una forma nueva: primero el código que la usa y la exige, después su entrada en `catalog.ts` y el cambio a `integrated`. `payment-board.test.ts` falla si el estudio y el catálogo no coinciden.
4. Si la forma ya se estaba usando sin control, sumar una migración como la `0116` para no cortar ventas.
