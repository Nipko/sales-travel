# 22 · Sección legal y pie de página

> 2026-12-24. Textos en revisión: **un abogado debe aprobarlos antes de que rijan.** Mientras
> `LEGAL_EFFECTIVE_DATE` sea `null`, en producción `/legal` responde 404 y ningún pie la enlaza.

## Cómo se publica

1. El abogado aprueba los textos (`apps/web-b2b/src/components/legal/content/`).
2. Se cierran los pendientes de abajo que cambien un texto.
3. En `apps/web-b2b/src/lib/legal/publication.ts` se escribe la fecha de vigencia (`AAAA-MM-DD`).
4. Al cambiar una política después, se sube su `version` en `lib/legal/index-entries.ts`.

Para verla sin publicar: `next dev`, o un build con `NEXT_PUBLIC_LEGAL_PREVIEW=1`.

## Qué dato es de quién

| Dónde                                                        | Quién aparece                      | De dónde sale             |
| ------------------------------------------------------------ | ---------------------------------- | ------------------------- |
| Login, invitación, restablecer, olvidé, verificar y `/legal` | Planetour (operador)               | `lib/legal/company.ts`    |
| Menú del panel (escritorio y móvil)                          | Agencia arriba, operador en el pie | sesión y `company.ts`     |
| Cotización, voucher y PDF para el cliente final              | La agencia                         | `resolve_tenant_branding` |

En las pantallas públicas todavía no se sabe la agencia: `resolve_tenant_by_host` (0033) existe pero no
se usa. `SiteFooter` recibe la empresa como propiedad obligatoria, así que servirlo con los datos de una
agencia no exige tocarlo. Un test impide usar los datos del operador en el panel y en los documentos.
El tenant no tiene razón social, NIT, dirección ni RNT: sin esos campos los documentos de la agencia no
pueden llevar su RNT.

## Pendientes del founder

### Bloquean la publicación

1. **Revisión de un abogado** de los ocho textos.
2. **Categoría del RNT.** Una mayorista no puede vender al público ni tener contacto comercial con él
   (Decreto 1074 de 2015, art. 2.2.4.3.1.7, parágrafo). El borrador la llama mayorista, pero la
   plataforma prevé que Planetour venda a nombre propio por sucursales. Confirmar con el certificado.
3. **Certificado vigente del RNT**: debe estar publicado en el sitio web, no sólo el número (art. 2.2.4.1.1.11).
4. **Persona o área que atiende los datos personales**: contenido obligatorio de la política (art. 2.2.2.25.3.1, num. 4).
5. **NIT con dígito de verificación, razón social y dirección de notificación judicial** (Ley 1480, art. 50, lit. a).
6. **Fecha de vigencia.**

### Decisiones

7. **Aceptación de términos y autorización de datos.** Sólo la hay en el formulario de PQR. La ley exige poder
   probar la autorización (Ley 1581, arts. 8 y 9). El borrador trae dos textos; no se implementaron.
8. **PQR con radicado: construido.** `/pqr` entrega número, fecha y hora, y `/pqr/consulta` el seguimiento
   (Ley 1480, art. 50, lit. g). Es público **aunque los textos legales no estén publicados**. Se atiende en
   Plataforma → PQR (superadmin); cada una avisa a `PQR_CONTACT_EMAIL`, y una vencida pone en crítico
   Plataforma → Estado. Falta decidir quién las responde. Plazos: 15 días hábiles; 10 en la consulta de datos
   personales (Ley 1581, art. 14). No maneja las prórrogas de la Ley 1581 ni adjuntos: los documentos van por
   correo con el radicado en el asunto. El abogado debe validar los plazos y el texto de la autorización.
9. **Teléfono para reclamos.** Quien los recibe por teléfono debe grabarlos (Ley 1480, art. 58, num. 5, lit. b).
   Por eso el texto lo ofrece sólo para orientación.
10. **Código de conducta contra la ESCNNA**: ¿está adoptado? (Ley 1336, art. 1; Resolución 3840 de 2009).
11. **RNBD**: obligatorio con activos superiores a 100.000 UVT (Decreto 1074, art. 2.2.2.26.1.2).
12. **Contratos** de transmisión de datos con proveedores y con las agencias.
13. **Plazos de conservación** por tipo de dato, cargos de gestión, horarios y condiciones de crédito.
14. **RNT de cada agencia** en su perfil y en sus documentos.

## Lo que el borrador decía y la plataforma no cumple

| Borrador                                  | Realidad                                | Qué dice ahora el texto                    |
| ----------------------------------------- | --------------------------------------- | ------------------------------------------ |
| Guarda evidencia de la autorización       | Sólo en el formulario de PQR            | Sólo que la autorización es necesaria      |
| Autorizaciones para publicidad y análisis | No hay correos comerciales ni analítica | Que no se usan                             |
| Cookies "podrá utilizar"                  | Tres, propias y necesarias              | Las lista; nombre y plazo salen del código |
| Reglas de conservación y supresión        | No hay supresión automática             | Se suprime a solicitud                     |
| Planetour no es plataforma digital        | Es una conclusión jurídica              | Se quitó                                   |

Otros hechos del código a tener en cuenta:

- El documento del viajero se guarda sin cifrar en `orders.passengers`; el del cliente sí se cifra. Los
  textos no prometen cifrado.
- Al cancelar un hotel se libera toda la retención. La penalidad se carga después, a mano.
- No hay operación de reembolso de tiquetes emitidos. La cancelación de actividades sólo existe en el API.
- El pago con tarjeta de una aerolínea está apagado (0102), pero un superadmin puede reactivarlo: si se
  hace, hay que revisar "Tarifas y pagos" y "Reversión del pago".
- Los textos no nombran proveedores: la plataforma puede ocultarlos a una agencia (0036).
- La tarifa administrativa visible está sin decidir y no se menciona.

## Fuentes (leídas el 2026-12-24)

| Tema                                                   | Norma                                                                                 | Fuente                               |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------- | ------------------------------------ |
| Datos personales                                       | Ley 1581 de 2012, arts. 8, 9, 14-16                                                   | secretariasenado.gov.co              |
| Contenido de la política, RNBD                         | Decreto 1074 de 2015, arts. 2.2.2.25.2.8, 2.2.2.25.3.1, 2.2.2.26.1.2                  | funcionpublica.gov.co (i=76608)      |
| Retracto, comercio electrónico, reversión, reclamación | Ley 1480 de 2011, arts. 47, 50, 51, 58                                                | secretariasenado.gov.co              |
| Devolución en 15 días calendario                       | Ley 2439 de 2024, art. 3                                                              | secretariasenado.gov.co              |
| Trámite de la reversión                                | Decreto 587 de 2016                                                                   | funcionpublica.gov.co (i=69037)      |
| Agencias, mayoristas, responsabilidad, 30 días         | Decreto 1074 de 2015, arts. 2.2.4.3.1.6 a 2.2.4.3.2.6                                 | funcionpublica.gov.co (i=76608)      |
| RNT en el sitio                                        | Decreto 1074, art. 2.2.4.1.1.11 (Decreto 1836 de 2021)                                | funcionpublica.gov.co (i=175266)     |
| Incumplimiento, sobreventa, no-show                    | Ley 300 de 1996, arts. 63-65                                                          | secretariasenado.gov.co              |
| RNT y precio total en publicidad                       | Ley 1558 de 2012, art. 30                                                             | secretariasenado.gov.co              |
| Protección de la niñez                                 | Ley 679 de 2001, arts. 16, 17 y 19; Ley 1336 de 2009, art. 1; Resolución 3840 de 2009 | secretariasenado.gov.co, icbf.gov.co |
| Desistimiento aéreo                                    | RAC 3, num. 3.10.1.8 y 3.10.2.14.1                                                    | supertransporte.gov.co               |

**A confirmar por el abogado:**

- La devolución en 15 días de la Ley 2439 figura como condicionalmente exequible; no se leyó la sentencia.
- En vuelos, el Consejo de Estado suspendió provisionalmente parte del numeral del retracto del RAC 3
  (3.10.1.8.2, literales a, b y e) y la Superintendencia de Transporte aplica en su lugar el art. 47 de la
  Ley 1480 (Resolución 3070 de 2022). No se encontró la decisión de fondo ni se leyó el RAC 3 completo.
- El Ministerio publicó en 2026 un proyecto de decreto sobre el RNT: ver si ya se expidió.
- `docs/research/04` cita el Decreto 229 de 2017 para el RNT; lo vigente que se encontró es el Decreto 1836 de 2021.

## Perú y Brasil

Los textos rigen sólo para Colombia. Antes de operar allá hacen falta versiones propias.

| Tema            | Perú                                                                                                                            | Brasil                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Registro        | Directorio Nacional de Prestadores Calificados y distintivo de MINCETUR en el canal digital (D.S. 005-2020-MINCETUR, art. 15.6) | Cadastur (Lei 11.771/2008, art. 22)                                                      |
| Datos           | Ley 29733 y su reglamento, D.S. 016-2024-JUS                                                                                    | LGPD (Lei 13.709/2018): derechos del art. 18 y encargado publicado en el sitio (art. 41) |
| Reclamos        | Libro de Reclamaciones, también virtual; respuesta en 15 días hábiles (Indecopi)                                                | Canal eficaz y CNPJ y dirección en lugar destacado (Decreto 7.962/2013)                  |
| Arrepentimiento | No verificado                                                                                                                   | 7 días en compras a distancia (CDC, art. 49)                                             |
| Vuelos          | No verificado                                                                                                                   | Desistir sin costo en 24 horas si faltan 7 días o más (ANAC, Resolução 400, art. 11)     |
| Niñez           | Código de conducta contra la ESNNA obligatorio (D.S. 005-2020-MINCETUR, art. 18)                                                | No verificado                                                                            |
| Idioma          | Español                                                                                                                         | Portugués                                                                                |
