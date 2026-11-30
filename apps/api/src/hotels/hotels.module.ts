import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { BookingPermissionsModule } from '../booking-permissions/booking-permissions.module.js';
import { NetworkModule } from '../network/network.module.js';
import { OrdersModule } from '../orders/orders.module.js';
import { PortfoliosModule } from '../portfolios/portfolios.module.js';
import { ProviderEnablementModule } from '../provider-enablement/provider-enablement.module.js';
import { DespegarHotelsProviderModule } from '../providers-despegar/despegar-hotels.module.js';
import { HotelProvidersModule } from '../providers/hotel-providers.module.js';
import { PricingModule } from '../pricing/pricing.module.js';
import { ProviderDisclosureModule } from '../provider-disclosure/provider-disclosure.module.js';
import { MemoryCacheAdapter } from '../search/memory-cache.adapter.js';
import { SearchModule } from '../search/search.module.js';
import { DespegarHotelReservationsService } from './despegar-hotel-reservations.service.js';
import { DespegarReservationOwnership } from './despegar-reservation-ownership.js';
import { HcnTrackingService } from './hcn-tracking.service.js';
import { HcnTrackingStore } from './hcn-tracking.store.js';
import { HotelBookingVerificationService } from './hotel-booking-verification.service.js';
import { HotelBookingVerificationStore } from './hotel-booking-verification.store.js';
import { HotelBookingService } from './hotel-booking.service.js';
import { HotelCatalogStore } from './hotel-catalog.store.js';
import {
  HOTEL_CONTENT_CACHE,
  HOTEL_CONTENT_NONE_CACHE,
  HotelContentService,
} from './hotel-content.service.js';
import { HotelPrebookSnapshotStore } from './hotel-prebook-snapshot.store.js';
import { HotelPrebookService } from './hotel-prebook.service.js';
import { HotelReadinessController } from './hotel-readiness.controller.js';
import { HotelReadinessService } from './hotel-readiness.service.js';
import {
  HOTEL_ROOM_CONTENT_SWITCH,
  readHotelRoomContentSwitch,
} from './hotel-room-content.config.js';
import { HotelRoomContentService } from './hotel-room-content.service.js';
import {
  HOTEL_SEARCH_CONTEXT_CACHE,
  HotelSearchContextStore,
} from './hotel-search-context.store.js';
import {
  HOTEL_SEARCH_PAGING_CACHE,
  HotelSearchPagingMemoryCache,
  HotelSearchPagingStore,
} from './hotel-search-paging.store.js';
import { HotelsController } from './hotels.controller.js';
import { HotelsService } from './hotels.service.js';

/**
 * La búsqueda va por el registry de proveedores de hoteles; el factory de Despegar se importa
 * sólo para las rutas de reserva que todavía hablan sus DTOs.
 *
 * El contexto de búsqueda (RF-08) tiene su propia instancia del `CachePort` en memoria y no
 * comparte la de la caché de vuelos: el desalojo por tamaño de una no le quita a la otra
 * contextos que el PreBook necesita. El snapshot del PreBook vive en esa misma instancia: depende
 * del contexto, y un despliegue que pierde uno pierde el otro. Las búsquedas por tramos (los
 * códigos que quedan por consultar de cada destino) tienen la suya: cientos de códigos por búsqueda
 * no pueden desalojar los contextos.
 *
 * La reserva con el cuerpo neutral es una orden (PR-4.6): el intent llega de `OrdersModule`
 * (`ExternalOrderIntentService`). `AuditModule` es global y se importa igual para que la
 * dependencia de la saga con sus eventos quede declarada; `BrandingModule` y `LifecycleModule`
 * también son globales.
 *
 * La verificación de una reserva sin respuesta (PR-4.7) y el seguimiento del HCN (PR-5.4) se
 * exportan para `PostSaleModule`, que los ejecuta desde la cola y el barrido; la cola de post-venta
 * es global (`QueueModule`). El plan del HCN lo abren la saga y la verificación al confirmar.
 *
 * La saga retiene el precio de venta en la cartera de la agencia antes del Book y la libera si el
 * proveedor no reservó (PR-4.8): `PortfoliosModule`.
 *
 * La ficha de un hotel (PR-3.6) guarda lo que trae del proveedor en SU instancia del `CachePort`:
 * horas de contenido de catálogo no pueden desalojar los contextos de minutos que el PreBook
 * necesita, ni al revés. Las fotos de los resultados y las ciudades que se cargan al buscarlas
 * escriben el catálogo por `HotelCatalogStore`, sólo por las funciones de 0054. El contenido por
 * habitación (0070) también: recuerda sus fallos en la misma instancia que la ficha, y su
 * interruptor (`HOTEL_ROOM_CONTENT`) se lee una vez, al arrancar.
 *
 * Si la agencia puede reservar tarifas no reembolsables lo fija quien la financia (0055): el PreBook
 * y el Book lo leen de `BookingPermissionsModule`. El contacto de soporte que el Book exige lo leen
 * los dos de `BrandingService` (global), con el mismo predicado: el PreBook sólo lo avisa.
 *
 * La guía del superadmin para probar una reserva (`GET /admin/hotels/readiness`) lee la red y sus
 * vendedores de `NetworkModule` y las excepciones de TBO de `ProviderEnablementModule`, la misma
 * instancia que leen los registries.
 */
@Module({
  imports: [
    HotelProvidersModule,
    DespegarHotelsProviderModule,
    PricingModule,
    SearchModule,
    ProviderDisclosureModule,
    OrdersModule,
    PortfoliosModule,
    BookingPermissionsModule,
    AuditModule,
    NetworkModule,
    ProviderEnablementModule,
  ],
  controllers: [HotelsController, HotelReadinessController],
  providers: [
    HotelsService,
    HotelReadinessService,
    DespegarHotelReservationsService,
    DespegarReservationOwnership,
    HotelSearchContextStore,
    HotelSearchPagingStore,
    HotelPrebookSnapshotStore,
    HotelPrebookService,
    HotelBookingService,
    HotelBookingVerificationStore,
    HotelBookingVerificationService,
    HcnTrackingStore,
    HcnTrackingService,
    HotelContentService,
    HotelRoomContentService,
    HotelCatalogStore,
    { provide: HOTEL_ROOM_CONTENT_SWITCH, useFactory: () => readHotelRoomContentSwitch() },
    { provide: HOTEL_SEARCH_CONTEXT_CACHE, useClass: MemoryCacheAdapter },
    { provide: HOTEL_SEARCH_PAGING_CACHE, useClass: HotelSearchPagingMemoryCache },
    { provide: HOTEL_CONTENT_CACHE, useClass: MemoryCacheAdapter },
    // Otra instancia: los hoteles sin contenido (una semana) no se desalojan por las fichas.
    { provide: HOTEL_CONTENT_NONE_CACHE, useClass: MemoryCacheAdapter },
  ],
  exports: [HotelBookingVerificationService, HcnTrackingService],
})
export class HotelsModule {}
