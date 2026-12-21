'use client';

import {
  BadgePercent,
  ChevronDown,
  Coffee,
  CreditCard,
  ExternalLink,
  Gift,
  HandCoins,
  Info,
  MapPin,
  Receipt,
  Star,
  TriangleAlert,
  UtensilsCrossed,
} from 'lucide-react';
import Link from 'next/link';
import { useId, useMemo, useState } from 'react';
import { cn } from '../../../../lib/cn';
import { mapsUrl } from '../[hotelKey]/_components/hotel-content-view';
import { hotelCardSummary, stayShortLabel } from './hotel-card-summary';
import { formatMoney } from './hotel-format';
import { encodeHotelKey, hotelRefsOf } from './hotel-key';
import { HotelPhoto } from './hotel-photo';
import type { PhotoState } from './hotel-photos';
import { ExpiredTag, OwnMarginLine, ProviderPill, RefundTag } from './hotel-rate-item';
import type { FilteredHotel, ResultRate } from './hotel-results-filters';
import type { HotelDetailLink, HotelStay } from './hotel-search-handoff';
import { isRateExpired } from './offer-expiry';
import { RateBookAction } from './rate-book-action';
import { groupRoomContent } from './room-content-match';
import { roomTypeGroups, roomTypesCountText } from './room-type-groups';
import { RoomTypeList } from './room-type-list';
import { TestAccountTag } from './test-account-notice';
import { useBookRate } from './use-book-rate';
import { useRoomContent } from './use-room-content';

/*
 * La tarjeta de un hotel en los resultados (propuesta aprobada del 2026-09-29): foto grande, zona,
 * las etiquetas que importan antes de abrir nada —régimen, cancelación, promoción, cargos en el
 * hotel—, el precio por noche grande con el total de la estadía, y el proveedor discreto cuando la
 * divulgación está encendida (RF-40). Las habitaciones se despliegan en la misma tarjeta, por tipo,
 * cada una con sus planes y su «Reservar»; la ficha completa se abre en otra pestaña para no perder
 * la lista.
 */

/** Cuántos tipos de habitación se ven en la tarjeta; el resto, en la ficha. */
export const CARD_ROOM_TYPES = 3;

const CHIP =
  'inline-flex max-w-full items-center gap-1 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-muted)] px-1.5 py-px text-xs font-medium text-[var(--color-fg)]';

/* Lo que suma para el viajero va en verde suave, como la cancelación gratis: así se lee de un
   vistazo qué incluye la tarifa sin leer cada etiqueta. */
const CHIP_GOOD =
  'inline-flex max-w-full items-center gap-1 rounded-md border border-[var(--color-success)]/40 bg-[var(--color-success)]/10 px-1.5 py-px text-xs font-medium text-[var(--color-fg)]';

const CHIP_DEAL =
  'inline-flex max-w-full items-center gap-1 rounded-md border border-[var(--color-primary)]/40 bg-[var(--color-primary)]/10 px-1.5 py-px text-xs font-medium text-[var(--color-fg)]';

/** El ancho de la foto en la tarjeta: lo que se le pide al optimizador de imágenes. */
const PHOTO_SIZES = '(min-width: 640px) 320px, calc(100vw - 2rem)';

const PHOTO_BOX =
  'aspect-[3/2] w-full @lg:aspect-auto @lg:min-h-52 @lg:w-72 @lg:shrink-0 @3xl:w-80';

interface HotelResultCardProps {
  item: FilteredHotel;
  photo: PhotoState | undefined;
  /** Noches y habitaciones de la búsqueda: el precio por noche y la línea del total. */
  nights?: number;
  rooms?: number;
  /** El último vencimiento que ya pasó: las tarifas que vencen hasta ahí se marcan vencidas. */
  expiredCutoffMs?: number;
  /** El detalle del hotel, o nada si no se puede abrir (una tarifa que no dice de dónde es). */
  detailHref?: HotelDetailLink;
  /** La agencia no puede reservar no reembolsables: esas tarifas se marcan no disponibles. */
  nonRefundableBlocked?: boolean;
  /**
   * La estadía de la búsqueda: sin ella no hay qué llevar al checkout. Obligatoria aunque pueda
   * faltar, como `photo`: si la lista dejara de pasarla, ninguna tarifa se podría reservar y nada
   * lo avisaría.
   */
  stay: HotelStay | undefined;
  /** La búsqueda de la que salió la tarjeta, para volver a ella desde el checkout. */
  searchToken: string | undefined;
  /** El ajuste de divulgación con el que respondió la búsqueda (RF-40). */
  showProvider: boolean;
  /**
   * Llegó con el último "Ver más hoteles": con un orden que no es el de llegada, los nuevos se
   * reparten entre los que ya estaban y la marca los deja ver de un vistazo.
   */
  fresh?: boolean;
  /** Proveedores con cuenta de prueba: sus tarifas llevan la etiqueta «Prueba». */
  testAccountCodes?: ReadonlySet<string>;
}

export function HotelResultCard({
  item,
  photo,
  nights,
  rooms,
  expiredCutoffMs,
  detailHref,
  nonRefundableBlocked = false,
  stay,
  searchToken,
  showProvider,
  fresh = false,
  testAccountCodes,
}: HotelResultCardProps) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const { offer } = item.hotel;
  const name = offer.name ?? `Hotel ${offer.hotelId}`;
  const expired = (rate: ResultRate) =>
    expiredCutoffMs !== undefined && isRateExpired(rate.row.expiresAt, expiredCutoffMs);
  const summary = hotelCardSummary(item, nights, expired);
  const { headline } = summary;
  const count = item.rates.length;
  // Cuántos tipos hay no depende de qué venció: eso sólo cambia el «desde» de cada uno.
  const roomTypes = useMemo(() => roomTypeGroups(item.rates).length, [item.rates]);
  const stars = item.hotel.stars;
  const hotelType = hotelTypeLabel(offer.type);
  const stayText = stayShortLabel(nights, rooms);
  const countId = useId();
  const headlineTest =
    headline !== undefined &&
    (testAccountCodes?.has(headline.row.pack.provider?.name ?? '') ?? false);

  return (
    <article className="@container overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] shadow-[var(--shadow-xs)] transition-shadow hover:shadow-[var(--shadow-sm)]">
      <div className="flex flex-col @lg:flex-row">
        <div className={cn('relative', PHOTO_BOX)}>
          <HotelPhoto state={photo} sizes={PHOTO_SIZES} className="absolute inset-0" />
          {summary.promotion ? (
            // Una sola marca sobre la foto; el detalle de la promoción va en su etiqueta.
            <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-md bg-[var(--color-primary)] px-2 py-0.5 text-xs font-semibold text-[var(--color-primary-fg)] shadow-[var(--shadow-sm)]">
              <BadgePercent aria-hidden="true" className="size-3.5" />
              Oferta
            </span>
          ) : null}
          <MealSeal seal={mealSeal(headline?.row.pack.board, summary.mealFrom?.board)} />
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-3 p-4 @2xl:flex-row @2xl:justify-between @2xl:gap-5">
          <div className="min-w-0 flex-1 space-y-2">
            <div>
              <div className="flex items-start justify-between gap-2">
                <h3 className="text-base font-semibold leading-snug tracking-tight text-[var(--color-fg)]">
                  {name}
                </h3>
                {fresh ? (
                  <span className="mt-px inline-flex shrink-0 items-center gap-1 rounded border border-[var(--color-border)] bg-[var(--color-surface-muted)] px-1.5 py-px text-[11px] font-medium text-[var(--color-fg)]">
                    <span
                      aria-hidden="true"
                      className="size-1.5 rounded-full bg-[var(--color-primary)]"
                    />
                    Nuevo
                  </span>
                ) : null}
              </div>
              {stars > 0 || hotelType ? (
                <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                  {stars > 0 ? (
                    <span className="inline-flex items-center gap-0.5 text-[var(--color-accent)]">
                      {Array.from({ length: stars }, (_, i) => (
                        <Star key={i} aria-hidden="true" className="size-3.5 fill-current" />
                      ))}
                      <span className="sr-only">
                        {stars} estrella{stars === 1 ? '' : 's'}
                      </span>
                    </span>
                  ) : null}
                  {hotelType ? (
                    <span className="text-xs text-[var(--color-fg-muted)]">{hotelType}</span>
                  ) : null}
                </p>
              ) : null}
            </div>

            {offer.address ? (
              <p className="flex items-start gap-1 text-xs text-[var(--color-fg-muted)]">
                <MapPin aria-hidden="true" className="mt-0.5 size-3 shrink-0" />
                <span className="line-clamp-2">{cleanAddress(offer.address)}</span>
              </p>
            ) : offer.location ? (
              <a
                href={mapsUrl(offer.location)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded text-xs text-[var(--color-fg-muted)] underline-offset-2 hover:text-[var(--color-fg)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
              >
                <MapPin aria-hidden="true" className="size-3 shrink-0" />
                Ver ubicación en el mapa
                <span className="sr-only"> (se abre en otra pestaña)</span>
              </a>
            ) : null}

            {headline ? (
              <ul
                aria-label="Condiciones de la tarifa del precio"
                className="flex flex-wrap gap-1.5"
              >
                {summary.refund ? (
                  <li className="inline-flex">
                    <RefundTag badge={summary.refund} />
                  </li>
                ) : null}
                {/* Con comida, el sello de la foto ya lo dice: aquí sólo «Solo alojamiento». */}
                {headline.row.pack.board === 'RO' ? (
                  <li className={CHIP}>{headline.row.board}</li>
                ) : null}
                {summary.mealFrom && summary.mealFromPrice ? (
                  <li className={cn(CHIP_GOOD, 'min-w-0')}>
                    <Coffee
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-[var(--color-success)]"
                    />
                    <span className="truncate">
                      {mealFromLabel(summary.mealFrom.board)} desde{' '}
                      <span className="tabular-nums">{formatMoney(summary.mealFromPrice)}</span>
                      {summary.perNight ? ' / noche' : ''}
                    </span>
                  </li>
                ) : null}
                {summary.promotion ? (
                  <li className={cn(CHIP_DEAL, 'min-w-0')}>
                    <Gift
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-[var(--color-primary)]"
                    />
                    <span className="truncate">{summary.promotion}</span>
                  </li>
                ) : null}
                {summary.atHotelText ? (
                  <li
                    className={cn(
                      CHIP,
                      'min-w-0 border-[var(--color-warning)]/60 bg-[var(--color-warning)]/10',
                    )}
                    title={`Se paga en el hotel, aparte del total: ${summary.atHotelText}`}
                  >
                    <Receipt aria-hidden="true" className="size-3.5 shrink-0" />
                    <span className="truncate">
                      En el hotel, aparte:{' '}
                      <span className="tabular-nums">{summary.atHotelText}</span>
                    </span>
                  </li>
                ) : null}
              </ul>
            ) : null}

            {summary.noRefundableAtAll ? (
              <p className="flex items-start gap-1.5 text-xs text-[var(--color-fg)]">
                <TriangleAlert
                  aria-hidden="true"
                  className="mt-px size-3.5 shrink-0 text-[var(--color-warning)]"
                />
                Este hotel no tiene tarifas reembolsables para estas fechas: si se cancela, se cobra
                el 100 %.
              </p>
            ) : summary.refundableFrom ? (
              <p className="text-xs text-[var(--color-fg-muted)]">
                También hay tarifa reembolsable, desde{' '}
                <span className="font-medium tabular-nums text-[var(--color-fg)]">
                  {formatMoney(summary.refundableFrom.row.sale)}
                </span>{' '}
                por la estadía.
              </p>
            ) : null}
          </div>

          {headline && summary.total ? (
            <div className="flex shrink-0 flex-col gap-2 border-t border-[var(--color-border)] pt-3 @2xl:w-56 @2xl:border-l @2xl:border-t-0 @2xl:pl-5 @2xl:pt-0 @2xl:text-right">
              <div>
                {count > 1 ? (
                  <p className="text-[11px] font-medium uppercase tracking-wide text-[var(--color-fg-subtle)]">
                    Desde
                  </p>
                ) : null}
                <p
                  className={cn(
                    'text-2xl font-bold leading-tight tracking-tight tabular-nums',
                    summary.headlineExpired
                      ? 'text-[var(--color-fg-muted)] line-through'
                      : 'text-[var(--color-fg)]',
                  )}
                >
                  {summary.headlineExpired ? (
                    <span className="sr-only">Precio vencido: </span>
                  ) : null}
                  {formatMoney(summary.perNight ?? summary.total)}
                </p>
                <p className="text-xs text-[var(--color-fg-muted)]">
                  {summary.perNight
                    ? `por noche${rooms !== undefined && rooms > 1 ? `, ${rooms} habitaciones` : ''}`
                    : 'por la estadía'}
                </p>
                {summary.perNight ? (
                  <p className="mt-0.5 text-xs text-[var(--color-fg-muted)]">
                    Total{stayText ? ` ${stayText}` : ''}:{' '}
                    <span className="font-semibold tabular-nums text-[var(--color-fg)]">
                      {formatMoney(summary.total)}
                    </span>
                  </p>
                ) : null}
                <p className="mt-1 inline-flex items-center gap-1 text-[11px] text-[var(--color-fg-muted)] @2xl:justify-end">
                  <CreditCard aria-hidden="true" className="size-3 shrink-0" />
                  Se paga al reservar
                </p>
                {headline.row.commission ? (
                  <p className="mt-0.5 flex items-center gap-1 text-[11px] font-medium tabular-nums text-[var(--color-fg)] @2xl:justify-end">
                    <HandCoins
                      aria-hidden="true"
                      className="size-3 shrink-0 text-[var(--color-success)]"
                    />
                    Comisión {formatMoney(headline.row.commission.amount)}
                    {headline.row.commission.percentage
                      ? ` (${headline.row.commission.percentage}%)`
                      : ''}
                  </p>
                ) : null}
                <OwnMarginLine row={headline.row} />
                {headline.row.providerLabel || headlineTest || summary.headlineExpired ? (
                  // La pastilla es la de la tarifa del precio, no la del hotel: una tarjeta puede
                  // reunir tarifas de varios proveedores (RF-40 CA 4).
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 @2xl:justify-end">
                    <ProviderPill label={headline.row.providerLabel} />
                    {headlineTest ? <TestAccountTag /> : null}
                    {summary.headlineExpired ? <ExpiredTag /> : null}
                  </div>
                ) : null}
              </div>

              <div className="flex flex-col gap-1.5 @2xl:mt-auto">
                <button
                  type="button"
                  onClick={() => setOpen((o) => !o)}
                  aria-expanded={open}
                  aria-controls={panelId}
                  aria-describedby={countId}
                  className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--color-primary)] px-3 text-sm font-medium text-[var(--color-primary-fg)] shadow-[var(--shadow-xs)] transition-colors hover:bg-[var(--color-primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]/40 focus-visible:ring-offset-2"
                >
                  {open ? 'Ocultar habitaciones' : 'Ver habitaciones'}
                  <ChevronDown
                    aria-hidden="true"
                    className={cn('size-4 transition-transform', open && 'rotate-180')}
                  />
                  <span className="sr-only"> de {name}</span>
                </button>
                <p
                  id={countId}
                  className="text-center text-[11px] text-[var(--color-fg-muted)] @2xl:text-right"
                >
                  {roomTypesCountText(roomTypes, count)}
                </p>
                {/* En otra pestaña: los resultados se quedan donde estaban para comparar con el
                    siguiente hotel, sin volver a buscar. */}
                {detailHref ? (
                  <Link
                    href={detailHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-xs font-medium text-[var(--color-fg)] shadow-[var(--shadow-xs)] transition-colors hover:bg-[var(--color-surface-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]/40"
                  >
                    Ver hotel y habitaciones
                    <ExternalLink aria-hidden="true" className="size-3.5 shrink-0" />
                    <span className="sr-only"> {name} (se abre en otra pestaña)</span>
                  </Link>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      </div>

      <div id={panelId} hidden={!open} className="border-t border-[var(--color-border)]">
        {open ? (
          <HotelResultRates
            item={item}
            isExpired={expired}
            nights={nights}
            rooms={rooms}
            detailHref={detailHref}
            nonRefundableBlocked={nonRefundableBlocked}
            stay={stay}
            searchToken={searchToken}
            showProvider={showProvider}
            testAccountCodes={testAccountCodes}
          />
        ) : null}
      </div>
    </article>
  );
}

/**
 * Las habitaciones desplegadas de una tarjeta, por tipo (hasta `CARD_ROOM_TYPES`; el resto, en la
 * ficha), cada plan con su «Reservar»: se va al checkout desde el listado, con las mismas
 * compuertas que en la ficha. Las fotos, el tamaño y la descripción de cada tipo (TBO-07) se
 * piden recién al desplegarla: este componente sólo se monta abierto. El Search del listado no
 * trae las políticas por tramos (D-TBO-19 A); el PreBook del checkout da las finales antes de
 * cargar los huéspedes, y la nota de arriba lo dice.
 */
export function HotelResultRates({
  item,
  isExpired,
  nights,
  rooms,
  detailHref,
  nonRefundableBlocked = false,
  stay,
  searchToken,
  showProvider,
  testAccountCodes,
}: {
  item: FilteredHotel;
  isExpired: (rate: ResultRate) => boolean;
  nights?: number;
  rooms?: number;
  /** La ficha, donde están todos los tipos de habitación; sin ella, se despliegan acá. */
  detailHref?: HotelDetailLink;
  nonRefundableBlocked?: boolean;
  stay: HotelStay | undefined;
  searchToken: string | undefined;
  showProvider: boolean;
  testAccountCodes?: ReadonlySet<string>;
}) {
  const [allTypes, setAllTypes] = useState(false);
  const listId = useId();
  const { offer } = item.hotel;
  const hotelName = offer.name ?? `Hotel ${offer.hotelId}`;
  const hotelKey = useMemo(() => encodeHotelKey(hotelRefsOf(offer)), [offer]);
  // Sin `factsFor`: el listado no sabe con qué nombre conoce al hotel cada proveedor de una tarjeta
  // agrupada (RF-34), así que la reserva lleva el nombre y la dirección de la tarjeta.
  const { canBook, book } = useBookRate({
    hotelKey,
    searchToken,
    stay,
    showProvider,
    shownFacts: {
      ...(offer.name ? { name: offer.name } : {}),
      ...(offer.address ? { address: offer.address } : {}),
    },
  });
  const unavailableForAgency = (rate: ResultRate) =>
    nonRefundableBlocked && !rate.refund.refundable;
  // La nota habla de lo que pasa al reservar: sin ninguna tarifa que se pueda reservar, sobra.
  const anyBookable = item.rates.some((rate) => canBook(rate.row) && !unavailableForAgency(rate));
  const groups = roomTypeGroups(item.rates, isExpired);
  const hiddenTypes = groups.length - CARD_ROOM_TYPES;
  const roomContent = useRoomContent(hotelKey);

  return (
    <>
      {anyBookable ? (
        <p className="flex items-start gap-1.5 border-b border-[var(--color-border)] px-4 py-2 text-[11px] text-[var(--color-fg-muted)]">
          <Info aria-hidden="true" className="mt-px size-3 shrink-0" />
          Las condiciones de cancelación exactas y el precio final se confirman al revisar la
          tarifa, antes de cargar los huéspedes.
        </p>
      ) : null}
      <div id={listId}>
        <RoomTypeList
          groups={groups}
          nights={nights}
          roomsCount={rooms}
          variant="card"
          maxGroups={allTypes ? undefined : CARD_ROOM_TYPES}
          isExpired={isExpired}
          isUnavailable={unavailableForAgency}
          testAccountCodes={testAccountCodes}
          roomContent={(group) => groupRoomContent(group, roomContent)}
          planAction={(rate) =>
            unavailableForAgency(rate) ? null : (
              <RateBookAction
                row={rate.row}
                bookable={canBook(rate.row)}
                expired={isExpired(rate)}
                unavailableForAgency={false}
                onBook={() => book(rate.row)}
                hotelName={hotelName}
              />
            )
          }
        />
      </div>
      {hiddenTypes > 0 ? (
        <div className="border-t border-[var(--color-border)] px-4 py-3">
          {detailHref ? (
            <Link
              href={detailHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded text-xs font-medium text-[var(--color-fg)] underline decoration-[var(--color-border-strong)] underline-offset-4 hover:decoration-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
            >
              Ver los {groups.length} tipos de habitación en la ficha
              <ExternalLink aria-hidden="true" className="size-3.5 shrink-0" />
              <span className="sr-only"> de {hotelName} (se abre en otra pestaña)</span>
            </Link>
          ) : (
            <button
              type="button"
              onClick={() => setAllTypes((all) => !all)}
              aria-expanded={allTypes}
              aria-controls={listId}
              className="inline-flex items-center gap-1 rounded text-xs font-medium text-[var(--color-fg)] underline decoration-[var(--color-border-strong)] underline-offset-4 hover:decoration-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
            >
              {allTypes ? 'Ver menos tipos' : 'Ver todos los tipos'}
              <ChevronDown
                aria-hidden="true"
                className={cn('size-3.5 transition-transform', allTypes && 'rotate-180')}
              />
              <span className="sr-only"> de habitación de {hotelName}</span>
            </button>
          )}
        </div>
      ) : null}
      {item.hiddenRates > 0 ? (
        <p className="border-t border-[var(--color-border)] bg-[var(--color-surface-muted)] px-4 py-2 text-[11px] text-[var(--color-fg-muted)]">
          {item.hiddenRates === 1
            ? '1 tarifa más de este hotel no cumple los filtros.'
            : `${item.hiddenRates} tarifas más de este hotel no cumplen los filtros.`}
        </p>
      ) : null}
    </>
  );
}

export interface MealSealInfo {
  readonly label: string;
  readonly board: string;
  /** La comida va en la tarifa del precio, o sólo en una más cara del mismo hotel. */
  readonly included: boolean;
}

/**
 * El sello de comidas sobre la foto. Como las OTAs grandes ponen sobre la imagen lo que decide la
 * elección (la «Favorita» de Airbnb, «VIP Access» de Expedia), acá va la comida: lo primero que
 * pregunta el cliente y lo que se ve sin leer la tarjeta. Sólo si hay comida: «Solo alojamiento»
 * no se anuncia.
 */
/** El régimen en el sello, por su nombre: «Media pensión» dice más que «Comidas incluidas». */
const INCLUDED_LABEL: Readonly<Record<string, string>> = {
  BB: 'Desayuno incluido',
  HB: 'Media pensión',
  FB: 'Pensión completa',
  AI: 'Todo incluido',
};
const AVAILABLE_LABEL: Readonly<Record<string, string>> = {
  BB: 'Desayuno disponible',
  HB: 'Media pensión disponible',
  FB: 'Pensión completa disponible',
  AI: 'Todo incluido disponible',
};

export function mealSeal(
  headlineBoard: string | undefined,
  mealFromBoard: string | undefined,
): MealSealInfo | undefined {
  if (headlineBoard !== undefined && headlineBoard !== 'RO') {
    return {
      label: INCLUDED_LABEL[headlineBoard] ?? 'Comidas incluidas',
      board: headlineBoard,
      included: true,
    };
  }
  if (mealFromBoard !== undefined && mealFromBoard !== 'RO') {
    return {
      label: AVAILABLE_LABEL[mealFromBoard] ?? 'Comidas disponibles',
      board: mealFromBoard,
      included: false,
    };
  }
  return undefined;
}

function MealSeal({ seal }: { seal: MealSealInfo | undefined }) {
  if (seal === undefined) return null;
  const Icon = seal.board === 'BB' ? Coffee : UtensilsCrossed;
  return (
    // Píldora clara sobre la foto (texto oscuro: AA sobre cualquier imagen); el verde va en el disco
    // del ícono, lleno si la comida está en el precio y suave si sólo existe en otra tarifa.
    <span className="absolute bottom-2 left-2 inline-flex max-w-[calc(100%-1rem)] items-center gap-1.5 rounded-full bg-[var(--color-surface)]/95 py-1 pl-1 pr-2.5 text-xs font-semibold text-[var(--color-fg)] shadow-[var(--shadow-sm)] ring-1 ring-black/5 backdrop-blur-sm">
      <span
        aria-hidden="true"
        className={cn(
          'grid size-5 shrink-0 place-items-center rounded-full',
          seal.included
            ? 'bg-[var(--color-success)] text-white'
            : 'bg-[var(--color-success)]/15 text-[var(--color-success)]',
        )}
      >
        <Icon className="size-3" />
      </span>
      <span className="truncate">{seal.label}</span>
    </span>
  );
}

/** Cómo se nombra la tarifa con comidas más barata del hotel en la etiqueta «… desde». */
export function mealFromLabel(board: string): string {
  if (board === 'AI') return 'Todo incluido';
  if (board === 'BB') return 'Con desayuno';
  return 'Con comidas';
}

/** La dirección sin el rótulo que algunos proveedores le anteponen («Dir:», «Dirección:»). */
export function cleanAddress(address: string): string {
  return (
    address.replace(/^\s*(dir(ecci[oó]n)?|address|endere[cç]o)\s*[.:]\s*/i, '').trim() || address
  );
}

/** El tipo de alojamiento si dice algo más que «hotel» (resort, apartamento, hostal…). */
export function hotelTypeLabel(type: string | undefined): string | undefined {
  const t = type?.trim();
  if (!t || t.toLowerCase() === 'hotel' || t.toLowerCase() === 'hotels') return undefined;
  return t.charAt(0).toUpperCase() + t.slice(1).toLowerCase();
}

const BONE = 'animate-pulse rounded bg-[var(--color-surface-muted)]';

/**
 * La silueta de la tarjeta mientras llega la búsqueda. Copia su caja —foto, nombre y zona,
 * etiquetas, precio con el botón— para que al llegar los hoteles la lista no salte. Si la tarjeta
 * cambia de forma, esto cambia con ella.
 */
export function HotelResultSkeleton() {
  return (
    <div
      aria-hidden="true"
      className="@container overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] shadow-[var(--shadow-xs)]"
    >
      <div className="flex flex-col @lg:flex-row">
        <div className={cn(PHOTO_BOX, 'animate-pulse bg-[var(--color-surface-muted)]')} />
        <div className="flex min-w-0 flex-1 flex-col gap-3 p-4 @2xl:flex-row @2xl:justify-between @2xl:gap-5">
          <div className="min-w-0 flex-1 space-y-2.5">
            <div className={cn(BONE, 'h-4 w-3/5')} />
            <div className={cn(BONE, 'h-3 w-20')} />
            <div className={cn(BONE, 'h-3 w-2/5')} />
            <div className="flex flex-wrap gap-1.5">
              <div className={cn(BONE, 'h-5 w-20 rounded-md')} />
              <div className={cn(BONE, 'h-5 w-28 rounded-md')} />
            </div>
          </div>
          <div className="flex shrink-0 flex-col gap-2 border-t border-[var(--color-border)] pt-3 @2xl:w-56 @2xl:border-l @2xl:border-t-0 @2xl:pl-5 @2xl:pt-0">
            <div className={cn(BONE, 'h-6 w-28 @2xl:ml-auto')} />
            <div className={cn(BONE, 'h-3 w-20 @2xl:ml-auto')} />
            <div className={cn(BONE, 'h-3 w-36 @2xl:ml-auto')} />
            <div className={cn(BONE, 'mt-1 h-10 w-full rounded-lg')} />
            <div className={cn(BONE, 'h-9 w-full rounded-lg')} />
          </div>
        </div>
      </div>
    </div>
  );
}
