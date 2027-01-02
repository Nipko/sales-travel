# Mapa Completo de la Plataforma — Sales-Travel

**Versión:** 1.1
**Fecha:** 2026-04-24 · **Actualizado:** 2026-11-05 (estado real de módulos, tablas, pantallas y endpoints: §0, §4.5, §5, §6, §10); 2026-09-29 (carteras B2B por moneda y retención en cascada: M5.5, §4.3 y §6)
**Propósito:** Vista única y exhaustiva de TODO lo que se construye. Es la fuente de verdad técnica para Sprint 0 en adelante. Todo lo que no es construcción de plataforma vive en `11-manual-operativo.md`.

---

## Índice

0. [Estado al 2026-11-05](#0-estado-al-2026-11-05)
1. [Principios de diseño](#1-principios-de-diseño-no-negociables)
2. [Mapa jerárquico de módulos](#2-mapa-jerárquico-de-módulos)
3. [Módulo de Identidad y Seguridad](#3-módulo-de-identidad-y-seguridad-detalle)
4. [Modelo de datos completo](#4-modelo-de-datos-completo)
5. [Mapa de pantallas (sitemap UI por rol)](#5-mapa-de-pantallas-sitemap-ui)
6. [Endpoints API por dominio](#6-endpoints-api-por-dominio)
7. [Flujos críticos end-to-end](#7-flujos-críticos-end-to-end)
8. [Sistema de diseño (Design System)](#8-sistema-de-diseño-design-system)
9. [Matriz módulo × ola](#9-matriz-módulo--ola)
10. [Estructura del repositorio](#10-estructura-del-repositorio)

---

## 0. Estado al 2026-11-05

Este mapa nació en abril como el **diseño completo**. Mucho de lo que describe todavía no existe, y
parte de lo que existe se construyó distinto (por ejemplo, `orders` en vez de `BOOKING`, una cola
BullMQ en vez de Temporal). Para no confundir "documentado" con "construido":

- **✅ hecho** · **◐ parcial** · **❌ pendiente** (sólo diseño).
- Lo que está construido se verificó contra los controladores de `apps/api/src` y las migraciones
  `db/migrations` 0001–0093. Las tablas reales están en [§4.5](#45-tablas-reales-migraciones-00010093);
  las rutas reales, en [§6](#6-endpoints-api-por-dominio); el avance del plan, en
  [12 §0](./12-modelo-consolidador-y-plan.md#0-estado-al-2026-11-05).

| Módulo                        | Estado | Qué hay hoy                                                                                                                                                                                                                                         | Dónde                                                                                                                                              |
| ----------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| M0 Identidad y seguridad      | ✅     | Login, sesiones revocables, puestos por nodo, 2FA TOTP obligatorio para todo rol que administra, reconfirmación a los 10 min en acciones de alto impacto, alta sólo por invitación, auditoría. Sin magic link, SSO ni passkeys.                     | `auth/`, `me/`, `tenants/`, `audit/`; docs [14](./14-alta-por-invitacion.md), [15](./15-gestion-de-usuarios.md), [16](./16-roles-y-superadmins.md) |
| M1 Búsqueda                   | ◐      | Vuelos Sabre + LATAM NDC (ida, vuelta con tarifa por trayecto, seat map, niños e infantes con edad), hoteles TBO + Despegar con catálogo propio, autos AgentCars, aeropuertos (OurAirports). Sin caché distribuida ni Giata.                        | `search/`, `hotels/`, `cars/`, `airports/`, `providers-*`, `providers/`                                                                            |
| M2 Package Studio             | ❌     | API `/packages` y tablas (0010); sin pantalla.                                                                                                                                                                                                      | `packages/`                                                                                                                                        |
| M3 Cotizador                  | ◐      | Cotizaciones de vuelos con pasajeros, facturador con datos fiscales (0091), envío por correo y WhatsApp (`wa.me`). Sin IA ni link público.                                                                                                          | `quotations/`                                                                                                                                      |
| M4 Reservas y emisión         | ◐      | Órdenes de vuelo, hotel y auto; emisión, void, reshop, servicios/EMD (0086), seguimiento y avisos de plazo de emisión (0081–0085), post-venta con cola y barrido. Sin saga multi-proveedor.                                                         | `orders/`, `queue/`, `hotels/`, `cars/`                                                                                                            |
| M5 Pagos y cobranza           | ◐      | Carteras B2B por moneda con retención en cascada (M5.5), formas de pago gobernadas (pago de LATAM, enlace de pago LATAM, forma de pago de emisión Sabre, autos). Sin Stripe/MP, métodos locales ni split.                                           | `portfolios/`, `governance/`, `orders/`                                                                                                            |
| M6 Pricing                    | ◐      | Reglas de markup en cascada por la red, aplicadas en vuelos y hoteles; simulador `POST /pricing/waterfall`. Sin versionado, comisión del vendedor ni confidencialidad del neto (G-01, G-02).                                                        | `pricing/`                                                                                                                                         |
| M7 Multi-tenant y white-label | ◐      | RLS forzada, marca heredable (logo, colores), dominio propio (0033), correo propio por nodo (BYO-email). Sin editor de tema ni PWA.                                                                                                                 | `tenants/`, `branding/`, `storage/`, `mail/`                                                                                                       |
| M8 Roles y equipos            | ✅     | Red de 4 niveles, roles desde una sola fuente (`auth/roles.ts`), superadmin pleno y supervisado (0092), `platform_admin` sin acceso (0093). Sin ABAC configurable ni squads.                                                                        | `auth/roles.ts`, `network/`, `platform-admins/`                                                                                                    |
| M9 IA omnicanal               | ❌     | Nada (WhatsApp sólo como enlace `wa.me`).                                                                                                                                                                                                           | —                                                                                                                                                  |
| M10 Contabilidad              | ❌     | —                                                                                                                                                                                                                                                   | —                                                                                                                                                  |
| M11 Facturación electrónica   | ❌     | Sólo los datos del facturador en la cotización (0091).                                                                                                                                                                                              | —                                                                                                                                                  |
| M12 Reporting                 | ◐      | Reportes de ventas reales por moneda; consola de la plataforma (Resumen, Agencias en números). Comisiones sin fuente (`available: false`).                                                                                                          | `reports/`, `admin-console/`                                                                                                                       |
| M13 Apps móviles              | ❌     | Panel web responsive; sin app.                                                                                                                                                                                                                      | —                                                                                                                                                  |
| M14 Soporte                   | ❌     | Anuncios de la plataforma a la red (0079). PQR públicas con radicado (0115). Sin tickets.                                                                                                                                                           | `announcements/`, `pqr/`                                                                                                                           |
| M15 Integraciones             | ◐      | Registry de vuelos y hoteles, BYOC con herencia, habilitación por nodo (0048), gobierno con perfiles (0089), apagado de emergencia y circuito por proveedor (0077), payloads de proveedor (0043), conciliación (0047). Sin feature flags (Unleash). | `providers/`, `provider-*`, `governance/`, `reconciliation/`                                                                                       |
| M16 Operacional               | ◐      | CI/CD en GitHub Actions con deploy a VPS, migraciones, smoke test, crones de catálogos. Sin Unleash, Sentry ni Datadog.                                                                                                                             | `.github/workflows/`, `infrastructure/`                                                                                                            |

**Proveedores conectados:** `sabre` y `latam-ndc` (vuelos), `tbo-hotels` y `despegar-hotels`
(hoteles), `agent-cars` (autos). Cada uno es un paquete en `providers/` con su ACL y su módulo en
`apps/api/src/providers-*`. Ninguno de los demás de §10 (Amadeus, Hotelbeds, Stripe, Alegra…) existe.
Desde el 2026-11-18 Despegar (HotelDO v3) también reserva por la saga con órdenes cuando la agencia
tiene una cuenta en la bóveda; estado, decisiones y pendientes en `docs/despegar/02-brechas-y-plan.md`.

---

## 1. Principios de diseño NO NEGOCIABLES

Toda decisión de construcción se valida contra estos:

1. **Tiempo a venta < 2 minutos.** Cualquier flujo que tarde más es bug, no feature.
2. **Mobile-first siempre.** Vendedor en ruta y cliente final usan móvil. Desktop es complemento.
3. **UX limpia tipo Linear/Stripe/Notion.** Tablas densas con jerarquía clara, no formularios estilo ERP 2012.
4. **Drag-and-drop como verbo central.** El constructor de paquetes es el corazón del producto.
5. **Conversacional first.** WhatsApp es ciudadano de primera clase, no un add-on.
6. **Multi-tenant white-label nativo.** Cada decisión técnica debe respetar aislamiento de tenant.
7. **Cloud-ready día 1.** 15 abstracciones de infra detrás de ports (ver `research/05`).
8. **Eventos antes que estado.** Todo cambio de negocio relevante emite domain event.
9. **Fail loud, recover gracefully.** Circuit breakers, sagas con compensación, kill-switches por proveedor.
10. **Accesibilidad WCAG AA mínimo.** Contraste, keyboard nav, screen readers.

---

## 2. Mapa Jerárquico de Módulos

> Es el mapa objetivo. Qué está construido: [§0](#0-estado-al-2026-11-05).

```
SALES-TRAVEL PLATFORM
│
├── 🔐 M0 — Identidad, Seguridad y Multi-tenant (transversal)
│   ├── M0.1 Auth (login, signup, MFA, SSO, magic link)
│   ├── M0.2 Roles y Permisos (RBAC + ABAC)
│   ├── M0.3 Tenant management (creación, branding, dominios)
│   ├── M0.4 Audit log (event sourcing parcial)
│   ├── M0.5 Secrets vault (cifrado credenciales proveedores)
│   ├── M0.6 Rate limiting y abuse protection
│   ├── M0.7 Compliance helpers (PCI SAQ-A, LGPD, Ley 1581 export/delete)
│   └── M0.8 Consola de la plataforma (resumen, reservas de la red, actividad, sistema, anuncios; superadmins plenos y supervisados)
│
├── 🔍 M1 — Búsqueda y Catálogo
│   ├── M1.1 Buscador unificado (form universal pax/fechas/destino)
│   ├── M1.2 Search Orchestrator (scatter-gather a N proveedores)
│   ├── M1.3 Provider Adapters (Amadeus, Travelport, Sabre, NDC LATAM, HotelDo, Hotelbeds, …)
│   ├── M1.4 Canonical Domain Model (Offer, Itinerary, Segment, Pax, Fare, …)
│   ├── M1.5 Cache distribuida (Redis con TTL granular + stampede protection)
│   ├── M1.6 Mapping Giata (deduplicación hoteles)
│   ├── M1.7 Catálogo enriquecido (destinos, fotos, descripciones, geo)
│   ├── M1.8 Filtros avanzados (precio, escalas, estrellas, régimen, cancelación, valoraciones)
│   └── M1.9 Search analytics (qué buscan, qué no encuentran)
│
├── 🧱 M2 — Package Studio (Constructor drag-and-drop) ⭐ CORAZÓN
│   ├── M2.1 Lienzo de itinerario (canvas tipo Notion/Figma)
│   ├── M2.2 Tarjetas arrastrables (vuelo, hotel, actividad, asistencia, auto)
│   ├── M2.3 Validación de coherencia (fechas, ciudad, pax)
│   ├── M2.4 Cálculo en tiempo real (precio, markup, impuestos, FX, comisiones)
│   ├── M2.5 Sugerencias IA (cross-sell contextual)
│   ├── M2.6 Templates de paquetes (favoritos, recurrentes)
│   ├── M2.7 Compartir cotización (link público, WhatsApp, PDF, email)
│   └── M2.8 Conversión a reserva (1 click)
│
├── 💬 M3 — Cotizador Inteligente
│   ├── M3.1 Generador de cotizaciones (PDF + link web responsive)
│   ├── M3.2 Plantillas con branding tenant
│   ├── M3.3 Generación asistida IA (lenguaje natural → 3 opciones)
│   ├── M3.4 Tracking de cotización (enviada/vista/aceptada/expirada)
│   ├── M3.5 Conversión a reserva
│   └── M3.6 Negociación (ajustar precios, agregar/quitar items)
│
├── 📋 M4 — Reservas y Emisión
│   ├── M4.1 Saga de reserva multi-proveedor (Temporal)
│   ├── M4.2 Compensación automática (revertir holds en fallo)
│   ├── M4.3 Confirmación PNR (vuelos)
│   ├── M4.4 Voucher hoteles / actividades / autos
│   ├── M4.5 Póliza asistencia
│   ├── M4.6 Cola de tickets pendientes + reintentos
│   ├── M4.7 Modificaciones (cambio pax/fecha/ruta)
│   ├── M4.8 Cancelaciones (recálculo de penalidades)
│   ├── M4.9 Trazabilidad completa (audit log por reserva)
│   ├── M4.10 Seguimiento de reservas y avisos de plazo de emisión
│   └── M4.11 Servicios adicionales / EMD sobre una reserva (equipaje, comidas)
│
├── 💰 M5 — Pagos y Cobranza
│   ├── M5.1 Payment Router (Stripe / MP por tenant/país/moneda/BIN)
│   ├── M5.2 Hosted checkout (SAQ-A: Stripe + MP Checkout Pro)
│   ├── M5.3 Métodos locales (PIX, PSE, Boleto, Yape, Plin, OXXO)
│   ├── M5.4 Split payments (Stripe Connect + MP Marketplace)
│   ├── M5.5 Wallet B2B (carteras por moneda con cupo de quien financia; retención en cascada por la red)
│   ├── M5.6 Cash en plataforma (registro de pagos manuales)
│   ├── M5.7 Webhooks normalizer + idempotency + outbox
│   ├── M5.8 Conciliación nocturna automatizada
│   ├── M5.9 Refunds y reembolso anticipado (doble libro)
│   └── M5.10 Antifraude (reglas + score + 3DS challenge)
│
├── 💵 M6 — Pricing & Comisiones (motor parametrizable)
│   ├── M6.1 Reglas por tenant (markup % / fijo)
│   ├── M6.2 Reglas por categoría / destino / temporada / proveedor
│   ├── M6.3 Reglas por tipo de cliente final
│   ├── M6.4 Override manual por reserva (con permiso)
│   ├── M6.5 Comisiones internas (vendedor → agencia → plataforma)
│   ├── M6.6 Versionado de reglas + simulador "what-if"
│   └── M6.7 Audit de cambios de reglas
│
├── 🏢 M7 — Multi-tenant & White-label
│   ├── M7.1 Tenant resolver (host → tenant)
│   ├── M7.2 RLS forzada en Postgres
│   ├── M7.3 Dominio custom (CNAME) + SSL on-demand (Caddy)
│   ├── M7.4 Branding editor (logo, colores, tipografía, favicon)
│   ├── M7.5 Theming engine (CSS variables inyectadas)
│   ├── M7.6 Email branding (DKIM por dominio del tenant)
│   ├── M7.7 PWA white-label generador
│   └── M7.8 Tenant lifecycle (onboarding, suspensión, baja)
│
├── 👥 M8 — Roles, Permisos y Equipos
│   ├── M8.1 Jerarquía (D4 A, doc 12 §3.0, máx. 4 niveles): Planetour (platform) → consolidadores, agencias y sucursales; consolidador → agencias; agencia → sub-agencias. En cada nodo: vendedor → cliente final. El superadmin de Planetour (pleno o supervisado) cuadra la red y no vende; platform_admin retirado y sin acceso (0093)
│   ├── M8.2 RBAC granular (acciones por recurso)
│   ├── M8.3 ABAC (reglas dinámicas: "vendedor solo ve sus clientes")
│   ├── M8.4 Equipos / squads dentro de agencia
│   ├── M8.5 Metas y comisiones por vendedor
│   └── M8.6 Auditoría de acciones sensibles
│
├── 🤖 M9 — IA Omnicanal (Conversacional)
│   ├── M9.1 Channel Gateway (normalizador de mensajes)
│   ├── M9.2 Conector WhatsApp Business API (Meta Cloud API)
│   ├── M9.3 Conector Instagram Messenger
│   ├── M9.4 Conector Telegram Bot
│   ├── M9.5 Conector Webchat embedeable (SDK propio)
│   ├── M9.6 Conector Voz (Twilio + Deepgram + ElevenLabs)
│   ├── M9.7 LLM Router multi-modelo (Claude / GPT / Haiku) — LiteLLM
│   ├── M9.8 Agent Loop (LangGraph) con tool-calling
│   ├── M9.9 Tools: search, quote, hold, book, refund, escalate
│   ├── M9.10 State management (Redis short-term + Postgres+pgvector long-term)
│   ├── M9.11 Guardrails (límites monto, validación identidad, human-in-the-loop)
│   ├── M9.12 Evals y feedback loop (mejora continua)
│   └── M9.13 Cost observability (budget por tenant, alertas)
│
├── 📊 M10 — Contabilidad Propia
│   ├── M10.1 Plan de cuentas configurable (por tenant + multi-país)
│   ├── M10.2 Asientos automáticos por evento (booking, payment, refund, comisión)
│   ├── M10.3 Asientos manuales (con doble validación)
│   ├── M10.4 Cuentas por cobrar / pagar (proveedores y agencias)
│   ├── M10.5 Multi-moneda con FX por fecha de transacción
│   ├── M10.6 Cierre mensual automatizado
│   └── M10.7 Reportes contables (P&L, flujo de caja, balance)
│
├── 🧾 M11 — Facturación Electrónica (multi-país)
│   ├── M11.1 Adapter Colombia (DIAN vía Alegra/Factory HKA)
│   ├── M11.2 Adapter Brasil (NFS-e Nacional vía Focus NFe / dLocal MoR)
│   ├── M11.3 Adapter Perú (SUNAT vía Nubefact)
│   ├── M11.4 Notas crédito/débito
│   ├── M11.5 Documentos soporte (proveedores no obligados)
│   ├── M11.6 Reglas fiscales por país (IVA, ISS, IGV, exenciones turistas)
│   └── M11.7 Reforma Tributária BR (IBS/CBS roadmap 2027+)
│
├── 📈 M12 — Reporting & BI Propio
│   ├── M12.1 Dashboards por rol (founder, admin tenant, vendedor)
│   ├── M12.2 KPIs (GMV, reservas, ticket promedio, conversión, cancelación, LTV, márgenes)
│   ├── M12.3 Filtros avanzados (país, tenant, vendedor, producto, periodo)
│   ├── M12.4 Drill-down y comparativas
│   ├── M12.5 Export CSV/Excel/PDF
│   ├── M12.6 Suscripción a reportes por email
│   ├── M12.7 Embeds (compartir dashboard como link autenticado)
│   └── M12.8 Anomalías IA (alertas automáticas: caída de conversión, spike de cancelaciones)
│
├── 📱 M13 — Apps Móviles
│   ├── M13.1 App Vendedor iOS+Android (React Native + Expo)
│   │   ├── Cotización rápida
│   │   ├── Compartir por WhatsApp
│   │   ├── Cierre con link de pago
│   │   ├── Comisiones y metas
│   │   └── Modo offline
│   ├── M13.2 App Cliente Final iOS+Android (marca única)
│   │   ├── Mi viaje (itinerario, vouchers, check-in)
│   │   ├── Asistencia 24/7
│   │   ├── Reembolsos
│   │   └── Loyalty (Ola 4+)
│   └── M13.3 PWA white-label por tenant (cliente final)
│
├── 🛟 M14 — Soporte 24/7
│   ├── M14.1 Sistema de tickets integrado
│   ├── M14.2 Niveles N1 (BPO) / N2 (interno) / N3 (ingeniería on-call)
│   ├── M14.3 Runbooks por tipo de incidente
│   ├── M14.4 Escalamiento automático
│   ├── M14.5 SLA tracking + alertas
│   └── M14.6 Base de conocimiento (interna + clientes)
│
├── 🔌 M15 — Plataforma de Integraciones (transversal)
│   ├── M15.1 Provider Registry (catálogo de adapters)
│   ├── M15.2 Health checks por proveedor
│   ├── M15.3 Circuit breakers + kill switches (feature flags)
│   ├── M15.4 Retry policies + DLQ
│   ├── M15.5 Latency budget enforcement
│   ├── M15.6 Sandbox/prod toggle por tenant
│   └── M15.7 Gobierno de proveedores y formas de pago (perfiles; sólo superadmin, doc 17)
│
└── 🔧 M16 — Plataforma Operacional (DevEx + Ops)
    ├── M16.1 CI/CD (GitHub Actions, dev/staging/prod)
    ├── M16.2 Feature flags (Unleash → LaunchDarkly)
    ├── M16.3 Observabilidad (OTel + Grafana stack → Datadog)
    ├── M16.4 Error tracking (Sentry)
    ├── M16.5 Backups + DR drills
    ├── M16.6 Performance budgets (Core Web Vitals, p95 API)
    └── M16.7 Cost observability (infra + LLM por tenant)
```

---

## 3. Módulo de Identidad y Seguridad (DETALLE)

Sub-módulo crítico que el usuario destacó. Por eso lo expando aquí.

### 3.1 M0.1 — Auth

**Métodos de autenticación soportados:**

- Email + password (con políticas de seguridad: 12+ chars, sin dictionary words)
- **Magic link** (default para B2C: sin contraseña, link al email)
- **Passkeys/WebAuthn** (Ola 2+, biométrico nativo)
- **OAuth/SSO** (Google, Microsoft, Apple — para B2C)
- **SAML 2.0** (Ola 3+, para tenants enterprise)
- **MFA obligatorio** para todo rol que administra: `admin` y superiores (TOTP via apps tipo Authy / Google Authenticator)
- **Session management** con refresh tokens rotatorios (15min access / 30d refresh)
- Detección de **anomalías** (login desde nueva geo/dispositivo → email + reto MFA)

**Implementado (2026-09-29, migración `0055_auth_premium.sql`):**

- **2FA TOTP** con QR escaneable (`uqr`, sin servicios externos), auto-envío al 6º dígito,
  códigos de recuperación `XXXXX-XXXXX` (copiar/descargar/imprimir/regenerar) y "Cambiar de
  teléfono" sin apagar el factor activo (`users.mfa_pending_secret`).
- **2FA obligatorio exigido por la API** (`MfaEnforcementGuard`) para `MFA_REQUIRED_ROLES`
  (`superadmin`, `consolidator_admin`, `tenant_admin`, `agency_admin`, `admin`; los dos últimos desde
  el 2026-11-05, doc 16 H6): `403 MFA_ENROLLMENT_REQUIRED` hasta enrolar; la web muestra el
  enrolamiento a pantalla completa.
- **Desafío MFA con estado** (`mfa_challenges`): 5 intentos por desafío y por cuenta (mismo bloqueo
  de 15 min que la contraseña); tokens de un solo uso en `consumed_tokens`.
- **Recordar este equipo** 30 días (`trusted_devices`, cookie `st_trusted`): se invalida al cambiar
  la contraseña, re-enrolar o restablecer el 2FA; se revoca desde Seguridad.
- **Puestos simultáneos por nodo** (`tenants.concurrent_seats`, lo fija sólo el superadmin; un nodo
  sin valor consume del ancestro más cercano que lo tenga). Cupo lleno → `409 SEATS_FULL`; si quien
  queda afuera administra el nodo del cupo, puede liberar un puesto al entrar. **Una sesión por
  usuario** (`replaced`). Los usuarios de plataforma no consumen puestos ni tienen el tope de sesión.
- **Cierre por inactividad** (`tenants.idle_timeout_minutes`, 30 min por defecto, 5–480, heredable):
  el API revoca la sesión (`SESSION_IDLE`) y la web avisa 2 min antes, sincronizada entre pestañas.
- **Motivos de cierre** en el login (`SESSION_IDLE|REPLACED|RELEASED|EXPIRED|REVOKED`) y regreso a la
  pantalla pedida (`?next=`, validado contra open redirect).
- **IP y navegador reales** del usuario detrás del panel (`INTERNAL_PROXY_SECRET`, derivado del
  `JWT_SECRET` en el deploy). La IP la resuelve Caddy una vez (`trusted_proxies` con los rangos de
  Cloudflare, `client_ip_headers CF-Connecting-IP`) y viaja en `X-Edge-Peer-IP`; el panel la
  reenvía en `x-client-ip` y el api no vuelve a leer `CF-Connecting-IP`. Sesiones, auditoría y
  rate limiting usan la misma IP; el throttler agrupa una IPv6 por su /64
  (`infrastructure/hostinger/README.md` §10).

**Stack técnico:**

- Fase 1: **BetterAuth** o **Lucia** (PG-backed, code-owned, sin lock-in).
- Fase 2 opción: migrar a **Clerk** (mejor DX, MFA, organizations) o **Cognito** (más barato a escala, peor DX).
- JWT firmado con **EdDSA** (Ed25519), rotación de claves trimestral con KID en header.

### 3.2 M0.2 — Roles y Permisos

**Modelo:** RBAC + ABAC. Los roles reales, sus rangos y quién administra qué están en
[16 §1](./16-roles-y-superadmins.md#1-inventario-de-roles-cómo-está-hoy); la fuente única en código es
`apps/api/src/auth/roles.ts`.

```
RBAC real (memberships.role, una por usuario y nodo; rango entre paréntesis):
  - superadmin (100)          → sólo en el nodo platform; toda la red, salvo vender. Pleno o
                                supervisado (0092): el supervisado deja lo sensible como solicitud
  - platform_admin (90)       → retirado: nadie lo asigna y desde 0093 no da acceso
  - consolidator_admin (70)   → su subárbol (usuarios por debajo de 70, BYOC, markup, carteras)
  - tenant_admin (60)         → su subárbol, por debajo de 60
  - agency_admin (50)         → su subárbol, por debajo de 50
  - admin / "Manager" (40)    → su subárbol, por debajo de 40
  - vendedor (20)             → vende en su nodo
  - cliente_final (10)        → sin panel de administración

Diseño de abril que NO se construyó así: tenant_supervisor, tenant_seller, tenant_accountant,
end_customer.

ABAC (políticas dinámicas evaluadas en runtime):
  - "tenant_seller puede ver cotización X solo si X.assigned_seller_id = current_user.id"
  - "tenant_admin puede emitir refund solo si refund.amount < tenant.refund_limit"
  - "todo usuario solo puede acceder a recursos de su tenant_id"
```

**Implementación:** (ABAC configurable por tenant: pendiente). Middleware de NestJS que carga `current_tenant + current_user + roles + policies` en cada request. Tests de aislamiento cross-tenant en CI.

### 3.3 Hardening de Seguridad

| Capa             | Medida                                                                                                                                                                                                                                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Red**          | Cloudflare (WAF + DDoS + Bot Fight Mode + Rate Limiting + Geo Block opcional). UFW en VPS solo 80/443/22, pero los puertos que publica Docker (80/443) se saltan UFW: el origen sigue abierto a quien conozca su IP (`infrastructure/hostinger/README.md` §10.5). SSH key-only (Ed25519), puerto custom, fail2ban. |
| **Aplicación**   | Helmet headers (CSP, HSTS, X-Frame-Options, Referrer-Policy). Input validation con Zod en cada endpoint. SQL injection: ORM (Prisma) + queries parametrizadas. XSS: React escape default + CSP estricto. CSRF: same-site cookies + token.                                                                          |
| **Datos**        | At-rest: pgcrypto para PII sensible (documentos, fechas nacimiento). Backups cifrados con GPG. In-transit: TLS 1.3, HSTS preload.                                                                                                                                                                                  |
| **Secretos**     | sops + age en repo (sin secretos planos). En AWS: Secrets Manager + KMS. Rotación trimestral mínima.                                                                                                                                                                                                               |
| **Auditoría**    | Event sourcing parcial: cada acción sensible (login, cambio permisos, refund, modificación reserva, edición pricing) genera `domain_event` append-only en TimescaleDB.                                                                                                                                             |
| **Pagos**        | Hosted Checkout únicamente (SAQ-A). Nunca PAN/CVV en servidor. Webhooks con signature verification + idempotency keys.                                                                                                                                                                                             |
| **Dependencias** | Dependabot/Renovate semanal. Snyk o GitHub Advanced Security. Lockfile inmutable.                                                                                                                                                                                                                                  |
| **Pentesting**   | Pentest interno antes de Ola 1 launch. Pentest externo anual desde Ola 2. Bug bounty privado en Ola 3.                                                                                                                                                                                                             |
| **Compliance**   | LGPD/Ley 1581/Ley 29733: endpoints de export y delete de datos personales. Cookie consent. Retención configurable por tipo de dato. DPO designado (puede ser tercerizado).                                                                                                                                         |

### 3.4 Threat Model resumido

| Amenaza                                 | Vector                             | Mitigación                                                                    |
| --------------------------------------- | ---------------------------------- | ----------------------------------------------------------------------------- |
| Robo de cuenta                          | Phishing, credential stuffing      | MFA obligatorio admins, magic link B2C, detección anomalías                   |
| Filtración cross-tenant                 | Bug en query                       | RLS forzada, tests CI con doble tenant, fuzz testing                          |
| Fraude de pago                          | Card testing, BIN attack           | 3DS challenge, score Stripe Radar / MP, rate limiting checkout                |
| Compromiso credenciales proveedor (GDS) | Leak en logs/git                   | Vault sops, NEVER log secrets, scanner pre-commit                             |
| Webhook spoofing                        | Endpoint público sin verificación  | Signature verification (Stripe/MP firma HMAC), IP whitelist                   |
| Inyección en search                     | Input malicioso pasado a proveedor | Sanitizer + Zod schema en cada endpoint                                       |
| Insider threat                          | Empleado malintencionado           | Audit log inmutable, principio mínimo privilegio, revisión accesos trimestral |
| Ransomware                              | Compromiso VPS                     | Backups inmutables Backblaze B2, restore drills mensuales, DR plan            |

---

## 4. Modelo de Datos Completo

> Diagrama lógico de abril. Las entidades de §4.1–§4.4 sin migración siguen siendo diseño; las tablas que existen de verdad están en [§4.5](#45-tablas-reales-migraciones-00010093).

### 4.1 Core entities

```
TENANT
  id (uuid, pk)
  slug (unique)                    -- "agencia-acme"
  parent_tenant_id (fk, nullable)  -- null sólo para la raíz platform (Planetour, D4 A); jerarquía B2B2B
  tenant_type (platform|consolidator|agency|subagency)  -- qué cuelga de qué: D4 A (doc 12 §3.0, migración 0050)
  is_branch (bool)                 -- sucursal de Planetour: agency hija directa de platform
  path (ltree)                     -- materialized path para queries jerárquicas
  legal_name
  display_name
  country (CO|BR|PE|...)
  currency_default (COP|BRL|PEN|USD)
  language_default (es|pt|en)
  status (active|suspended|trial)
  created_at
  └── self 1:N TENANT (sub-agencias/agencias hijas)
  └── 1:1 BRANDING_CONFIG
  └── 1:N PRICING_RULE              -- aplican en cascada por el path (waterfall)
  └── 1:N PROVIDER_ACCOUNT          -- BYOC: credenciales propias por nodo (heredables)
  └── 1:N PAYMENT_ACCOUNT
  └── 1:N FISCAL_CONFIG
  └── 1:N USER (vía MEMBERSHIP)
  └── 1:N CUSTOMER

PROVIDER_ACCOUNT (BYOC — credenciales de proveedor por tenant)
  id (pk)
  tenant_id (fk)                   -- nodo dueño de las credenciales
  provider_code (latam-ndc|amadeus|hotelbeds|stripe|...)
  label
  credentials_encrypted            -- pgcrypto / ref a vault; NUNCA en logs
  is_inheritable (bool)            -- si los tenants hijos pueden usarlas
  status (active|sandbox|disabled)
  -- Resolución: al buscar/reservar, el ProviderResolver sube por `path`:
  -- usa la cuenta del nodo si existe; si no, hereda la del ancestro más cercano.

BRANDING_CONFIG
  tenant_id (fk, pk)
  logo_url, favicon_url
  primary_color, secondary_color, accent_color
  font_family
  custom_domain (nullable)
  email_from_domain
  pwa_manifest (jsonb)

USER
  id (uuid, pk)
  email (unique)
  password_hash (nullable, magic-link users no tienen)
  mfa_secret (nullable)
  mfa_enabled (bool)
  preferred_language
  status (active|locked|deleted)
  last_login_at, last_login_ip, last_login_user_agent
  created_at

MEMBERSHIP
  id (pk)
  user_id (fk)
  tenant_id (fk)
  role (superadmin|consolidator_admin|tenant_admin|agency_admin|admin|vendedor|cliente_final; platform_admin sin acceso desde 0093)
  status (active|invited|suspended|removed)   -- removed = baja blanda (0067)
  platform_supervised (bool)          -- superadmin supervisado (0092)
  unique(user_id, tenant_id)

ROLE_POLICY (ABAC overrides)
  tenant_id (fk)
  role (string)
  resource_type (quote|booking|customer|...)
  rule_expression (jsonb)         -- p. ej. {"field": "assigned_seller_id", "op": "eq", "value": "$user.id"}
```

### 4.2 Customer & Quote/Booking

```
CUSTOMER
  id (uuid, pk)
  tenant_id (fk)
  type (person|company)
  document_type, document_number (cifrados)
  full_name / company_name
  email, phone, whatsapp_id
  preferences (jsonb: airline, seat, meal, …)
  loyalty_tier
  created_at, last_activity_at

QUOTE
  id (uuid, pk)
  tenant_id (fk)
  customer_id (fk)
  assigned_seller_id (fk user)
  status (draft|sent|viewed|accepted|expired|converted)
  expires_at
  shareable_token (para link público)
  total_breakdown (jsonb: net, markup, taxes, fx, fees, total)
  currency
  created_at
  └── 1:N QUOTE_ITEM

QUOTE_ITEM
  id (pk)
  quote_id (fk)
  type (flight|hotel|activity|insurance|car|transfer|package)
  provider_code (amadeus|hoteldo|...)
  provider_offer_id
  canonical_payload (jsonb)        -- snapshot de la oferta canónica
  pricing (jsonb)                  -- net, markup_applied, fees, total
  position (int)                   -- orden en el itinerario

BOOKING
  id (uuid, pk)
  tenant_id (fk)
  quote_id (fk, nullable: puede haber bookings sin quote)
  customer_id (fk)
  assigned_seller_id (fk)
  status (pending|confirmed|partial|cancelled|refunded)
  total_amount, currency
  emission_status (pending|emitted|failed)
  saga_id (Temporal workflow id)
  created_at, confirmed_at
  └── 1:N BOOKING_ITEM
  └── 1:N PAYMENT_INTENT
  └── 1:N INVOICE
  └── 1:N COMMISSION
  └── 1:N AUDIT_EVENT (vía DOMAIN_EVENT)

BOOKING_ITEM
  id (pk)
  booking_id (fk)
  type (flight|hotel|...)
  provider_code
  provider_booking_ref          -- PNR, voucher number, policy id
  status (held|confirmed|emitted|cancelled|refunded)
  voucher_url
  cancellation_policy (jsonb)
  pricing_snapshot (jsonb)
```

### 4.3 Pricing, Pagos, Contabilidad

```
PRICING_RULE
  id (pk)
  tenant_id (fk)
  scope (jsonb: {"category": "hotel", "destination": "CTG", "season": "high", "provider": null})
  type (markup_pct|markup_fixed|commission|fee)
  value (decimal)
  priority (int)
  active (bool)
  valid_from, valid_to
  created_by_user_id

PAYMENT_INTENT
  id (uuid, pk)
  tenant_id (fk)
  booking_id (fk)
  psp (stripe|mercadopago|wallet|cash)
  psp_intent_id
  amount, currency
  fees_breakdown (jsonb)
  status (requires_action|processing|succeeded|failed|refunded)
  payment_method_type (card|pix|pse|boleto|yape|...)
  customer_country
  created_at, succeeded_at

AGENCY_PORTFOLIO (Wallet B2B: una cartera por nodo y moneda; implementado, 0052)
  id (uuid, pk)
  tenant_id (fk)                   -- el nodo dueño; unique(tenant_id, currency)
  currency (ISO 4217)              -- no cambia
  credit_limit_minor               -- cupo, en unidades menores
  balance_minor                    -- saldo; saldo + cupo es lo que el nodo puede retener
  status (active|suspended|overlimit)
  -- cupo, estado, depósitos y ajustes: sólo quien financia al nodo (can_finance_tenant)
  -- balance_minor: sólo las funciones wallet_hold_* o quien financia (desde 0060)
  └── 1:N PORTFOLIO_TRANSACTION
  └── 1:N PORTFOLIO_DEPOSIT_REPORT (depósito que informa la agencia: pending → approved|rejected)

PORTFOLIO_TRANSACTION (libro de la cartera, sólo agregar)
  id (uuid, pk)
  portfolio_id (fk)
  amount_minor                     -- con signo: *_HOLD < 0, *_RELEASED > 0
  transaction_type (DEPOSIT_PAYMENT|MANUAL_ADJUSTMENT|BOOKING_HOLD|BOOKING_RELEASED|BOOKING_CHARGE|NETWORK_HOLD|NETWORK_RELEASED)
  reference_id                     -- la orden, en los asientos de retención
  idempotency_key, notes, created_by, created_at
  -- BOOKING_* (el nodo que vende) y NETWORK_* (cada nivel de su red) sólo los escriben las funciones de retención

WALLET_HOLD_POLICY (modo de la retención en cascada por red, 0060)
  tenant_id (fk, pk)
  mode (off|observe|enforce)       -- un off en un ancestro gana; si no, la fila más cercana; sin fila, enforce
  reason, updated_by, updated_at
  -- la escribe el operador por psql; app_user no la lee ni la escribe; cada cambio: wallet_hold.policy_changed

WALLET_HOLD_GROUP (una retención por orden, 0060)
  id (uuid, pk)
  order_id (fk, unique)            -- ON DELETE RESTRICT
  origin_tenant_id                 -- el nodo que vende; sólo él la ve (RLS)
  order_number, currency, sale_amount_minor
  provider_code, provider_account_id
  credential_owner_tenant_id       -- dueño de la credencial (O): los niveles por debajo de O retienen
  credential_source (account|resolved|root|legacy|unresolved)
  mode (off|observe|enforce|legacy)
  status (held|captured|released|conflict|exempt)  -- exempt: la cuenta propia del que vende (O = T), grabada en la orden o de la plataforma, sin niveles
  created_by, created_at, captured_at, closed_at
  └── 1:N WALLET_HOLD_LEVEL

WALLET_HOLD_LEVEL (una cartera retenida, 0060)
  id (uuid, pk)
  group_id (fk), order_id
  depth (0..3)                     -- 0 = el que vende; 1, 2… = cada ancestro que lo financia, por debajo de O
  tenant_id                        -- dueño de la cartera; sólo él lo ve (RLS)
  portfolio_id (fk)                -- ON DELETE RESTRICT
  origin_tenant_id, order_number, currency
  amount_minor                     -- depth 0: precio de venta; depth ≥ 1: costo del nivel
  basis (sale|cost)
  hold_transaction_id (fk)         -- BOOKING_HOLD o NETWORK_HOLD
  release_transaction_id (fk, nullable)  -- BOOKING_RELEASED o NETWORK_RELEASED
  status (held|captured|released|conflict)
  created_at, updated_at

REFUND
  id (pk)
  payment_intent_id (fk)
  amount, currency
  reason
  status (pending|processed|failed)
  type (full|partial)
  receivable_from_provider (bool)   -- si hubo refund anticipado al cliente
  processed_at

CHART_OF_ACCOUNTS
  id (pk)
  tenant_id (fk)
  code, name, type (asset|liability|equity|income|expense)
  parent_id (self-fk)

JOURNAL_ENTRY
  id (pk)
  tenant_id (fk)
  date
  description
  source_event_id (fk domain_event)
  └── 1:N JOURNAL_LINE (debit/credit, account_id, amount)

INVOICE
  id (pk)
  tenant_id (fk)
  booking_id (fk)
  fiscal_country (CO|BR|PE)
  fiscal_provider (alegra|focus_nfe|nubefact|...)
  external_doc_id              -- CUFE en CO, NFS-e number en BR
  status (draft|emitted|cancelled)
  pdf_url, xml_url
  emitted_at
```

**Funciones de la retención en cascada** ([0060](../../db/migrations/0060_wallet_network_holds.sql); modelo en [12 §14](./12-modelo-consolidador-y-plan.md#14--retención-en-cascada-opción-1)). La base deriva desde la orden la cadena, el dueño de la credencial, los montos de cada nivel y el orden de los bloqueos. La API no pasa montos, sólo la orden y quien firma, con `app.current_tenant_id` del nodo que vende. Los montos salen de `orders.total_amount` y del neto de `selected_offer`, que escribe la API, así que la cascada confía en esos campos (12 §14.8).

| Función                                                                                                                                                               | Quién la usa                                                        | Qué hace                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `wallet_hold_retain(orden, actor)`                                                                                                                                    | API (`app_user`)                                                    | Retiene todo o nada: el precio de venta en la cartera del que vende (`BOOKING_HOLD`) y, en `enforce`, el costo de cada nivel de su red (`NETWORK_HOLD`). Con la cuenta propia del que vende, grabada en la orden o de la plataforma, no retiene nada (grupo `exempt`). Devuelve sólo datos del que vende. |
| `wallet_hold_settle(orden, actor, estado esperado)`                                                                                                                   | API (`app_user`)                                                    | Según el estado de la orden captura, libera todos los niveles sobre lo registrado o marca `conflict`.                                                                                                                                                                                                     |
| `wallet_hold_preview(...)`                                                                                                                                            | API (`app_user`)                                                    | El aviso previo (PreBook, antes de C2): `ok`, `blocked` con la regla, `exempt` con la cuenta propia, o `unknown`. No bloquea, no escribe y no devuelve montos.                                                                                                                                            |
| `wallet_hold_report_block(orden)`, `wallet_hold_report_preview_block(...)`                                                                                            | API (`app_user`)                                                    | Dejan `portfolio.network_hold.blocked` en el primer nivel que bloquea, deduplicado.                                                                                                                                                                                                                       |
| `wallet_hold_capture_on_confirm`, `wallet_hold_uncapture_on_retract`                                                                                                  | Triggers de `orders`                                                | `held` → `captured` al confirmarse la orden, y de vuelta a `held` cada vez que pasa de `confirmed` o `ticketed` a `pending`: una confirmación retractada o el claim de una cancelación. No mueven saldo.                                                                                                  |
| `portfolio_transactions_hold_entries_gate`, `agency_portfolios_balance_guard`                                                                                         | Triggers                                                            | Los asientos `BOOKING_*` y `NETWORK_*` y el saldo, sólo desde las funciones de retención o quien financia (42501).                                                                                                                                                                                        |
| `wallet_hold_policy_audit`, `wallet_hold_policy_stamp`                                                                                                                | Triggers de `wallet_hold_policy`                                    | Cada cambio de modo deja `wallet_hold.policy_changed` como evento de plataforma, con el autor de ese cambio.                                                                                                                                                                                              |
| `wallet_hold_mode`, `wallet_hold_owner`, `wallet_hold_is_own_account`, `wallet_hold_chain`, `wallet_hold_net`, `wallet_hold_level_cost`, `wallet_hold_decide` y otros | Helpers, sin `GRANT`                                                | Modo que rige, dueño de la credencial, si es la cuenta propia del que vende, cadena de la red, neto de la orden, costo de un nivel y decisión de una cartera.                                                                                                                                             |
| `raise_wallet_hold_violation(regla, detalle)`                                                                                                                         | Las funciones de retención y las guardas; `EXECUTE` para `app_user` | Lanza el error de una regla (42501, STW01 o STW02). Es INVOKER, no lee ni escribe; tiene `GRANT` porque las guardas INVOKER corren con el rol de quien escribe.                                                                                                                                           |
| `wallet_hold_backfill_legacy()`                                                                                                                                       | La migración                                                        | Pasa las retenciones anteriores a 0060 a grupos `legacy` de un nivel.                                                                                                                                                                                                                                     |

### 4.4 Providers, IA, Auditoría

```
PROVIDER
  id (pk)
  code (amadeus|hoteldo|stripe|...)
  type (gds|ndc|hotel|activity|insurance|car|payment|fiscal|messaging|llm)
  status (active|sandbox|disabled)
  credentials_vault_id           -- referencia al secret en sops/Secrets Manager
  config (jsonb)

PROVIDER_HEALTH
  provider_id (fk)
  timestamp
  latency_p50, latency_p95
  error_rate
  status (up|degraded|down)

CONVERSATION (IA)
  id (pk)
  tenant_id (fk)
  customer_id (fk, nullable)
  channel (whatsapp|instagram|telegram|webchat|voice)
  external_thread_id            -- WhatsApp wa_id, IG conversation, etc.
  state (jsonb: short-term)
  language
  status (open|escalated|closed)
  created_at, last_message_at
  └── 1:N MESSAGE
  └── 1:N TOOL_CALL              -- log de tool-calling de la IA

DOMAIN_EVENT (append-only; hoy tabla plana `domain_events`, 0015 — hypertable cuando haga falta)
  id (uuid, pk)
  timestamp (time, partition key, mes)
  tenant_id (fk)
  actor_user_id (fk, nullable)
  aggregate_type (booking|payment|user|...)
  aggregate_id
  event_type (BookingConfirmed|PaymentSucceeded|UserLoggedIn|...)
  payload (jsonb)
  meta (jsonb: ip, user_agent, …)
  -- nunca update/delete: audit inmutable
```

### 4.5 Tablas reales (migraciones 0001–0093)

Lo que existe en la base hoy, agrupado. Entre paréntesis, la migración que crea la tabla o le da su
forma actual. Todas las tablas con datos de un nodo tienen RLS forzada.

| Dominio               | Tablas                                                                                                                                                                                                                                                                                                                                                   |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Red e identidad       | `tenants` (0001; jerarquía 0011, 0049–0051; marca 0006, 0030; dominio 0033; `foreign_currency_fares` 0087) · `users` · `memberships` (`removed` 0067, `platform_supervised` 0092) · `sessions` (0026) · `mfa_recovery_codes` (0027) · `mfa_challenges`, `trusted_devices`, `consumed_tokens` (0055) · `password_reset_tokens`, `user_invitations` (0028) |
| Gobierno y plataforma | `provider_catalog` (0035) · `provider_enablement` (0048) · `provider_kill_switches` (0077) · `governance_profiles`, `governance_profile_items`, `tenant_governance_profiles`, `payment_method_rules`, `governance_state` (0089) · `platform_change_requests` (0092) · `system_announcements` (0079)                                                      |
| Proveedores           | `provider_accounts` (0012, BYOC) · `provider_payloads` (0043) · `provider_reconciliation_runs`, `provider_reconciliation_items` (0047) · `search_logs` (0032)                                                                                                                                                                                            |
| Venta                 | `quotations` (0004; facturador 0091) · `orders` (0005; reemplaza a `BOOKING`/`BOOKING_ITEM`) · `order_operations` (0021) · `hotel_order_tracking` (0042) · `flight_order_tracking`, `order_flight_documents` (0082) · `order_ancillary_lines` (0086) · `package_quotations`, `package_items` (0010) · `tenant_booking_permissions` (0055)                |
| Clientes y CRM        | `customers` (0010; PII cifrada 0018; empresas 0091) · `customer_passengers`, `customer_documents_vault`, `crm_opportunities`, `crm_interactions` (0024) · `crm_tasks` (0034)                                                                                                                                                                             |
| Dinero                | `agency_portfolios`, `portfolio_transactions` (0010, 0052) · `portfolio_deposit_reports` (0052) · `wallet_hold_policy`, `wallet_hold_groups`, `wallet_hold_levels` (0060) · `wallet_hold_adjustments` (0086) · `markup_rules` (0010, 0016)                                                                                                               |
| Catálogo              | `airports` (0003) · `hotel_inventory` (0022) · `hotel_provider_city`, `hotel_destination_map`, `hotel_match`, `hotel_content`, `hotel_room_content` (0041) · `hotel_room_content_fetch` (0070)                                                                                                                                                           |
| Auditoría             | `domain_events` (0015; lecturas de la consola 0075–0078; cambios directos en la base 0092)                                                                                                                                                                                                                                                               |

**Del diagrama de §4.1–§4.4 sin tabla:** `BRANDING_CONFIG` (son columnas de `tenants`),
`ROLE_POLICY`, `PROVIDER` y `PROVIDER_HEALTH` (el catálogo vive en código y la salud se lee en vivo:
`GET /admin/providers/health`), `PAYMENT_INTENT`, `REFUND`, `CHART_OF_ACCOUNTS`, `JOURNAL_ENTRY`,
`INVOICE`, `CONVERSATION`.

---

## 5. Mapa de Pantallas (Sitemap UI)

### 5.1 Web B2B (panel agencia)

**Rutas reales hoy** (`apps/web-b2b/src/app`; menú en `lib/nav.ts`):

```
/login · /olvide-password · /restablecer · /verificar · /invitacion   -- públicas
/                                -- Inicio
/cotizaciones                    -- «Vuelos»: buscar, elegir ida y vuelta, cotizar y reservar
/cotizaciones/:id · /cotizaciones/guardadas
/hoteles · /hoteles/:hotelKey · /hoteles/checkout
/autos · /autos/oficinas · /autos/reporte
/reservas · /reservas/:id        -- Mis Reservas: detalle, post-venta, pago, emisión, servicios
/clientes                        -- clientes y CRM
/carteras                        -- Cartera B2B
/reportes
/red · /red/:tenantId/carteras   -- Mi Red (admins)
/admin/proveedores               -- Proveedores (GDS): cuentas BYOC del nodo
/admin/usuarios                  -- Equipo
/configuracion · /configuracion/perfil · /configuracion/seguridad
```

**Diseño original** (lo que no está arriba sigue pendiente):

```
/login
/signup (invitación)
/forgot-password
/mfa-challenge

/dashboard                       -- KPIs del rol
/search                          -- buscador unificado
/search/results                  -- lista ofertas con filtros
/quotes                          -- mis cotizaciones (vendedor) / todas (admin)
/quotes/new                      -- Package Studio (M2) ⭐
/quotes/:id                      -- detalle + edición + share
/quotes/:id/share/:token         -- vista pública para cliente final

/bookings                        -- lista
/bookings/:id                    -- detalle (ítems, pagos, vouchers, audit log)
/bookings/:id/modify
/bookings/:id/cancel
/bookings/:id/refund

/customers                       -- CRM básico
/customers/:id                   -- perfil, historial, preferencias

/conversations                   -- bandeja IA omnicanal (WA, IG, …)
/conversations/:id               -- chat con cliente + acciones agente

/team
/team/users
/team/roles
/team/commissions

/finance/wallet                  -- saldo B2B y movimientos
/finance/payouts                 -- liquidaciones recibidas
/finance/invoices                -- facturas emitidas
/finance/reports                 -- P&L, flujo, balance (M10)

/reports                         -- dashboards M12 (drill-down)
/reports/sales
/reports/conversion
/reports/providers

/settings/branding               -- logo, colores, dominio (M7)
/settings/pricing                -- reglas markup (M6)
/settings/payment-accounts       -- Stripe Connect / MP setup
/settings/fiscal                 -- DIAN/NF-e/SUNAT config
/settings/integrations           -- providers activos
/settings/security               -- MFA, sessions, audit log
/settings/notifications

/help                            -- KB + tickets
/help/new-ticket
/help/tickets/:id
```

### 5.2 Web B2C (cliente final, marca única) — ❌ pendiente

```
/                                -- landing pública
/search                          -- buscador
/results                         -- ofertas
/package/:id                     -- vista paquete armado
/checkout
/login | /signup | /magic-link

/account
/account/trips                   -- mis viajes
/account/trips/:id               -- itinerario, vouchers, check-in
/account/profile
/account/payments
/account/preferences
/account/loyalty (Ola 4+)

/help (24/7 chat + KB)
```

### 5.3 Web superadmin (consola de la plataforma)

Vive dentro de `web-b2b` (no hay `web-admin`), en la sección «Plataforma» del menú, que ve la persona
superadmin esté en el nodo que esté. Marcadas con ❌, las que siguen siendo diseño.

```
/admin/plataforma/resumen        -- Resumen de la plataforma (0075)
/admin/plataforma/reservas       -- Reservas de la red: búsqueda, ficha y post-venta del superadmin (0076)
/admin/plataforma/carteras       -- cola de depósitos informados de toda la red
/admin/plataforma/proveedores    -- habilitación, apagado de emergencia y circuito por proveedor (0048, 0077)
/admin/plataforma/formas-de-pago -- tablero: lo que ofrece cada API y su interruptor global (doc 23)
/admin/plataforma/gobierno       -- perfiles de gobierno y reglas globales (0089, doc 17)
/admin/plataforma/superadmins    -- dar y quitar superadmins, pleno o supervisado; solicitudes (0092, doc 16)
/admin/plataforma/sistema        -- procesos que corren solos
/admin/plataforma/sistema/anuncios -- anuncios a la red (0079)
/admin/tenants                   -- Agencias: árbol de la red
/admin/tenants/:id/resumen       -- la ficha de cada nodo, primera pestaña (ventas 30 d por moneda, atención,
                                 -- puestos, personas, carteras, proveedores y actividad reciente; ADM-13)
/admin/tenants/:id               -- Proveedores del nodo (se queda en la raíz para no romper enlaces);
                                 -- /carteras y /puestos son las otras pestañas; Usuarios abre Equipo
/admin/tenants/:id/puestos       -- puestos e inactividad del nodo
                                 -- el alta de un nodo es un diálogo en /admin/tenants, con su perfil de gobierno
/admin/billing                   -- ❌ facturación a tenants
/admin/incidents                 -- ❌ monitoreo + status page
/admin/plataforma/usuarios       -- directorio de personas de toda la red, filtros y suspensión global (doc 15; el alta es por invitación, ver 14)
/admin/feature-flags             -- ❌ Unleash UI embed
/admin/plataforma/actividad      -- quién hizo qué, dónde y cuándo en toda la plataforma: filtros, detalle y CSV auditado (0078)
/admin/reports                   -- ❌ (las métricas de plataforma están en el Resumen)
```

### 5.4 App Vendedor (móvil) — ❌ pendiente

```
[Splash] → [Login + biometric]
[Home: cotizaciones recientes + buscador rápido]
[Buscar: form simplificado]
[Resultados: cards swipeable]
[Package Studio móvil: stack vertical de items]
[Cotización: vista + acciones]
  → Compartir WhatsApp
  → Generar link de pago
  → Convertir en reserva
[Mis clientes]
[Comisiones y metas]
[Notificaciones]
[Modo offline: borradores]
[Perfil + ajustes]
```

### 5.5 App Cliente Final (móvil) — ❌ pendiente

```
[Splash] → [Login con magic link / biometric]
[Home: mi próximo viaje + ofertas sugeridas]
[Buscar]
[Resultados]
[Reservar]
[Mis viajes: timeline]
[Detalle viaje: itinerario, mapa, vouchers, check-in, contacto SOS]
[Asistencia 24/7 chat]
[Perfil + pasajeros frecuentes + métodos de pago]
```

---

## 6. Endpoints API por Dominio

> REST principal + WebSocket para search/cotización en vivo. GraphQL gateway opcional Ola 2 para B2C.
>
> Al 2026-11-05 no hay WebSocket ni GraphQL: todo es REST. En cada dominio, los bloques marcados
> **Diseño original** son el plan de abril y **no existen con esas rutas**; los marcados
> **Implementado** salen de los controladores de `apps/api/src` (`*.controller.ts`).

### Auth & Identity

Diseño original:

```
POST   /auth/signup
POST   /auth/login
POST   /auth/magic-link
POST   /auth/mfa/setup
POST   /auth/mfa/verify
POST   /auth/refresh
POST   /auth/logout
GET    /auth/me
```

Implementados en la Ola 1 (auth premium, 2026-09-29):

```
POST   /auth/login                       -- { email, password, trustedDeviceToken? } → sesión | desafío MFA | 409 SEATS_FULL
POST   /auth/mfa/verify                  -- { mfaToken, code, rememberDevice? }
POST   /auth/seats/release               -- { releaseToken, sessionId } libera un puesto y completa el login
POST   /auth/switch-tenant               -- { tenantId } reemplaza la sesión · 409 SEATS_FULL · 403 TENANT_SUSPENDED
GET    /me/memberships                   -- agencias del usuario: logo, operable y motivo, isDefault (la del próximo login)
PATCH  /me                              -- { name } tu nombre visible (USR-18): la cuenta de la sesión, nada más; 400 si trae otra clave
GET    /auth/session                     -- inactividad, vencimiento y estado 2FA de la sesión (ping pasivo: x-session-ping)
POST   /auth/logout                      -- { reason?: 'idle' }
GET    /auth/sessions · POST /auth/sessions/:id/revoke · POST /auth/logout-all
GET    /auth/trusted-devices · POST /auth/trusted-devices/:id/revoke · POST /auth/trusted-devices/revoke-all
GET    /auth/mfa · POST /auth/mfa/enroll · POST /auth/mfa/confirm · POST /auth/mfa/recovery-codes · POST /auth/mfa/disable
POST   /auth/change-password             -- devuelve token nuevo: la sesión actual sigue
GET    /tenants/:id/seats                -- uso del cupo y conectados del subárbol (admin del nodo)
POST   /tenants/:id/seats/sessions/:sessionId/release
POST   /tenants/:id/members/:userId/reset-mfa · POST /tenants/:id/members/:userId/revoke-sessions
POST   /tenants/:id/members/:userId/send-password-reset -- { sent, expiresAt }; nunca el enlace · 409 · 429 (doc 15)
POST   /tenants/:id/members/:userId/unlock  -- { unlocked }: levanta el bloqueo por intentos fallidos (doc 15)
GET    /tenants/:id/members/:userId      -- ficha: perfil, seguridad, nodos, sesiones e invitaciones del subárbol · 403 · 404 (0064, doc 15)
POST   /tenants/:id/members/:userId/sessions/:sessionId/revoke -- { ok }: cierra UNA sesión; hay que superarlo en rango en su nodo (doc 15)
PATCH  /admin/tenants/:id/seats          -- { concurrentSeats, idleTimeoutMinutes } sólo superadmin
```

Suspensión por nodo e invitaciones con respaldo (2026-09-29, `0056_membership_scoped_revocation.sql`, detalle en [12 §12](./12-modelo-consolidador-y-plan.md)):

```
PATCH  /admin/memberships/status         -- suspender cierra sólo las sesiones de ese subárbol; devuelve revokedSessions y revokedInvitations
PATCH  /admin/memberships/role           -- degradar revoca las invitaciones que ya no podría emitir; devuelve revokedInvitations
PATCH  /admin/users/status               -- suspender cierra todas sus sesiones y revoca todas sus invitaciones pendientes · 404 USER_NOT_FOUND · 409 LAST_SUPERADMIN (último superadmin pleno) · 409 CHANGE_REQUEST_PENDING si lo pide un supervisado (doc 15, 16)
GET    /admin/users                      -- directorio (sólo superadmin): ?q&status&role&tenantId&mfa&locked&neverLoggedIn&cursor&limit → { users, nextCursor } (0063, doc 15)
GET    /admin/users/:userId              -- la ficha de cualquier cuenta, sin acotar a un subárbol (sólo superadmin) · 404 USER_NOT_FOUND (0064, doc 15)
GET    /admin/users/:userId/impact       -- { activeMemberships, liveSessions, invitationsToRevoke } de suspender la cuenta (se simula y se deshace)
GET    /admin/exports/users              -- el directorio en CSV con sus mismos filtros (sin cursor ni limit), hasta 10.000 personas · 2FA de 10 min · 5/min · users.exported (doc 15, USR-16)
GET    /tenants/:id/members-export       -- el equipo del nodo en CSV (canManageTenant) · 2FA de 10 min · 5/min · users.exported (doc 15, USR-16)
GET    /admin/memberships/impact         -- ?userId&tenantId&(status|role): invitaciones que revocaría el cambio (se simula y se deshace)
POST   /invitations/accept               -- sólo cuenta nueva · 400 INVITATION_NO_LONGER_VALID si quien invitó ya no podría invitar o el nodo no opera · 409 INVITATION_SIGN_IN_REQUIRED si el correo ya tiene cuenta (0068, doc 15)
POST   /invitations/preview              -- público: { token } → { valid: true, tenantName, role, inviterName, expiresAt, existingAccount, viewer } o { valid: false } (0068, doc 15)
POST   /invitations/join                 -- con sesión: { token } → acepta con la cuenta de la sesión · 403 INVITATION_ACCOUNT_MISMATCH · 409 ALREADY_MEMBER (0068, doc 15)
POST   /invitations                      -- { id, expiresAt, emailSent } · 409 INVITATION_ALREADY_PENDING con details.invitationId (0066, doc 15)
POST   /invitations/:id/resend?tenantId= -- { id, expiresAt, emailSent }: enlace nuevo y 7 días más
POST   /invitations/:id/revoke?tenantId= -- 403 ROLE_NOT_GRANTABLE si el rol invitado no es menor al del actor · 404 INVITATION_NOT_PENDING
```

Implementado además:

```
POST   /auth/register                    -- alta pública, apagada por defecto (ALLOW_PUBLIC_SIGNUP)
POST   /auth/forgot-password · /auth/reset-password
POST   /auth/step-up                     -- reconfirmar el 2FA (acciones de alto impacto, USR-13)
POST   /auth/verify-email · /auth/resend-verification
GET    /me                               -- la cuenta de la sesión
GET    /invitations                      -- invitaciones del nodo
POST   /tenants/:id/members/:userId/require-password-reset   -- USR-3
GET    /tenants/:id/members/:userId/audit · GET /admin/users/:userId/audit   -- historial (USR-6)
GET    /admin/invitations                -- invitaciones de toda la red (USR-15)
GET    /admin/legacy-passwords · POST /admin/legacy-passwords/require-reset   -- USR-14
POST   /admin/users                      -- 410 USER_CREATION_RETIRED (alta sólo por invitación, doc 14)
POST   /admin/memberships/remove         -- baja blanda de una persona en un nodo (USR-11)
```

### Tenant

Implementado:

```
GET    /tenants/network · /tenants/network/sales · /tenants/network/audit · /tenants/network/users   -- Mi Red
GET    /tenants/:id/config · PATCH /tenants/:id/config
GET    /tenants/:id/branding · /tenants/:id/branding/own · PATCH /tenants/:id/branding
POST   /tenants/:id/brand-assets                     -- logo (disco local; MinIO no está aprovisionado)
GET    /tenants/:tenantId/booking-permissions · PUT  -- tarifas no reembolsables (0055)
GET    /provider-disclosure · PATCH                  -- si la red ve de qué proveedor viene cada oferta
POST   /admin/tenants · PATCH /admin/tenants/:id · POST /admin/tenants/:id/move   -- superadmin
GET    /admin/tenants/:id/foreign-currency-fares · PATCH   -- tarifas en otra moneda, por nodo (0087)
```

Diseño original:

```
GET    /tenants/me                       -- mi tenant info
PATCH  /tenants/me/branding
GET    /tenants/me/users
POST   /tenants/me/users/invite
DELETE /tenants/me/users/:id
PATCH  /tenants/me/users/:id/role
```

### Search

Implementado (sin sesiones de búsqueda ni stream; cada búsqueda responde entera):

```
POST   /search/flights                   -- vuelos de todos los proveedores habilitados (Sabre, LATAM NDC)
POST   /search/flights/returns           -- la vuelta, después de elegir la ida y su tarifa
POST   /search/flights/fares             -- las otras tarifas (marcas) de un vuelo, al abrirlo (docs/platform/18)
POST   /search/flights/price-calendar    -- precios ±3 días desde lo ya buscado por la agencia, sin proveedor (0094)
POST   /search/offer-price               -- revalidar una oferta
POST   /search/seat-map
GET    /airports                         -- origen y destino por ciudad (OurAirports)

GET    /hotels/suggestions · /hotels/currencies · /hotels/booking-permissions
POST   /hotels/availability · /hotels/availability/more · /hotels/detail
GET    /hotels/content/:providerCode/:hotelId · .../rooms · POST /hotels/content/batch
POST   /hotels/prebook · /hotels/book
GET    /hotels/payments · /hotels/reservations/:id
POST   /hotels/reservations/:id/cancel · /hotels/reservations/:id/recovery
GET    /admin/hotels/readiness           -- superadmin: catálogos listos por proveedor

GET    /cars/suggestions · /cars/offices · /cars/rates · /cars/rate-detail · /cars/daily-report
POST   /cars/search · /cars/selection · /cars/book · /cars/reservation
POST   /cars/reservations/cancel · /cars/reservations/release
```

Diseño original:

```
POST   /search/flights                   -- crea search session, devuelve session_id
POST   /search/hotels
POST   /search/activities
POST   /search/cars
POST   /search/insurance
GET    /search/sessions/:id              -- lee resultados (poll o WS)
WS     /search/sessions/:id/stream       -- stream de resultados llegando
```

### Quote (Package Studio)

Implementado:

```
POST   /quotations · GET /quotations · GET /quotations/:id   -- con pasajeros y facturador (0091)
PATCH  /quotations/:id/status · /quotations/:id/customer
POST   /quotations/:id/send-email
POST   /packages · GET /packages · GET /packages/:id         -- paquetes: API sin pantalla
POST   /packages/:id/items · DELETE /packages/:id/items/:itemId
```

Diseño original:

```
POST   /quotes                           -- crea draft
GET    /quotes/:id
PATCH  /quotes/:id
POST   /quotes/:id/items                 -- agregar item al paquete
DELETE /quotes/:id/items/:item_id
POST   /quotes/:id/share                 -- genera token público
GET    /public/quotes/:token             -- vista pública para cliente
POST   /quotes/:id/convert               -- convierte en booking
POST   /quotes/:id/ai/suggest            -- pide sugerencia IA
```

### Booking

Implementado (`/orders`, sin saga Temporal; la post-venta pasa por la cola BullMQ y el barrido):

```
POST   /orders · GET /orders · GET /orders/:id
POST   /orders/:id/retrieve · /orders/:id/cancel · GET /orders/:id/cancellation-estimate
GET    /orders/:id/operations · POST /orders/:id/operations/:opId/retry
POST   /orders/:id/issue · GET /orders/:id/ticket-check · POST /orders/:id/void
POST   /orders/:id/services · /orders/:id/services/add · /orders/:id/services/remove   -- EMD (0086)
GET    /orders/:id/travelers · PATCH /orders/:id/travelers
POST   /orders/:id/reshop
POST   /orders/:id/send-confirmation
GET    /provider-payloads/requests/:requestId · /provider-payloads/orders/:orderId   -- bóveda de payloads (0043)
```

Diseño original:

```
POST   /bookings                         -- crea booking (inicia saga)
GET    /bookings/:id
GET    /bookings/:id/status              -- estado de saga
POST   /bookings/:id/modify
POST   /bookings/:id/cancel
POST   /bookings/:id/refund
GET    /bookings/:id/audit               -- timeline de eventos
```

### Payment

Implementado (sin pasarela propia; las formas de pago las gobierna el superadmin, doc 17):

```
GET    /orders/:id/payment-options       -- lo que la orden admite y está encendido
POST   /orders/:id/pay                   -- con la forma de pago elegida (método gobernado)
POST   /orders/:id/payment-link          -- enlace de pago de LATAM NDC
```

Diseño original (Stripe/MP, webhooks y wallet: pendientes; la wallet es `/portfolios`, abajo):

```
POST   /payments/intents                 -- crea payment intent
GET    /payments/intents/:id
POST   /payments/intents/:id/capture
POST   /webhooks/stripe                  -- webhook (signature verify)
POST   /webhooks/mercadopago
POST   /payments/wallet/charge           -- carga saldo B2B
POST   /payments/wallet/debit            -- usa saldo
GET    /payments/wallet/balance
GET    /payments/wallet/transactions
```

### Carteras B2B (implementado)

El Wallet B2B vive en `/portfolios` y reemplaza a `/payments/wallet/*`. Las carteras son por moneda, las establece quien financia al nodo ([12 §10](./12-modelo-consolidador-y-plan.md#10--carteras-por-moneda-y-quién-las-establece-2026-09-29)) y retienen en cascada por la red ([12 §14](./12-modelo-consolidador-y-plan.md#14--retención-en-cascada-opción-1)).

```
-- El nodo, sobre sus propias carteras
GET    /portfolios                              -- sus carteras por moneda, quién las financia y sus cuentas propias (ownProviderAccounts)
GET    /portfolios/transactions?currency        -- movimientos; los NETWORK_* traen de qué agencia y reserva, sólo para admins
GET    /portfolios/network-holds?currency&status  -- lo que su red retiene o cobró en sus carteras, al costo de su nivel (admins)
GET    /portfolios/deposit-reports
POST   /portfolios/deposit-reports              -- informar un depósito (queda pendiente)
POST   /portfolios/hold-booking                 -- retención manual de una orden confirmada (vuelos, autos); si vende la plataforma, retained: false
POST   /portfolios/orders/:orderId/approve
POST   /portfolios/orders/:orderId/reject       -- vuelos: cancela con el proveedor (si lo admite) y libera en todos los niveles;
                                                --   hoteles y autos: 400; con la orden ya failed/cancelled, cualquier vertical libera sin llamar al proveedor
POST   /portfolios/deposit · /portfolios/withdraw · PATCH /portfolios/credit-limit   -- 403 PORTFOLIO_FINANCIER_REQUIRED

-- Quien financia al nodo (o el superadmin)
GET    /tenants/:tenantId/portfolios
POST   /tenants/:tenantId/portfolios            -- habilitar una moneda con su cupo
PATCH  /tenants/:tenantId/portfolios/:portfolioId   -- cupo y estado
POST   /tenants/:tenantId/portfolios/:portfolioId/deposits · /adjustments   -- con Idempotency-Key
GET    /tenants/:tenantId/portfolios/transactions?currency
GET    /tenants/:tenantId/portfolios/network-holds?currency&status
GET    /tenants/:tenantId/portfolios/deposit-reports
POST   /tenants/:tenantId/portfolios/deposit-reports/:reportId/approve · /reject

-- El superadmin, sobre toda la red (Plataforma → Carteras, /admin/plataforma/carteras
-- ?estado&alcance&moneda&nodo). Sólo lectura: se aprueba y se rechaza con las dos rutas de arriba,
-- en el nodo dueño del informe, y desde la cola sólo lo que financia Planetour (lo que financia
-- otro nodo llegó a su cuenta: "Lo aprueba {nodo}").
GET    /admin/deposit-reports?status&financedBy&currency&tenantId&q&cursor&limit
                                                -- la cola: pendientes del más viejo al más nuevo (o el historial),
                                                --   con nodo, financiador y totales por moneda; financedBy=platform|network
GET    /admin/deposit-reports/pending-count     -- { total, platform, network }: el contador del menú
```

`network-holds` responde `{ items: [{ levelId, currency, amountMinor, status, originTenantId, originTenantName, orderNumber, createdAt, updatedAt }], totals: [{ currency, heldMinor, chargedMinor }] }`, con hasta 200 reservas. `heldMinor` es lo abierto; `chargedMinor` es el acumulado histórico de lo cobrado al costo del nivel, pagado o no, así que no es la deuda viva. La respuesta nunca trae quién vendió, los pasajeros ni el precio de venta. Eso vale para `network-holds`, no para toda la plataforma: la actividad de la red (`GET /tenants/network/audit`) sí les muestra a los ancestros la retención del nivel 0 del que vende (12 §14.7). Los rechazos de una retención son 409 con `reason`. Los de la cartera propia son `PORTFOLIO_CURRENCY_NOT_ENABLED`, `PORTFOLIO_INACTIVE` y `PORTFOLIO_FUNDS_INSUFFICIENT`. Los de la red son `PORTFOLIO_NETWORK_CURRENCY_NOT_ENABLED`, `PORTFOLIO_NETWORK_FUNDS_UNAVAILABLE` y `PORTFOLIO_NETWORK_COST_UNAVAILABLE`. Los demás son `PORTFOLIO_HOLD_ACCOUNT_CHANGED`, `PORTFOLIO_HOLD_BUSY` y `PORTFOLIO_RELEASE_BUSY`.

### Pricing

Implementado: `GET /pricing/rules` · `POST /pricing/rules` · `DELETE /pricing/rules/:id` ·
`POST /pricing/waterfall` (simulador de la cascada). Diseño original:

```
GET    /pricing/rules
POST   /pricing/rules
PATCH  /pricing/rules/:id
DELETE /pricing/rules/:id
POST   /pricing/simulate                 -- simula precios con cambio de regla
GET    /pricing/preview                  -- aplica reglas a una oferta
```

### Conversation (IA)

❌ Nada implementado. Diseño original:

```
POST   /webhooks/whatsapp                -- inbound de Meta Cloud API
POST   /webhooks/instagram
POST   /webhooks/telegram
WS     /webchat/:tenant_id               -- webchat embedeable
GET    /conversations
GET    /conversations/:id
POST   /conversations/:id/messages       -- enviar manual desde panel
POST   /conversations/:id/take-over      -- humano toma control
POST   /conversations/:id/escalate
```

### Reporting / BI

Implementado: `GET /reports/dashboard` · `GET /reports/sales-metrics` (ventas confirmadas por moneda,
vertical, mes y vendedor) · `GET /reports/commissions` (`available: false` hasta tener una fuente real
de márgenes, G-16). Diseño original:

```
GET    /reports/dashboards/:slug         -- dashboard pre-armado
POST   /reports/queries                  -- query ad-hoc (con guardrails)
GET    /reports/exports/:id              -- estado export
POST   /reports/subscriptions            -- suscribir a reporte recurrente
```

### Clientes y CRM (implementado)

```
POST   /customers · GET /customers · GET /customers/search · POST /customers/upsert
GET    /customers/:id · PATCH /customers/:id · DELETE /customers/:id    -- persona o empresa (0091)
POST   /crm/opportunities · GET /crm/opportunities · GET /crm/opportunities/:id · PATCH /crm/opportunities/:id
POST   /crm/interactions · GET /crm/interactions/customer/:customerId
POST   /crm/tasks · GET /crm/tasks · POST /crm/tasks/:id/complete · POST /crm/tasks/reassign
```

### Proveedores del nodo (implementado)

```
POST   /provider-accounts · GET /provider-accounts · GET /provider-accounts/resolve   -- BYOC, nunca devuelve el secreto
POST   /provider-accounts/:accountId/reconciliation · GET   -- conciliación con el proveedor (0047)
```

### Admin (superadmin)

Implementado y sin el detalle de abajo (cada uno con su doc):

```
-- Gobierno de proveedores y formas de pago (0089, doc 17). Escrituras: solicitud si el superadmin es supervisado.
GET    /admin/governance/catalog · /profiles · /rules · /tenants/:tenantId · /payment-board
POST   /admin/governance/profiles · /profiles/:id/duplicate · /profiles/:id/archive
PUT    /admin/governance/profiles/:id · /profiles/:id/default · /rules · /tenants/:tenantId/profile

-- Proveedores de la plataforma (0048, 0077)
GET    /admin/providers · /admin/providers/health · /admin/providers/tenants/:tenantId
PUT    /admin/providers/:code/kill-switch · POST /admin/providers/:code/kill-switch/clear
POST   /admin/providers/:code/circuit/reset
PUT    /admin/providers/:code/global · DELETE · PUT /admin/providers/:code/tenants/:tenantId · DELETE

-- Superadmins y solicitudes (0092, doc 16)
GET    /admin/platform-admins · /admin/platform-admins/me
POST   /admin/platform-admins · PUT /admin/platform-admins/:userId/supervision · POST /admin/platform-admins/:userId/revoke
GET    /admin/change-requests · POST /admin/change-requests/:id/approve · /reject · /cancel

-- Otros
GET    /admin/deposit-reports · /admin/deposit-reports/pending-count   -- ver Carteras B2B
POST   /mail/test · GET /health                                         -- health expone la versión (sha)
```

Detalle de la consola:

```
GET    /admin/overview?from&to&tenantId  -- Plataforma → Resumen (implementado, 0075). Días de Bogotá,
                                         -- 30 días por defecto, hasta 366. tenantId = el subárbol de
                                         -- ese nodo. Ventas por moneda/vertical/proveedor (nunca suma
                                         -- monedas; cada monto con su moneda y el exponente de sus
                                         -- unidades menores: el de reservas es SIEMPRE 2, porque
                                         -- orders.total_amount va en centésimos en toda moneda
                                         -- (Money.fromMajor), y el de carteras es el ISO 4217),
                                         -- tendencia de 12 meses, top 10 nodos por reservas
                                         -- confirmadas, red (nodos, personas, sesiones vivas),
                                         -- carteras (cupo, deuda, exposición de Planetour), lo que
                                         -- espera a una persona (depósitos, post-venta fallida o
                                         -- trabada, hoteles sin verificar, retenciones en conflicto,
                                         -- conciliación, invitaciones), las reservas con problemas
                                         -- (admin_order_attention: total, por motivo y muestra de 10),
                                         -- puestos al 90 %, corridas de conciliación de 7 días,
                                         -- frescura de los catálogos de hoteles, si el barrido de
                                         -- post-venta dejó de correr (attention.jobs: sin corrida
                                         -- correcta en 45 min) y señales de
                                         -- proveedores. Sólo lee; las funciones platform_overview_* y
                                         -- admin_* exigen en la base is_platform_superadmin() (42501
                                         -- admin_superadmin_required → 403 SUPERADMIN_REQUIRED con
                                         -- rethrowAdminDbError). En el panel: /admin/plataforma/resumen,
                                         -- adonde entra el superadmin al abrir `/` (BFF
                                         -- /api/admin/overview?period=today|7d|30d|month, traducido
                                         -- a días de Bogotá).
GET    /admin/system/jobs                -- Plataforma → Sistema › Procesos (implementado, sin
                                         -- migración): lo que corre solo, sin leer los logs.
                                         -- postSaleSweep {lastRunAt, lastOk, lastOkAt, durationMs,
                                         -- tenantsFailed, runs24h, failures24h, stale} del rastro del
                                         -- barrido: cada corrida de PostSaleSweeper deja
                                         -- system.post_sale_sweep.completed {durationMs, tenants,
                                         -- tenantsFailed, examined, adopted, staleCancelClaims,
                                         -- cancellations, hcn, reconciliation, ticketIssues} o
                                         -- .failed {errorClass}
                                         -- (también AllTenantsFailed {durationMs, tenants,
                                         -- tenantsFailed} si no pudo revisar ningún nodo: no cuenta
                                         -- como correcta) en domain_events, en la raíz platform y
                                         -- sin actor (sólo conteos y códigos; ~35.000 filas al
                                         -- año). Se lee con la RLS de siempre
                                         -- (domain_events_subtree_read): la red no lo ve. stale = sin
                                         -- corrida correcta en 45 min (corre cada 15).
                                         -- reconciliation = admin_reconciliation_health(7 días) por
                                         -- proveedor, con stale a las 36 h sin terminar una corrida;
                                         -- catalogs = hotel_provider_city por proveedor (hoy sólo
                                         -- TBO: el sync de Despegar reemplaza hotel_inventory y no
                                         -- escribe ciudades), stale a las 36 h; airports {count};
                                         -- schedules = el barrido, la conciliación (04:30 UTC) y los
                                         -- crones de sync-airports.yml, sync-hotel-inventory.yml y
                                         -- sync-tbo-hotel-inventory.yml (un test los compara con los
                                         -- workflows). La actividad de la red (networkAudit) deja
                                         -- fuera los eventos system.*, con cualquier filtro de
                                         -- categoría o de persona. En el panel:
                                         -- /admin/plataforma/sistema (BFF /api/admin/system/jobs).
-- Anuncios de la plataforma (implementado, 0079): avisos de texto plano para toda la red o para un
-- nodo y su subárbol, opcionalmente sólo para administradores (ADMIN_ROLES en el nodo activo o en
-- un ancestro), de severity info|warning|critical, vigentes de starts_at a ends_at (31 días como
-- mucho; CHECK system_announcements_window). Tabla system_announcements con RLS FORCE: la leen y
-- escriben sólo is_platform_superadmin() (INSERT a su nombre, sin DELETE: archivar es un UPDATE);
-- un trigger conserva created_by/created_at. Nada de esto vende.
GET    /announcements/active             -- La franja de avisos del panel, para cualquier usuario con
                                         -- sesión (sin @Roles). { announcements: [{id, severity,
                                         -- title, body, startsAt, endsAt}] }: una sola llamada a
                                         -- active_announcements() (SECURITY DEFINER, sin parámetros:
                                         -- toma app.current_user_id y app.current_tenant_id, exige
                                         -- una membership activa en el nodo o un ancestro), hasta 3,
                                         -- los más graves y después los más nuevos. Sin nodo activo,
                                         -- []. Nunca dice a quién iba ni quién lo escribió. En el
                                         -- panel: components/layout/announcement-banner.tsx, en el
                                         -- AppShell bajo la barra superior (no en la pantalla de
                                         -- enrolamiento del 2FA); pregunta al abrir y cada 5 min
                                         -- (no con la pestaña oculta) con x-session-ping: passive,
                                         -- así que no cuenta como actividad ni impide que la sesión
                                         -- venza por inactividad. Pinta texto (sin HTML ni enlaces,
                                         -- saltos de línea respetados) y deja ocultar info y
                                         -- warning (localStorage st.announcements.dismissed, por id
                                         -- y una huella de gravedad, título y mensaje: si se corrige
                                         -- el texto, vuelve a verse); critical no se oculta. Si
                                         -- falla, no pinta nada.
GET    /admin/announcements              -- Plataforma → Sistema › Anuncios (sólo superadmin): los
                                         -- últimos 50 con status scheduled|active|expired|archived
                                         -- (con la hora de la base) y el público {rootTenantId,
                                         -- rootTenantName, adminsOnly}.
POST   /admin/announcements              -- Publicar. Zod estricto: severity, title 3..120, body
                                         -- 0..600 (texto plano: sin controles ni invisibles, saltos
                                         -- de línea en el mensaje), audience {rootTenantId|null,
                                         -- adminsOnly}, startsAt opcional (ahora), endsAt hasta 31
                                         -- días después y en el futuro (400
                                         -- ANNOUNCEMENT_WINDOW_INVALID); nodo inexistente → 404
                                         -- ANNOUNCEMENT_AUDIENCE_NOT_FOUND.
PATCH  /admin/announcements/:id          -- Corregir: los mismos campos, cualquiera; la vigencia se
                                         -- revisa con lo que ya tiene. Archivado → 409
                                         -- ANNOUNCEMENT_ARCHIVED. Sin cambios, no escribe.
POST   /admin/announcements/:id/archive  -- Deja de mostrarse en el acto (409 si ya lo estaba).
                                         -- Cada escritura deja, en la misma transacción y en la raíz
                                         -- platform, platform.announcement.published | .updated
                                         -- (con `changed`: los nombres de los campos) | .archived
                                         -- con {announcementId, severity, audience}: nunca el título
                                         -- ni el mensaje. En el panel:
                                         -- /admin/plataforma/sistema/anuncios (BFF
                                         -- /api/admin/announcements, escrituras sólo del mismo
                                         -- origen; /api/announcements/active para la franja).
GET    /admin/orders?tenantId&subtree&vertical&provider&status&from&to&q&attention&cursor&limit
                                         -- Plataforma → Reservas de la red (implementado, 0076):
                                         -- admin_search_orders. tenantId con su red (subtree=false,
                                         -- sólo ese nodo); status = lista separada por comas; días de
                                         -- Bogotá, ambos incluidos; q = PNR (sin distinguir
                                         -- mayúsculas), nuestra referencia, n.º de orden, correo
                                         -- EXACTO del cliente o id; attention=true = sólo las que
                                         -- necesitan a una persona, cada fila con su motivo más grave.
                                         -- De la más nueva a la más vieja, paginada por cursor
                                         -- (created_at con microsegundos + id), hasta 100 por página.
                                         -- Sin pasajeros ni contacto: el correo que sale es el del
                                         -- vendedor.
GET    /admin/orders/export?<los mismos filtros, sin cursor ni limit>
                                         -- Exportar CSV (implementado, sin migración; ADM-14): la
                                         -- MISMA lectura que la lista (AdminOrdersService.searchRows,
                                         -- admin_search_orders con los mismos parámetros), sin
                                         -- página: el archivo no puede traer una reserva que la
                                         -- pantalla no mostraría. Zod estricto (cursor o limit, 400).
                                         -- Hasta 5.000 (pide 5.001): con más, 422 EXPORT_TOO_LARGE
                                         -- "Hay más de 5.000 reservas con estos filtros: acota las
                                         -- fechas o el nodo." y no sale nada (nunca un archivo a
                                         -- medias). text/csv, UTF-8 con BOM, CRLF,
                                         -- reservas-AAAA-MM-DD.csv (día de Bogotá), X-Export-Rows.
                                         -- Columnas: fecha (America/Bogota), nodo, sucursal (sí/no),
                                         -- vertical, proveedor, localizador, referencia, n_orden,
                                         -- estado, subestado (código del hotel), total, moneda,
                                         -- vendedor_email, atencion, atencion_desde
                                         -- (America/Bogota). Fechas `AAAA-MM-DD HH:MM:SS` en hora de
                                         -- Bogotá (la zona va en el encabezado); total con punto en
                                         -- unidades de su moneda (orders.total_amount va SIEMPRE en
                                         -- centésimos, Money.fromMajor: 150000 CLP = 1500.00), la
                                         -- moneda en su columna y sin fila de totales (nunca se suman
                                         -- monedas); estado, vertical y motivo con los nombres de la
                                         -- consola (un test del panel los compara). Nada de
                                         -- pasajeros, documentos, contacto del cliente ni pagos: el
                                         -- único correo es el del vendedor. Guarda contra fórmulas y
                                         -- comillas para ; y tab (admin-console/csv.ts; el reporte
                                         -- de ventas del panel usa la misma regla en lib/csv.ts, que
                                         -- un test compara con la del API). @RequireRecentMfa (2FA
                                         -- de los últimos 10 min, USR-13). Escribe
                                         -- platform.orders.exported {filters {tenantId, subtree,
                                         -- vertical, provider, statuses, from, to, q, attention}
                                         -- (una búsqueda por correo del cliente queda como q: null,
                                         -- qByClientEmail: true), rows} en la raíz platform, en la
                                         -- misma transacción que la lectura: sin rastro no hay
                                         -- archivo. En el panel: "Exportar CSV" en el encabezado de
                                         -- /admin/plataforma/reservas con los filtros de la lista en
                                         -- pantalla (BFF /api/admin/orders/export, sólo del mismo
                                         -- origen, query rearmada con la lista blanca de la lista y
                                         -- withStepUp); el 422 sale como aviso.
GET    /admin/orders/:id                 -- la ficha: admin_order_tenant dice de qué nodo es y se lee
                                         -- con las lecturas de Reservas de ese nodo (withTenant, RLS
                                         -- de cada tabla): orden (pasajeros sólo con nombre y tipo,
                                         -- contacto sólo con correo y teléfono), nodo y su camino,
                                         -- vendedor, operaciones, seguimiento del hotel, retención,
                                         -- conciliación, motivos de atención y los últimos 50 eventos
                                         -- (payload sin claves sensibles, redactPayload). Cada ficha
                                         -- abierta deja platform.order.viewed en el nodo de la
                                         -- reserva (lo ve su administrador). 404 ORDER_NOT_FOUND.
                                         -- `capabilities: { retrieve, cancel }` (OrderCapabilities-
                                         -- Service; lo de vender no sale).
-- Post-venta del superadmin desde la ficha (FD-1 C, 2026-10-13; implementado). Nunca venden
-- (sin @SalesOperation): pagar, emitir, servicios y recotizar no existen aquí. Cuerpo Zod
-- estricto `{ reason }` (5..500, recortado; queda en la auditoría). Cada una resuelve el nodo con
-- admin_order_tenant, lee la orden con ese tenant y corre en su contexto (runWithTenantContext):
-- los servicios de Reservas de la agencia, con sus reglas y el superadmin como actor. Deja
-- `platform.order.action` {action, orderId, operationId?, reason, outcome ok|error,
-- errorReason?, result?} en el nodo de la reserva: lo ven la agencia y la plataforma. Una
-- cancelación respondida que no canceló dice por qué con el intento del historial:
-- PROVIDER_REJECTED (la reserva sigue), PROVIDER_UNVERIFIED (hay que conciliar) o
-- PROVIDER_NOT_CANCELLED (no se pudo leer).
POST   /admin/orders/:id/send-confirmation -- reenvía la confirmación con la marca y el correo del
                                         -- nodo (confirmada o emitida, 409; sin correo, 404).
                                         -- → { sent, to }
POST   /admin/orders/:id/retrieve        -- consulta al proveedor (capacidad retrieve).
                                         -- → { reading (sin pasajeros), detail (la ficha releída) }
POST   /admin/orders/:id/operations/:opId/retry
                                         -- reintenta una cancelación fallida y reintentable con el
                                         -- mismo claim (OrdersService.retryOperation).
GET    /admin/orders/:id/cancellation-estimate
                                         -- la penalidad estimada (sólo hoteles), sin evento.
POST   /admin/orders/:id/cancel          -- `{ reason, orderNumber }`: cancela en nombre de la
                                         -- agencia; el número escrito tiene que ser el de la orden
                                         -- (400 ORDER_NUMBER_MISMATCH). Mismas reglas que la agencia
                                         -- (emitida no; intento fallido → reintento). La retención de
                                         -- cartera se libera como en una cancelación de la agencia.
-- Las rutas de la consola llevan @Roles(...PLATFORM_ROLES) y @UseGuards(SuperadminGuard)
-- (apps/api/src/network): sólo la persona superadmin (pleno o supervisado); platform_admin no da
-- acceso desde 0093 y los roles de nodo reciben 403.
GET    /admin/tenants
GET    /admin/tenants/stats              -- Agencias en números (implementado, sin migración):
                                         -- admin_node_stats() (0075) por nodo + las ventas de 30
                                         -- días de admin_sales_summary (confirmadas o emitidas).
GET    /admin/tenants/:id/impact         -- Qué arrastraría suspender el nodo con su red: nodos,
                                         -- personas distintas, sesiones, reservas vigentes, lo
                                         -- retenido por moneda, depósitos e invitaciones.
GET    /admin/tenants/:id/summary        -- La pestaña Resumen de cada nodo (implementado, sin
                                         -- migración; ADM-13). { generatedAt, tenant {id, name, slug,
                                         -- tenantType, isBranch, status, parent {id, name} | null,
                                         -- countryCode, defaultCurrency, createdAt}, own (su fila de
                                         -- admin_node_stats; sales30d = sus confirmadas), subtree
                                         -- (su red sumada, él incluido, como el impacto: personas
                                         -- distintas con membership y usuario activos), sales {days:
                                         -- 30, own, subtree} (admin_sales_summary del subárbol por
                                         -- moneda con cuántas, confirmadas y su monto, canceladas,
                                         -- fallidas y lo confirmado por vertical; nunca suma
                                         -- monedas; exponent 2 en toda moneda, como el Resumen),
                                         -- attention {total, byReason}
                                         -- (admin_order_attention del subárbol, sin muestra) }. El
                                         -- nodo se lee primero (404 TENANT_NOT_FOUND); después las
                                         -- tres secciones (network, sales, attention) a la vez, cada
                                         -- una en su transacción: si una falla llega en null y queda
                                         -- un warn admin.node-summary.section-unavailable con el
                                         -- código del error. Los permisos no se tapan así: el
                                         -- 42501 admin_superadmin_required es el 403 de siempre y
                                         -- cualquier otro 42501 o error HTTP sale tal cual. Sólo
                                         -- lee, no audita. En el panel:
                                         -- /admin/tenants/:id/resumen (BFF
                                         -- /api/admin/tenants/:id/summary), que además lee aparte
                                         -- las carteras (GET /tenants/:id/portfolios), los
                                         -- proveedores (GET /admin/providers/tenants/:id) y los
                                         -- últimos 10 eventos de 30 días de su red (GET
                                         -- /admin/audit?tenantId&limit=10): cada sección falla por
                                         -- su lado. Enlaza a Reservas de la red
                                         -- (?nodo&atencion=1, ?nodo&estado=pendiente,confirmada,
                                         -- emitida), Plataforma → Carteras (?nodo), Actividad
                                         -- (?nodo&desde&hasta) y a cada pestaña. El nombre de cada
                                         -- nodo en Agencias y en "Nodos con más ventas" del
                                         -- Resumen lleva a esta pestaña.
POST   /admin/tenants                    -- alta de un nodo: invita al admin inicial y, si es el
                                         -- superadmin, puede asignar perfil de gobierno
PATCH  /admin/tenants/:id                -- estado, sucursal y tipo (solicitud si es supervisado)
GET    /admin/incidents                  -- ❌ no implementado
GET    /admin/audit?from&to&category&eventType&actorEmail&tenantId&includePlatform&aggregateType&aggregateId&cursor&limit
                                         -- Plataforma → Actividad (implementado, 0078): quién hizo
                                         -- qué, dónde y cuándo, en toda la plataforma.
                                         -- admin_audit_events (SECURITY DEFINER, exige
                                         -- is_platform_superadmin(): 42501 → 403
                                         -- SUPERADMIN_REQUIRED). Días de Bogotá, 7 por defecto,
                                         -- hasta 92 (400 AUDIT_PERIOD_INVALID; la base corta a los
                                         -- 93). category = access (auth.) | team (User, Membership,
                                         -- users.) | network (tenant., Tenant, booking., Markup,
                                         -- mail.; sin tenant.provider_disclosure) | wallets
                                         -- (portfolio., portfolios., wallet_hold.) | providers
                                         -- (platform.provider, Provider,
                                         -- tenant.provider_disclosure) | orders (Order, Hotel,
                                         -- CarReservation, platform.order.) | system (system.,
                                         -- platform.announcement, platform.audit, platform.orders):
                                         -- prefijos de event_type, sin solaparse
                                         -- (apps/api/src/audit/audit-categories.ts; la web los
                                         -- espeja en lib/platform-audit). Sin category ("Todo")
                                         -- quedan fuera los system.* (los latidos del barrido),
                                         -- salvo eventType = uno de ellos. eventType exacto;
                                         -- actorEmail exacto (users, CITEXT; uno que no es de nadie
                                         -- da [] sin leer); tenantId = el nodo y su subárbol (404
                                         -- PLATFORM_CONSOLE_SCOPE_NOT_FOUND); includePlatform = los
                                         -- eventos sin nodo (por defecto sí sin tenantId, no con
                                         -- él); aggregateType/aggregateId exactos. Del más nuevo al
                                         -- más viejo, cursor (occurred_at con microsegundos + id),
                                         -- 50 por página, hasta 200 (idx_domain_events_time).
                                         -- { events: [{id, occurredAt, eventType, tenantId,
                                         -- tenantName, actorEmail, targetEmail, aggregateType,
                                         -- aggregateId, payload (redactPayload), meta {ip,
                                         -- userAgent, requestId}}], nextCursor }: el id de la
                                         -- sesión no sale de la base.
GET    /admin/audit/export?<los mismos filtros>
                                         -- La vista en CSV (text/csv, UTF-8 con BOM, CRLF): fecha
                                         -- (Bogotá con desfase), evento, nodo, actor, entidad,
                                         -- id_entidad, ip; ni payload ni navegador. Hasta 5.000 (los
                                         -- más nuevos; X-Export-Rows, X-Export-Truncated). Celdas
                                         -- con = + - @ llevan apóstrofo y las que tienen , ; tab o
                                         -- salto de línea van entre comillas (Excel en es-CO/pt-BR
                                         -- separa por ;) (admin-console/csv.ts, que reusa ADM-14).
                                         -- El índice de 0078 bloquea las escrituras de
                                         -- domain_events mientras se arma (~0,3 s por millón de
                                         -- filas): ver su encabezado antes de desplegar.
                                         -- @RequireRecentMfa (2FA de los últimos 10
                                         -- min, USR-13). Escribe platform.audit.exported {filters
                                         -- (el actor por su id; actorNotFound si el correo no era de
                                         -- nadie), rows, truncated} en la raíz platform, en la misma
                                         -- transacción que la lectura: sin rastro no hay archivo. En
                                         -- el panel: /admin/plataforma/actividad (BFF
                                         -- /api/admin/audit y /api/admin/audit/export, éste sólo
                                         -- desde el mismo origen y con withStepUp). Los filtros van
                                         -- en la URL (?categoria&desde&hasta&nodo&tipo&entidad&id)
                                         -- salvo el correo; la ficha de una reserva enlaza con
                                         -- ?entidad=order&id= y usa los mismos nombres de evento
                                         -- (lib/audit-format).
GET    /admin/feature-flags              -- ❌ no implementado (sin Unleash)
PATCH  /admin/feature-flags/:key         -- ❌ no implementado
```

---

## 7. Flujos críticos end-to-end

> Flujos de diseño. Hoy la venta va búsqueda → cotización → orden (`POST /orders`, o `/hotels/book` y `/cars/book`) → retención de cartera → pago con la forma gobernada o emisión, sin saga Temporal, sin pasarela propia y sin facturación; la IA por WhatsApp (7.2) y la contabilidad (7.3) no existen.

### 7.1 Search → Quote → Booking → Payment → Emission (B2B)

```mermaid
sequenceDiagram
  actor V as Vendedor
  participant W as Web B2B
  participant API as API
  participant SO as Search Orchestrator
  participant P as Providers (GDS, Hotels, …)
  participant T as Temporal Saga
  participant PSP as Stripe/MP
  participant F as Fiscal

  V->>W: Buscar BOG-MIA + hotel Miami
  W->>API: POST /search/flights + /search/hotels
  API->>SO: scatter-gather
  SO-->>P: paralelo a N adapters
  P-->>SO: ofertas canónicas
  SO-->>API: stream WS
  API-->>W: resultados en vivo
  V->>W: drag & drop al Package Studio
  W->>API: POST /quotes (con items)
  V->>W: compartir cotización al cliente WA
  Note over V,W: Cliente acepta
  V->>W: convertir en booking
  W->>API: POST /quotes/:id/convert
  API->>T: start booking saga
  T->>P: hold vuelo + hotel + asistencia (paralelo)
  P-->>T: holds OK
  T->>API: booking.status = pending_payment
  V->>W: cobrar (link a cliente)
  W->>PSP: hosted checkout
  PSP-->>API: webhook PaymentSucceeded
  API->>T: payment received
  T->>P: confirm bookings
  P-->>T: PNR + voucher + póliza
  T->>F: emitir factura
  F-->>T: invoice OK
  T->>API: booking.status = confirmed
  API-->>W: notif vendedor + email cliente
```

**Latencias objetivo:**

- Search: p95 < 4s (vuelos), < 6s (hoteles)
- Quote create: < 500ms
- Booking saga (hold + payment + confirm): < 90s p95
- Emission factura: < 30s

### 7.2 IA conversacional WhatsApp (Ola 1: cotizar; Ola 3: reservar+cobrar)

```mermaid
sequenceDiagram
  actor C as Cliente
  participant WA as WhatsApp
  participant GW as Channel Gateway
  participant R as LLM Router
  participant A as Agent Loop
  participant T as Tools (search/quote/share)
  participant API as Domain API

  C->>WA: "vuelo BOG-MIA julio 12"
  WA->>GW: webhook
  GW->>R: classify intent
  R->>A: hand to Sonnet agent
  A->>T: search.flights(BOG, MIA, 2026-07-12, 1pax)
  T->>API: POST /search/flights
  API-->>T: ofertas
  T-->>A: top 3 opciones
  A->>T: quote.create(top 3)
  T->>API: POST /quotes
  T-->>A: quote_id + share_url
  A->>WA: "Encontré 3 opciones. Mira aquí: <link>. ¿Cuál te gusta?"
  C->>WA: "la primera, agrega hotel 4 estrellas"
  Note over A: continúa loop con tools
```

### 7.3 Migración pago → contabilidad → conciliación

```mermaid
sequenceDiagram
  participant PSP as Stripe/MP
  participant API
  participant DB as Postgres
  participant Acct as Contabilidad
  participant Recon as Reconciler (Temporal cron)

  PSP->>API: webhook PaymentSucceeded (firma + idempotency)
  API->>DB: payment_intent.status = succeeded
  API->>Acct: emit JournalEntry (Cuenta x Cobrar PSP / Ingreso / Comisión / Impuestos)
  Note over Recon: nightly job
  Recon->>PSP: GET payouts/settlements
  Recon->>DB: match con payment_intents internos
  Recon->>Acct: calcular delta (fee real vs estimado, FX)
  Recon-->>Recon: reportar excepciones
```

---

## 8. Sistema de Diseño (Design System)

### 8.1 Principios visuales

- **Limpio**: mucho whitespace, jerarquía tipográfica clara, sin decoración innecesaria.
- **Denso pero respirado**: tablas B2B con info densa, pero bien spaced (8px grid base).
- **Mobile-first**: todo flujo viable en pantalla 375px.
- **Modo claro y oscuro**: ambos desde Ola 1.
- **Microinteracciones**: feedback inmediato en cada acción (skeleton, optimistic UI, animaciones < 200ms).

### 8.2 Stack visual recomendado (consolidaré con el agente de skills)

- **Framework**: Next.js 15 (App Router)
- **Componentes base**: **shadcn/ui** (no es lib instalada, son componentes copiados al repo — control total)
- **Estilos**: **Tailwind CSS 4** + design tokens (CSS variables por tenant)
- **Iconos**: **Lucide React**
- **Charts**: **Tremor** o **Recharts** para dashboards
- **Drag & drop**: **dnd-kit** o **@hello-pangea/dnd** (para Package Studio)
- **Forms**: **react-hook-form** + **Zod** validation
- **Tables**: **TanStack Table** (alta densidad, virtualizada)
- **Animation**: **Framer Motion** (microinteracciones)
- **Accesibilidad**: **Radix UI** (baseline para shadcn)
- **Storybook 8**: catálogo vivo del design system
- **Figma**: source of truth para tokens (sincronizado vía Style Dictionary)

### 8.3 Design tokens (multi-tenant)

```json
{
  "color": {
    "brand-primary": "var(--tenant-primary, #4F46E5)",
    "brand-accent": "var(--tenant-accent, #06B6D4)",
    "neutral-0..900": "...",
    "semantic-success|warning|danger|info": "..."
  },
  "spacing": { "0..96": "..." },
  "radius": { "sm|md|lg|xl|full": "..." },
  "typography": {
    "font-family-sans": "var(--tenant-font, 'Inter Variable')",
    "font-size-xs..6xl": "...",
    "line-height": "..."
  },
  "shadow": { "sm|md|lg|xl": "..." }
}
```

### 8.4 Patrones UI clave

- **Comando palette** (Ctrl/Cmd + K) — saltar entre cualquier vista, buscar reservas, abrir cotización
- **Notificaciones** Toast (radix) + Inbox persistente
- **Modales** y **drawers** (sheets) para edición sin perder contexto
- **Empty states** ilustrados (no tablas vacías sin guía)
- **Loading states** con skeletons (no spinners genéricos)
- **Error states** específicos con acción de retry
- **Onboarding** guiado (primera vez en cada módulo, dismissable)

---

## 9. Matriz Módulo × Ola

> Es el **alcance planificado** por ola (el ✅ dice "entra en esa ola", no "está hecho"). Lo hecho al 2026-11-05: [§0](#0-estado-al-2026-11-05).

| Módulo                       | Ola 1 (Mes 0-6)                                                        | Ola 2 (Mes 6-10)                | Ola 3 (Mes 10-14)                       |
| ---------------------------- | ---------------------------------------------------------------------- | ------------------------------- | --------------------------------------- |
| M0 Identidad/Seguridad       | ✅ Auth + RBAC + MFA + Audit + Hardening                               | ✅ Passkeys + SSO Google        | ✅ SAML enterprise + Bug bounty         |
| M1 Búsqueda                  | ✅ Vuelos GDS + Hoteles HotelDo+Hotelbeds + Asistencia + Mapping Giata | ✅ Actividades + Autos + Perú   | ✅ NDC directo + B2C público            |
| M2 Package Studio            | ✅ Drag & drop core (vuelo+hotel+asistencia)                           | ✅ Sumar actividades+autos      | ✅ IA sugerencias contextuales          |
| M3 Cotizador                 | ✅ PDF + link público + IA básica                                      | ✅ IA avanzada + tracking       | ✅ Negociación interactiva              |
| M4 Reservas/Emisión          | ✅ Saga + compensación                                                 | ✅ Modificaciones               | ✅ Cancelaciones complejas              |
| M5 Pagos                     | ✅ Stripe + MP + Wallet B2B + Refund básico                            | ✅ dLocal + más métodos locales | ✅ Antifraude IA + reembolso anticipado |
| M6 Pricing                   | ✅ Motor parametrizable básico                                         | ✅ Reglas avanzadas + simulador | ✅ ML pricing optimization              |
| M7 Multi-tenant              | ✅ White-label básico (logo+colores+dominio)                           | ✅ Email branding + PWA         | ✅ DB dedicada para enterprise          |
| M8 Roles                     | ✅ RBAC core                                                           | ✅ ABAC políticas               | ✅ Equipos/squads                       |
| M9 IA Omnicanal              | ✅ WhatsApp cotización                                                 | ✅ IG+TG+Voz+Webchat            | ✅ Reserva+cobro autónomo               |
| M10 Contabilidad             | ✅ Asientos básicos                                                    | ✅ Cierre mensual               | ✅ Multi-país completo                  |
| M11 Facturación              | ✅ DIAN + BR via MoR                                                   | ✅ SUNAT Perú                   | ✅ CNPJ propio BR + Pix directo         |
| M12 Reporting                | ✅ Dashboards core                                                     | ✅ BI embebido + drill-down     | ✅ Anomalías IA + embeds                |
| M13 Apps Móviles             | (diseño Figma)                                                         | ✅ App Vendedor                 | ✅ App Cliente Final + PWA              |
| M14 Soporte                  | ✅ Tickets básicos                                                     | ✅ BPO N1 + runbooks            | ✅ SLA enterprise                       |
| M15 Plataforma Integraciones | ✅ Provider Registry + circuit breakers                                | ✅ Health monitoring            | ✅ Failover automático                  |
| M16 Plataforma Operacional   | ✅ CI/CD + OTel + Sentry + Backups                                     | ✅ Feature flags + Datadog      | ✅ Migración AWS productiva             |

---

## 10. Estructura del Repositorio

**Hoy:**

```
sales-travel/
├── apps/
│   ├── api/                   # NestJS: un módulo por carpeta en src/ (auth, tenants, network, orders,
│   │                          # search, hotels, cars, portfolios, governance, platform-admins, audit,
│   │                          # admin-console, providers-sabre, providers-latam, providers-tbo, …)
│   └── web-b2b/               # Next.js: panel de agencias y consola de la plataforma
├── packages/
│   ├── canonical/             # modelo canónico
│   ├── core/                  # ports (interfaces)
│   ├── domain/                # lógica sin I/O (p. ej. governance/catalog.ts)
│   └── validation/            # Zod compartido
├── providers/                 # ACL por proveedor: sabre, latam-ndc, tbo-hotels, despegar-hotels, agent-cars
├── db/migrations/             # SQL 0001–0093, aplicadas por tools/db-migrate
├── tools/                     # db-migrate, seed-superadmin, sync-airports, sync-hotel-inventory, sabre, tbo, …
├── infrastructure/            # Hostinger VPS + Cloudflare
└── docs/
```

No existen todavía: `apps/ai-sidecar`, `apps/temporal-worker`, `apps/web-b2c`, `apps/web-admin` (la
consola vive en `web-b2b`), `apps/mobile`, `packages/ui`, `packages/i18n`, `packages/sdk`.

**Objetivo (abril):**

```
sales-travel/
├── package.json               # workspace root (Turborepo + pnpm)
├── turbo.json
├── pnpm-workspace.yaml
├── .github/workflows/         # CI/CD
├── infrastructure/            # Terraform (Hostinger DNS + Cloudflare; AWS Ola 3)
├── docs/                      # ADRs, runbooks, onboarding
│
├── packages/                  # código compartido
│   ├── core/                  # 15 ports + utilidades cross-cutting
│   │   ├── ports/             # IObjectStorage, IQueue, ICache, IAuth, IPaymentProcessor, …
│   │   ├── domain-events/     # tipos de eventos
│   │   ├── errors/
│   │   └── utils/
│   ├── domain/                # entidades + lógica de negocio (sin I/O)
│   │   ├── booking/
│   │   ├── quote/
│   │   ├── payment/
│   │   ├── pricing/
│   │   ├── tenant/
│   │   ├── customer/
│   │   └── conversation/
│   ├── canonical/             # modelo canónico (Offer, Itinerary, Segment, …)
│   ├── ui/                    # design system (shadcn-based)
│   │   ├── components/
│   │   ├── tokens/
│   │   ├── hooks/
│   │   └── styles/
│   ├── validation/            # Zod schemas compartidos web/mobile/back
│   ├── i18n/                  # ES/PT/EN
│   └── sdk/                   # SDK cliente para nuestra API (web+mobile usan)
│
├── providers/                 # Anti-Corruption Layer por proveedor
│   ├── amadeus/
│   ├── travelport/
│   ├── sabre/
│   ├── ndc-latam/
│   ├── hoteldo/
│   ├── hotelbeds/
│   ├── ratehawk/
│   ├── civitatis/
│   ├── getyourguide/
│   ├── assist-card/
│   ├── universal-assistance/
│   ├── cartrawler/
│   ├── stripe/
│   ├── mercadopago/
│   ├── alegra/                # facturación CO
│   ├── focus-nfe/             # facturación BR
│   ├── nubefact/              # facturación PE
│   ├── whatsapp-cloud/
│   ├── twilio-voice/
│   ├── deepgram/
│   ├── elevenlabs/
│   └── litellm/               # LLM routing
│
├── apps/
│   ├── api/                   # NestJS modular monolith
│   │   └── src/modules/
│   │       ├── auth/
│   │       ├── tenant/
│   │       ├── search/
│   │       ├── quote/
│   │       ├── booking/
│   │       ├── payment/
│   │       ├── pricing/
│   │       ├── customer/
│   │       ├── conversation/
│   │       ├── reporting/
│   │       └── admin/
│   ├── ai-sidecar/            # FastAPI + LangGraph
│   │   └── agents/
│   ├── temporal-worker/       # workers de sagas
│   ├── web-b2b/               # Next.js 15 panel agencia
│   ├── web-b2c/               # Next.js 15 sitio público
│   ├── web-admin/             # Next.js 15 superadmin
│   └── mobile/                # React Native + Expo (vendedor + cliente)
│
└── tools/                     # scripts (db migrations, seeds, codegen, …)
    ├── db/
    ├── codegen/               # OpenAPI → SDK, GraphQL gen
    └── scripts/
```

---

## 11. Próximos pasos

> Lista de abril, ya superada: el Sprint 0 se hizo. Lo que sigue al 2026-11-05 está en [12 §0](./12-modelo-consolidador-y-plan.md#0-estado-al-2026-11-05).

1. **Revisar este mapa con el founder** y ajustar si algo falta.
2. **Esperar reporte de skills UI/UX** (en curso) para cerrar el design stack definitivo.
3. **Empezar Sprint 0** del equipo de ingeniería con:
   - Setup repo Turborepo según §10
   - Definir interfaces de los 15 ports
   - Provisión Hostinger + Cloudflare + DNS
   - CI/CD GitHub Actions con dev deploy
   - Primer adapter (Amadeus self-service) end-to-end
   - Auth + tenant resolver + RLS Postgres
4. **Manual operativo paralelo** (`11-manual-operativo.md`) con todo lo no constructivo.
