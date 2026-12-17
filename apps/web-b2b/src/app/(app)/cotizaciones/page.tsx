'use client';

import { flightDate, flightTime, formatMoney } from '../../../lib/flight-format';
import { AlertTriangle, FileText, Plane, TriangleAlert } from 'lucide-react';
import Link from 'next/link';
import { useActionState, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { useRouter } from 'next/navigation';
import { advancesFocus, type AirportChangeReason } from '../../../components/ui/airport-combobox';
import { Button } from '../../../components/ui/button';
import type { LocationKind } from '../../../lib/airport-cities';
import {
  DateRangePicker,
  todayIso,
  type DateRange,
} from '../../../components/ui/date-range-picker';
import { SearchButtonLabel, SearchLoading } from '../../../components/ui/search-loading';
import {
  priceCalendarAction,
  searchFlightsAction,
  searchMoreFaresAction,
  type PriceCalendarDay,
  type Offer,
  type ProviderOutcome,
  type SearchResult,
} from './actions';
import { createQuotationAction } from './quotation-actions';
import { cn } from '../../../lib/cn';
import { FlightRow, type FlightGroup } from './_components/flight-row';
import {
  applyFlightFilters,
  EMPTY_FILTERS,
  FlightFilters,
  MobileFilters,
  type FlightFilterState,
} from './_components/flight-filters';
import { activeFilterCount, bestScores } from './_components/flight-filter-model';
import { groupByLeg, isRoundTripResult } from './_components/leg-selection';
import { PaxField } from './_components/pax-field';
import { ResultsHeader } from './_components/results-header';
import { RoundTripFlow } from './_components/round-trip-flow';
import { RouteField } from './_components/route-field';
import {
  completeChildAges,
  DEFAULT_CABIN,
  DEFAULT_PAX,
  initialLegs,
  returnDateForMode,
  searchEcho,
  validateSearch,
  type MultiCityLeg,
  type PaxCounts,
  type SearchDraft,
  type SearchField,
  type SearchProblem,
  type SearchTripMode,
} from './_components/search-form-model';
import { legFieldId, MultiCityFields } from './_components/multi-city-fields';
import { CabinSelect, TripModeSwitch } from './_components/search-options';
import { BaggageFilterNotice, BaggageToggle } from './_components/baggage-options';
import {
  baggageWantedLabel,
  filterOffersByBaggage,
  NO_BAGGAGE_WANTED,
  wantsBaggage,
  type BaggageFilterResult,
  type BaggageWanted,
} from './_components/baggage-search-filter';
import { SkeletonFlightRow } from './_components/skeleton-flight-row';
import { SearchSummary } from './_components/search-summary';
import { faresToMerge, mergeOffers, singleCarrier } from './_components/more-fares';
import { PriceCalendar } from './_components/price-calendar';
import type { SortKey } from './_components/sort-toggle';
import {
  findHighlights,
  groupCurrency,
  groupDuration,
  groupPrice,
  highlightTags,
  mainCurrency,
  preferSaleCurrency,
} from './_components/result-highlights';
import type { SortHighlights } from './_components/results-header';

const initialState: SearchResult = {
  ok: true,
  offers: [],
  providers: [],
  showProviderInResults: false,
};

/** Ids estables: son la forma de llevar el foco al campo que falta cuando la búsqueda no sale. */
const FIELD_ID: Readonly<Record<SearchField, string>> = {
  origin: 'search-origin',
  destination: 'search-destination',
  dates: 'search-dates',
  pax: 'search-pax',
  legs: 'search-leg-0-origin',
};
const PAX_ID = FIELD_ID.pax;

/** Qué proveedores devolvieron tarifas inventadas en esta búsqueda. */
type SimulatedProviders =
  | { readonly kind: 'all' }
  | { readonly kind: 'codes'; readonly codes: ReadonlySet<string> };

/**
 * Si el sobre no trae `providers[]` —un API anterior al fan-out— se cae al flag global con
 * su semántica vieja: `true` = TODO el resultado es falso. Nunca al revés: la ausencia del
 * parte de daños no se puede leer como "ninguna tarifa es simulada", que es justo el error
 * que dejaría a un vendedor pasándole precios inventados a un cliente.
 */
function simulatedProviders(result: SearchResult): SimulatedProviders {
  if (result.providers.length === 0) {
    return result.simulated === true ? { kind: 'all' } : { kind: 'codes', codes: new Set() };
  }
  return {
    kind: 'codes',
    codes: new Set(result.providers.filter((p) => p.simulated).map((p) => p.code)),
  };
}

function isSimulatedOffer(offer: Offer, simulated: SimulatedProviders): boolean {
  return simulated.kind === 'all' || simulated.codes.has(offer.provider.name);
}

/**
 * El botón que manda.
 *
 * Es el elemento con más peso de la pantalla —alto de talón, ancho propio, el único relleno
 * con el color de marca— porque es el único que hace avanzar la venta. Todo lo demás en esta
 * pantalla es preparar este clic.
 */
function SubmitButton() {
  const { pending } = useFormStatus();
  return (
    // `aria-disabled` y no `disabled`, como en hoteles y autos: el foco no se cae al `body`
    // durante la espera y el «Buscando…» se lee entero. El clic (y el Enter de un campo, que
    // llega como clic a este botón) no envía otra búsqueda encima de la que corre.
    <Button
      type="submit"
      aria-disabled={pending || undefined}
      onClick={(event) => {
        if (pending) event.preventDefault();
      }}
      className="h-14 w-full gap-2 rounded-xl px-7 text-[15px] font-semibold shadow-[var(--shadow-sm)] transition-all duration-200 hover:shadow-[var(--shadow-md)] active:scale-[0.99] aria-disabled:cursor-progress aria-disabled:active:scale-100 motion-reduce:transform-none xl:w-auto"
    >
      <SearchButtonLabel searching={pending}>Buscar</SearchButtonLabel>
    </Button>
  );
}

function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

function groupOffersByFlight(offers: Offer[]): FlightGroup[] {
  const groups = new Map<string, Offer[]>();

  for (const offer of offers) {
    if (!offer.itineraries?.length) continue;
    const key = offer.itineraries
      .map((it) =>
        it.segments.map((s) => `${s.carrier}${s.flightNumber}-${s.departureAt}`).join('|'),
      )
      .join('//');
    const existing = groups.get(key);
    if (existing) existing.push(offer);
    else groups.set(key, [offer]);
  }

  return Array.from(groups.entries()).map(([key, groupOffers]) => ({
    key,
    offers: groupOffers.sort((a, b) => a.total.amountMinor - b.total.amountMinor),
  }));
}

/**
 * Ordena por precio de VENTA y por duración del viaje entero (o de un tramo, si la lista elige
 * por trayecto): los mismos números que pintan la tarjeta y las tarjetas de orden.
 */
function sortGroups(
  groups: FlightGroup[],
  sort: SortKey,
  leg?: number,
  preferred?: string,
): FlightGroup[] {
  const sorted = [...groups];
  const currency = mainCurrency(groups, preferred);
  // «Mejor» se decide con un puntaje por vuelo, no comparando pares: un comparador que no es
  // transitivo deja el orden librado al algoritmo de `sort`.
  const scores = sort === 'best' ? bestScores(groups, leg) : undefined;
  sorted.sort((a, b) => {
    // Precios en otra moneda no se comparan con los de la principal: van detrás.
    if (sort === 'price' || sort === 'best') {
      const offA = groupCurrency(a) === currency ? 0 : 1;
      const offB = groupCurrency(b) === currency ? 0 : 1;
      if (offA !== offB) return offA - offB;
    }
    const priceA = groupPrice(a);
    const priceB = groupPrice(b);
    switch (sort) {
      case 'price':
        return priceA - priceB;
      case 'duration':
        return groupDuration(a, leg) - groupDuration(b, leg);
      case 'departure': {
        const depA = a.offers[0]?.itineraries?.[leg ?? 0]?.segments[0]?.departureAt ?? '';
        const depB = b.offers[0]?.itineraries?.[leg ?? 0]?.segments[0]?.departureAt ?? '';
        return depA.localeCompare(depB);
      }
      case 'best':
        return (scores?.get(a) ?? 0) - (scores?.get(b) ?? 0) || priceA - priceB;
      default:
        return 0;
    }
  });
  return sorted;
}

/** Un tramo de un multidestino tal como se buscó. */
type SearchedLeg = NonNullable<QuoteCriteria['legs']>[number];

/** ¿Algún tramo sale de una ciudad distinta a donde llegó el anterior? (tramo abierto) */
function isOpenJaw(legs: readonly SearchedLeg[]): boolean {
  return legs.some((leg, i) => i > 0 && leg.origin !== legs[i - 1]!.destination);
}

type QuoteCriteria = Omit<Parameters<typeof createQuotationAction>[1], 'currency'>;

export default function CotizacionesPage() {
  const router = useRouter();
  // El estado anterior NO viaja al servidor. Con `useActionState(searchFlightsAction, …)` React
  // manda el estado previo como primer argumento del server action, o sea TODOS los resultados de la
  // búsqueda anterior; con varias tarifas por vuelo y lo que incluye cada una ya pasaban de 1 MB y la
  // siguiente búsqueda moría con 413 («Algo salió mal»). El action no lo usa: va el inicial.
  const [result, formAction] = useActionState(
    (_previous: SearchResult, formData: FormData) => searchFlightsAction(initialState, formData),
    initialState,
  );
  const today = useMemo(() => todayIso(), []);
  const [hasSearched, setHasSearched] = useState(false);
  const [sort, setSort] = useState<SortKey>('best');
  const [filters, setFilters] = useState<FlightFilterState>(EMPTY_FILTERS);
  /**
   * «Con equipaje de mano / de bodega», del formulario. Es la ÚNICA fuente del equipaje: las casillas
   * del panel lateral escriben aquí, así formulario, panel y aviso no se contradicen. No se borra con
   * una búsqueda nueva, que es para lo que se eligió en el formulario.
   */
  const [baggage, setBaggage] = useState<BaggageWanted>(NO_BAGGAGE_WANTED);
  const resultsRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const [tripMode, setTripMode] = useState<SearchTripMode>('roundtrip');
  /** Los tramos del multidestino; vacío mientras no se elija ese modo. */
  const [legs, setLegs] = useState<MultiCityLeg[]>([]);
  const [departureDate, setDepartureDate] = useState('');
  const [returnDate, setReturnDate] = useState('');
  const [originCode, setOriginCode] = useState('');
  const [destinationCode, setDestinationCode] = useState('');
  const [originKind, setOriginKind] = useState<LocationKind | undefined>(undefined);
  const [destinationKind, setDestinationKind] = useState<LocationKind | undefined>(undefined);
  const [pax, setPax] = useState<PaxCounts>(DEFAULT_PAX);
  const [cabin, setCabin] = useState(DEFAULT_CABIN);
  const [problem, setProblem] = useState<SearchProblem | null>(null);
  const [quoteError, setQuoteError] = useState('');
  /** Qué se está buscando, congelado al enviar: si el usuario sigue tocando, el eco no miente. */
  const [echo, setEcho] = useState('');
  /** El aeropuerto de destino, para la escena de la espera (en multidestino, el del último tramo). */
  const [echoDestination, setEchoDestination] = useState('');
  /**
   * Los criterios de la búsqueda que PRODUJO los resultados, congelados al enviar. La cotización
   * se guardaba con lo que el formulario tuviera al pulsar «Cotizar»: cambiar los pasajeros
   * después de buscar dejaba una cotización de 2 adultos con precio de 1, y así se reservaba.
   */
  const [searched, setSearched] = useState<QuoteCriteria | null>(null);
  /** Con resultados en pantalla el formulario se pliega a una línea; «Modificar» lo abre. */
  const [collapsed, setCollapsed] = useState(false);

  const draft = useMemo<SearchDraft>(
    () => ({
      origin: originCode,
      destination: destinationCode,
      departureDate,
      returnDate,
      mode: tripMode,
      pax,
      ...(tripMode === 'multicity' ? { legs } : {}),
    }),
    [originCode, destinationCode, departureDate, returnDate, tripMode, pax, legs],
  );

  function handleSwap() {
    setOriginCode(destinationCode);
    setDestinationCode(originCode);
    setOriginKind(destinationKind);
    setDestinationKind(originKind);
    setProblem(null);
  }

  function handleTripMode(mode: SearchTripMode) {
    setTripMode(mode);
    // Al entrar a multidestino, el primer tramo es lo que ya estaba escrito.
    if (mode === 'multicity' && legs.length === 0) {
      setLegs(
        initialLegs({
          origin: originCode,
          ...(originKind ? { originKind } : {}),
          destination: destinationCode,
          ...(destinationKind ? { destinationKind } : {}),
          departureDate,
        }),
      );
    }
    setReturnDate((current) => returnDateForMode(current, mode === 'multicity' ? 'oneway' : mode));
    setProblem(null);
  }

  function handleDates(range: DateRange) {
    setDepartureDate(range.start ?? '');
    setReturnDate(range.end ?? '');
    setProblem(null);
  }

  /**
   * Lleva el foco al campo indicado, en el acto.
   *
   * Sólo se llama tras una elección inequívoca —elegir un aeropuerto de la lista, o pulsar
   * Buscar con un campo mal— nunca mientras alguien escribe. Ese era el bug: `onChange` llega
   * en cada letra y el salto caía en la tercera, con el usuario a medio escribir el código.
   */
  function focusField(id: string) {
    document.getElementById(id)?.focus();
  }

  function handleOriginChange(code: string, reason: AirportChangeReason, kind?: LocationKind) {
    setOriginCode(code);
    setOriginKind(kind);
    setProblem(null);
    if (advancesFocus(reason)) focusField(FIELD_ID.destination);
  }

  function handleDestinationChange(code: string, reason: AirportChangeReason, kind?: LocationKind) {
    setDestinationCode(code);
    setDestinationKind(kind);
    setProblem(null);
    // El siguiente paso es el disparador de fechas, que NO se abre al recibir el foco: quien
    // llega ahí decide si abre el calendario o sigue con Tab.
    if (advancesFocus(reason)) focusField(FIELD_ID.dates);
  }

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    setQuoteError('');

    /*
      Los campos del control de fechas y de pasajeros son OCULTOS, y un input oculto no
      participa de la validación nativa del navegador: el `required` que antes frenaba el
      envío ya no existe. Este guardia es el único que queda antes del server action.
    */
    const found = validateSearch(draft, today);
    if (found) {
      e.preventDefault();
      setProblem(found);
      focusField(
        found.field === 'legs' && found.legIndex !== undefined && found.part
          ? legFieldId(found.legIndex, found.part)
          : FIELD_ID[found.field],
      );
      return;
    }

    setProblem(null);
    setEcho(searchEcho(draft));
    setEchoDestination(
      (draft.mode === 'multicity' && draft.legs?.length
        ? draft.legs[draft.legs.length - 1]?.destination
        : draft.destination) ?? '',
    );
    // Multidestino: el primer tramo va también en origin/destination/departureDate, como pide el
    // criterio del API, y todos en `legs`.
    const firstLeg = tripMode === 'multicity' ? legs[0] : undefined;
    setSearched({
      origin: firstLeg ? firstLeg.origin : originCode,
      destination: firstLeg ? firstLeg.destination : destinationCode,
      ...(firstLeg
        ? {
            ...(firstLeg.originKind ? { originKind: firstLeg.originKind } : {}),
            ...(firstLeg.destinationKind ? { destinationKind: firstLeg.destinationKind } : {}),
          }
        : {
            ...(originKind ? { originKind } : {}),
            ...(destinationKind ? { destinationKind } : {}),
          }),
      departureDate: firstLeg ? firstLeg.date : departureDate,
      ...(tripMode === 'roundtrip' && returnDate ? { returnDate } : {}),
      ...(firstLeg
        ? {
            legs: legs.map((leg) => ({
              origin: leg.origin,
              destination: leg.destination,
              ...(leg.originKind ? { originKind: leg.originKind } : {}),
              ...(leg.destinationKind ? { destinationKind: leg.destinationKind } : {}),
              departureDate: leg.date,
            })),
          }
        : {}),
      tripType: tripMode,
      paxCount: {
        adults: pax.adults,
        children: pax.children,
        infants: pax.infants,
        // `validateSearch` ya exigió todas las edades: aquí `completeChildAges` no es null.
        ...(pax.children > 0 ? { childAges: completeChildAges(pax) ?? [] } : {}),
        ...((pax.infantsWithSeat ?? 0) > 0 ? { infantsWithSeat: pax.infantsWithSeat } : {}),
      },
      cabin,
    });
    setHasSearched(true);
    setCollapsed(true);
    setCalendar(null);
    // El loader y los resultados aparecen debajo del formulario, fuera del viewport.
    setTimeout(
      () => resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
      60,
    );
  }

  const handleQuote = useCallback(
    async (offer: Offer) => {
      if (searched === null) {
        setQuoteError('Vuelve a buscar antes de elegir un vuelo.');
        throw new Error('sin búsqueda');
      }
      const res = await createQuotationAction(offer, {
        ...searched,
        currency: offer.total.currency,
      });
      if (res.ok && res.quotationId) {
        router.push(`/cotizaciones/${res.quotationId}`);
      } else {
        setQuoteError(
          res.error || 'No se pudo abrir la reserva de este vuelo. Inténtalo de nuevo.',
        );
        // El botón del vuelo no se queda en «Abriendo reserva…»: se puede volver a elegir.
        throw new Error('no se creó la cotización');
      }
    },
    [searched, router],
  );

  // Los grupos sin filtrar alimentan las OPCIONES de filtro (aerolineas, precio maximo):
  // derivarlas de la lista ya filtrada haria desaparecer las opciones al usarlas.
  // Ida y vuelta se elige por trayecto (docs/sabre/15 §5): la lista del paso 1 son vuelos de IDA,
  // cada uno con sus tarifas de ida. Solo ida sigue agrupando por itinerario completo.
  /**
   * Las tarifas que se pidieron al abrir un vuelo (docs/platform/18). Se suman a las de la búsqueda
   * y se olvidan con la búsqueda siguiente.
   */
  const [extraOffers, setExtraOffers] = useState<Offer[]>([]);
  // Turno de la búsqueda: una respuesta de «más tarifas» de la búsqueda anterior no se suma aquí.
  const moreFaresTurn = useRef(0);
  useEffect(() => {
    moreFaresTurn.current += 1;
    setExtraOffers([]);
  }, [result.offers]);
  const allOffers = useMemo(() => mergeOffers(result.offers, extraOffers), [result, extraOffers]);
  // Las tarifas sin el equipaje pedido se van ANTES de agrupar: así se van también de la tarjeta
  // del vuelo y de las vueltas de ida y vuelta, no sólo de la lista.
  const baggageResult = useMemo(
    () => filterOffersByBaggage(allOffers, baggage),
    [allOffers, baggage],
  );
  const offers = baggageResult.offers;
  const effectiveFilters = useMemo<FlightFilterState>(
    () => ({ ...filters, baggage: { carryOn: baggage.carryOn, checked: baggage.checked } }),
    [filters, baggage],
  );
  const handleFiltersChange = useCallback((next: FlightFilterState) => {
    setBaggage({ carryOn: next.baggage.carryOn, checked: next.baggage.checked });
    setFilters({ ...next, baggage: EMPTY_FILTERS.baggage });
  }, []);

  const handleMoreFares = useCallback(
    async (group: FlightGroup, leg: number): Promise<'ok' | 'error'> => {
      const carrier = singleCarrier(group.offers[0]);
      if (searched === null) return 'error';
      // Interline: no se puede escalar con honestidad; se queda con lo de la búsqueda.
      if (carrier === null) return 'ok';
      const turn = moreFaresTurn.current;
      const res = await searchMoreFaresAction({
        known: group.offers,
        carrier,
        leg,
        criteria: searched,
      });
      if (turn !== moreFaresTurn.current) return 'ok';
      if (!res.ok) return 'error';
      const fresh = faresToMerge(res.offers, turn, moreFaresTurn.current);
      if (fresh.length > 0) setExtraOffers((prev) => mergeOffers(prev, fresh));
      return 'ok';
    },
    [searched],
  );

  const roundTrip = searched?.returnDate !== undefined && isRoundTripResult(result.offers);
  const allGroups = useMemo(
    () =>
      sortGroups(
        preferSaleCurrency(
          roundTrip ? groupByLeg(offers, 0) : groupOffersByFlight(offers),
          result.saleCurrency,
        ),
        sort,
        roundTrip ? 0 : undefined,
        result.saleCurrency,
      ),
    [offers, sort, roundTrip, result.saleCurrency],
  );
  const flightGroups = useMemo(
    () =>
      applyFlightFilters(
        allGroups,
        effectiveFilters,
        roundTrip ? 0 : undefined,
        result.saleCurrency,
      ),
    [allGroups, effectiveFilters, roundTrip, result.saleCurrency],
  );

  /**
   * Calendario de precios ±3 días (docs/platform/18): se pide al llegar los resultados y sale de lo
   * que la agencia ya buscó, sin llamar al proveedor. No hay para multidestino.
   */
  const [calendar, setCalendar] = useState<{ days: PriceCalendarDay[]; currency: string } | null>(
    null,
  );
  useEffect(() => {
    setCalendar(null);
    if (searched === null || searched.legs || result.offers.length === 0) return;
    let vigente = true;
    void priceCalendarAction(searched).then((res) => {
      if (vigente && res.ok && res.currency)
        setCalendar({ days: res.days, currency: res.currency });
    });
    return () => {
      vigente = false;
    };
    // Sólo con resultados nuevos: `searched` cambia en el mismo envío.
  }, [result.offers]);

  const currentMinPrice = useMemo(() => {
    const currency = mainCurrency(allGroups, result.saleCurrency);
    const prices = allGroups.filter((g) => groupCurrency(g) === currency).map(groupPrice);
    return prices.length > 0 ? Math.min(...prices) : null;
  }, [allGroups, result.saleCurrency]);

  /** Elegir otro día del calendario: la misma búsqueda corrida a esa fecha (la vuelta también). */
  function pickCalendarDate(date: string) {
    if (searched === null) return;
    const shift = (iso: string, days: number) =>
      new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
    const delta = Math.round(
      (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${searched.departureDate}T00:00:00Z`)) /
        86_400_000,
    );
    setDepartureDate(date);
    if (searched.returnDate) setReturnDate(shift(searched.returnDate, delta));
    // Los campos ocultos del formulario toman las fechas nuevas en el próximo render.
    setTimeout(() => formRef.current?.requestSubmit(), 60);
  }

  /**
   * Un tramo de un multidestino buscado SOLO, como solo ida: la salida cuando la combinación no se
   * vende en un tiquete (tramo abierto: el segundo sale de otra ciudad que donde llegó el primero).
   */
  function searchLegAlone(leg: SearchedLeg) {
    setTripMode('oneway');
    setOriginCode(leg.origin);
    setDestinationCode(leg.destination);
    setOriginKind(leg.originKind);
    setDestinationKind(leg.destinationKind);
    setDepartureDate(leg.departureDate);
    setReturnDate('');
    setTimeout(() => formRef.current?.requestSubmit(), 60);
  }

  const calendarNode =
    calendar && searched ? (
      <PriceCalendar
        days={calendar.days}
        selected={searched.departureDate}
        currentMinPriceMinor={currentMinPrice}
        currency={calendar.currency}
        today={today}
        formatMoney={formatMoney}
        onPick={pickCalendarDate}
      />
    ) : null;

  useEffect(() => {
    setFilters(EMPTY_FILTERS);
  }, [result.offers]);

  const displayError = problem?.message || quoteError || result.error;

  return (
    <div className="mx-auto max-w-7xl px-5 py-8 lg:px-8">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <span
            aria-hidden="true"
            className="flex size-11 items-center justify-center rounded-xl bg-[var(--color-primary)]/10 text-[var(--color-primary)] ring-1 ring-inset ring-[var(--color-primary)]/15"
          >
            <Plane className="size-5" />
          </span>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--color-fg)]">
              Buscar vuelos
            </h1>
            <p className="mt-0.5 text-sm text-[var(--color-fg-muted)]">
              Tarifas en vivo por conexión directa con los proveedores.
            </p>
          </div>
        </div>
        <Link
          href="/cotizaciones/guardadas"
          className="flex items-center gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-xs font-semibold text-[var(--color-fg-muted)] transition-colors hover:border-[var(--color-border-strong)] hover:text-[var(--color-fg)]"
        >
          <FileText className="size-4 text-[var(--color-fg-subtle)]" />
          Cotizaciones guardadas
        </Link>
      </header>

      <form ref={formRef} action={formAction} onSubmit={handleSubmit}>
        {/* Un solo plano elevado, con el tinte de marca apenas perceptible: separa el formulario
            del fondo sin bordes gruesos ni decoración. */}
        <section className="rounded-2xl border border-[var(--color-border)] bg-[linear-gradient(180deg,var(--color-surface)_0%,color-mix(in_oklab,var(--color-primary)_3%,var(--color-surface))_100%)] p-4 shadow-[var(--shadow-md)] sm:p-6">
          {collapsed && searched ? (
            <SearchSummary
              trip={searched}
              onEdit={() => {
                setCollapsed(false);
                setTimeout(
                  () =>
                    focusField(
                      tripMode === 'multicity' ? legFieldId(0, 'origin') : FIELD_ID.origin,
                    ),
                  30,
                );
              }}
            />
          ) : null}
          {/* Plegado se oculta, no se desmonta: los campos guardan lo escrito y siguen en el form. */}
          <div hidden={collapsed && searched !== null}>
            {/* Ajustes: se tocan pocas veces, muestran su valor y se cambian en un clic. */}
            <div className="mb-3 flex flex-wrap items-center gap-x-1 gap-y-1">
              <TripModeSwitch value={tripMode} onChange={handleTripMode} />
              <span
                aria-hidden="true"
                className="mx-1 hidden h-4 w-px bg-[var(--color-border-strong)] sm:block"
              />
              <CabinSelect value={cabin} onChange={setCabin} />
              <span
                aria-hidden="true"
                className="mx-1 hidden h-4 w-px bg-[var(--color-border-strong)] sm:block"
              />
              <BaggageToggle value={baggage} onChange={setBaggage} />
            </div>

            {/*
            La franja. Cuatro piezas del mismo alto y el mismo idioma —etiqueta chica arriba,
            valor grande abajo— en el orden en que se dicta un viaje por teléfono: de dónde a
            dónde, cuándo, cuántos. En móvil se apilan; el botón queda último y a lo ancho.
          */}
            {tripMode === 'multicity' ? (
              // Multidestino: una fila por tramo, y pasajeros y buscar debajo.
              <div className="space-y-3">
                <MultiCityFields
                  legs={legs}
                  onChange={(next) => {
                    setLegs(next);
                    setProblem(null);
                  }}
                  min={today}
                />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
                  <PaxField value={pax} onChange={setPax} triggerId={PAX_ID} />
                  <SubmitButton />
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(0,1.7fr)_minmax(0,1.5fr)_minmax(0,0.9fr)_auto] xl:items-start">
                <div className="sm:col-span-2 xl:col-span-1">
                  <RouteField
                    originCode={originCode}
                    destinationCode={destinationCode}
                    originKind={originKind}
                    destinationKind={destinationKind}
                    onOriginChange={handleOriginChange}
                    onDestinationChange={handleDestinationChange}
                    onSwap={handleSwap}
                    originInputId={FIELD_ID.origin}
                    destinationInputId={FIELD_ID.destination}
                    autoFocus
                  />
                </div>

                <DateRangePicker
                  mode={tripMode === 'oneway' ? 'oneway' : 'roundtrip'}
                  value={{ start: departureDate || null, end: returnDate || null }}
                  onChange={handleDates}
                  min={today}
                  triggerId={FIELD_ID.dates}
                />

                <PaxField value={pax} onChange={setPax} triggerId={PAX_ID} />

                <div className="sm:col-span-2 xl:col-span-1">
                  <SubmitButton />
                </div>
              </div>
            )}
          </div>
          {displayError ? (
            <p
              role="alert"
              className="mt-3 flex items-start gap-2 text-sm font-medium text-[var(--color-danger)]"
            >
              <TriangleAlert className="mt-0.5 size-4 shrink-0" />
              {displayError}
            </p>
          ) : null}
        </section>

        <div ref={resultsRef} className="scroll-mt-6">
          <SearchResults
            hasSearched={hasSearched}
            echo={echo}
            echoDestination={echoDestination}
            result={result}
            allGroups={allGroups}
            flightGroups={flightGroups}
            filters={effectiveFilters}
            onFiltersChange={handleFiltersChange}
            baggage={baggage}
            baggageResult={baggageResult}
            onClearBaggage={() => setBaggage(NO_BAGGAGE_WANTED)}
            sort={sort}
            onSortChange={setSort}
            onQuote={handleQuote}
            onLoadMoreFares={handleMoreFares}
            allOffers={offers}
            calendar={calendarNode}
            searchedLegs={searched?.legs}
            onSearchLegAlone={searchLegAlone}
            roundTrip={roundTrip && searched !== null ? searched : null}
          />
        </div>
      </form>
    </div>
  );
}

/**
 * Degradación parcial: alguien no contestó y la lista está incompleta.
 *
 * Antes esto no se veía en ninguna parte —el fan-out descartaba los fallos— y una búsqueda
 * a la que le faltaba medio catálogo se leía igual que una búsqueda normal, sólo que más
 * corta. El vendedor cotizaba el vuelo caro creyendo que era el único.
 */
function DegradedProvidersNotice({ providers }: { providers: ProviderOutcome[] }) {
  const failed = providers.filter((p) => p.status === 'error');
  if (failed.length === 0) return null;

  return (
    <div
      role="alert"
      className="mb-4 flex items-start gap-2.5 rounded-xl border border-[var(--color-danger)]/35 bg-[var(--color-danger)]/8 px-4 py-3 text-sm text-[var(--color-fg)]"
    >
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-[var(--color-danger)]" />
      <div>
        <strong className="font-semibold">
          Resultados incompletos:{' '}
          {failed.length === 1
            ? 'un proveedor no respondió'
            : `${failed.length} proveedores no respondieron`}
          .
        </strong>{' '}
        Puede haber vuelos y tarifas que no se están mostrando. Vuelve a buscar en unos minutos
        antes de darle un precio al cliente.
        <ul className="mt-1.5 space-y-0.5 text-xs text-[var(--color-fg-muted)]">
          {failed.map((p) => (
            <li key={p.code}>
              <span className="font-medium">{p.code}</span>
              {p.reason ? ` · ${p.reason}` : null}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/**
 * Sin resultados, dice qué proveedores ni se consultaron y por qué (sin cuenta usable o apagados
 * por la plataforma para esta agencia). Sólo en el vacío: con vuelos en pantalla sería ruido, y sin
 * él «Ningún vuelo disponible» parece que no hay vuelos cuando nadie los buscó (BYO-11).
 */
function UnreachedProvidersNote({ providers }: { providers: ProviderOutcome[] }) {
  const unreached = providers.filter(
    (p) =>
      p.reason !== undefined &&
      (p.status === 'unavailable' ||
        (p.status === 'skipped' && p.skipReason === 'platform-disabled')),
  );
  if (unreached.length === 0) return null;
  return (
    <div
      role="status"
      className="mx-auto mt-4 max-w-lg rounded-lg bg-[var(--color-surface-muted)] px-4 py-3 text-left text-xs text-[var(--color-fg-muted)]"
    >
      <p className="font-medium text-[var(--color-fg)]">
        {unreached.length === 1
          ? 'Un proveedor no se consultó:'
          : `${unreached.length} proveedores no se consultaron:`}
      </p>
      <ul className="mt-1 space-y-0.5">
        {unreached.map((p) => (
          <li key={p.code}>
            <span className="font-medium">{p.code}</span> · {p.reason}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Aviso de tarifas simuladas. El detalle por vuelo lo lleva el badge de cada fila; esto
 * dice cuánto del resultado es falso, que es lo que decide si la búsqueda sirve para algo.
 */
function SimulatedFaresNotice({ result }: { result: SearchResult }) {
  const simulated = simulatedProviders(result);
  const total = result.offers.length;
  const fake = result.offers.filter((offer) => isSimulatedOffer(offer, simulated)).length;
  if (fake === 0) return null;

  const todas = fake === total;
  return (
    <div
      role="alert"
      className="mb-4 flex items-start gap-2.5 rounded-xl border border-[var(--color-warning)]/40 bg-[var(--color-warning)]/10 px-4 py-3 text-sm text-[var(--color-fg)]"
    >
      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-[var(--color-warning)]" />
      <span>
        <strong className="font-semibold">
          {todas ? 'Tarifas simuladas.' : 'Algunas tarifas son simuladas.'}
        </strong>{' '}
        {todas
          ? 'Faltan credenciales del proveedor para esta agencia, así que estos precios son de prueba y '
          : `${fake} de ${total} tarifas vienen de un proveedor sin credenciales cargadas: están marcadas y `}
        <strong className="font-semibold">no se le pueden cotizar a un cliente</strong>. Carga las
        credenciales en Mi Red → Credenciales.
      </span>
    </div>
  );
}

function SearchResults({
  hasSearched,
  echo,
  echoDestination,
  result,
  allGroups,
  flightGroups,
  filters,
  onFiltersChange,
  baggage,
  baggageResult,
  onClearBaggage,
  sort,
  onSortChange,
  onQuote,
  onLoadMoreFares,
  allOffers,
  calendar,
  searchedLegs,
  onSearchLegAlone,
  roundTrip,
}: {
  hasSearched: boolean;
  echo: string;
  /** IATA del destino buscado: la escena de la espera muestra su ciudad. */
  echoDestination: string;
  result: SearchResult;
  allGroups: FlightGroup[];
  flightGroups: FlightGroup[];
  filters: FlightFilterState;
  onFiltersChange: (next: FlightFilterState) => void;
  /** El equipaje pedido en el formulario y lo que su filtro dejó fuera. */
  baggage: BaggageWanted;
  baggageResult: BaggageFilterResult;
  onClearBaggage: () => void;
  sort: SortKey;
  onSortChange: (key: SortKey) => void;
  onQuote: (offer: Offer) => Promise<void>;
  onLoadMoreFares: (group: FlightGroup, leg: number) => Promise<'ok' | 'error'>;
  /** Las ofertas de la búsqueda más las tarifas pedidas al abrir vuelos. */
  allOffers: Offer[];
  /** El calendario de precios ±3 días, si hay datos. */
  calendar?: React.ReactNode;
  /** Los tramos de un multidestino buscado (para ofrecer buscarlos por separado si no hay nada). */
  searchedLegs?: readonly SearchedLeg[] | undefined;
  onSearchLegAlone?: (leg: SearchedLeg) => void;
  /** Los criterios de una búsqueda de ida y vuelta: se elige por trayecto. `null` = una sola lista. */
  roundTrip: QuoteCriteria | null;
}) {
  const { pending } = useFormStatus();

  /*
    La espera dice QUÉ se está buscando. Antes había cuatro íconos latiendo —vuelo, hotel,
    traslado, asistencia— que no describían nada de lo que estaba pasando: esta pantalla
    sólo busca vuelos. El eco sirve para algo concreto: quien dictó las fechas de memoria
    las ve escritas, y corta antes si se equivocó de mes. Es la misma espera de hoteles y
    autos (SearchLoading), con la silueta de la fila de vuelos.
  */
  return (
    <>
      <SearchLoading
        active={pending}
        subject="vuelos"
        echo={echo}
        {...(echoDestination ? { destination: { iata: echoDestination } } : {})}
        className="mt-8"
        cardClassName="rounded-xl"
      >
        <div className="space-y-4">
          <SkeletonFlightRow />
          <SkeletonFlightRow />
          <SkeletonFlightRow />
        </div>
      </SearchLoading>
      {pending ? null : (
        <SearchResultsBody
          hasSearched={hasSearched}
          echo={echo}
          echoDestination={echoDestination}
          result={result}
          allGroups={allGroups}
          flightGroups={flightGroups}
          filters={filters}
          onFiltersChange={onFiltersChange}
          baggage={baggage}
          baggageResult={baggageResult}
          onClearBaggage={onClearBaggage}
          sort={sort}
          onSortChange={onSortChange}
          onQuote={onQuote}
          onLoadMoreFares={onLoadMoreFares}
          allOffers={allOffers}
          calendar={calendar}
          searchedLegs={searchedLegs}
          {...(onSearchLegAlone ? { onSearchLegAlone } : {})}
          roundTrip={roundTrip}
        />
      )}
    </>
  );
}

/** Los resultados ya llegados: la lista, los avisos o el vacío. */
function SearchResultsBody({
  hasSearched,
  echo,
  result,
  allGroups,
  flightGroups,
  filters,
  onFiltersChange,
  baggage,
  baggageResult,
  onClearBaggage,
  sort,
  onSortChange,
  onQuote,
  onLoadMoreFares,
  allOffers,
  calendar,
  searchedLegs,
  onSearchLegAlone,
  roundTrip,
}: Parameters<typeof SearchResults>[0]) {
  const simulated = useMemo(() => simulatedProviders(result), [result]);
  const leg = roundTrip !== null ? 0 : undefined;
  const saleCurrency = result.saleCurrency;
  const highlights = useMemo(
    () => findHighlights(flightGroups, leg, saleCurrency),
    [flightGroups, leg, saleCurrency],
  );
  const tags = useMemo(() => highlightTags(flightGroups, highlights), [flightGroups, highlights]);
  const sortHighlights = useMemo<SortHighlights>(() => {
    const priceText = (group: FlightGroup | undefined) => {
      const offer = group?.offers[0];
      return offer ? formatMoney(groupPrice(group), offer.total.currency) : undefined;
    };
    const best = sortGroups(flightGroups, 'best', leg, saleCurrency)[0];
    const out: Record<string, { price: string; detail?: string }> = {};
    const bestPrice = priceText(best);
    if (bestPrice) out['best'] = { price: bestPrice };
    const cheapPrice = priceText(highlights.cheapest);
    if (cheapPrice) out['price'] = { price: cheapPrice };
    const fastPrice = priceText(highlights.fastest);
    if (fastPrice && highlights.fastest) {
      out['duration'] = {
        price: fastPrice,
        detail: formatDuration(groupDuration(highlights.fastest, leg)),
      };
    }
    return out;
  }, [flightGroups, highlights, leg, saleCurrency]);
  // En el paso 2 de ida y vuelta la lista son vueltas: los filtros de la ida no aplican y se ocultan.
  const [step, setStep] = useState<1 | 2>(1);
  const filtersPanel = (
    <FlightFilters
      groups={allGroups}
      {...(saleCurrency ? { saleCurrency } : {})}
      value={filters}
      onChange={onFiltersChange}
      formatMoney={formatMoney}
      formatDuration={formatDuration}
      {...(leg === undefined ? {} : { leg })}
      slotLabel={(slot) => `Tramo ${String(slot + 1)}`}
    />
  );
  const header = (
    <>
      <div className="mb-3">
        <MobileFilters count={activeFilterCount(filters)} resultCount={flightGroups.length}>
          {filtersPanel}
        </MobileFilters>
      </div>
      {calendar}
      <ResultsHeader
        count={flightGroups.length}
        sort={sort}
        onSortChange={onSortChange}
        highlights={sortHighlights}
      />
    </>
  );
  const withSidebar = (body: React.ReactNode, showFilters = true) => (
    <div
      className={cn(
        showFilters && 'lg:grid lg:grid-cols-[15rem_minmax(0,1fr)] lg:items-start lg:gap-6',
      )}
    >
      {showFilters ? (
        <aside className="hidden lg:sticky lg:top-4 lg:block lg:max-h-[calc(100vh-2rem)] lg:overflow-y-auto lg:pr-1">
          {filtersPanel}
        </aside>
      ) : null}
      <div className="min-w-0">{body}</div>
    </div>
  );

  const baggageNotice = (
    <BaggageFilterNotice wanted={baggage} result={baggageResult} onClear={onClearBaggage} />
  );

  const simulatedBadge = (group: FlightGroup) =>
    group.offers.some((offer) => isSimulatedOffer(offer, simulated)) ? (
      <div className="mb-1.5 inline-flex items-center gap-1.5 rounded-full border border-[var(--color-warning)]/40 bg-[var(--color-warning)]/10 px-2.5 py-1 text-[10px] font-bold text-[var(--color-fg)]">
        <AlertTriangle className="size-3 shrink-0 text-[var(--color-warning)]" />
        Tarifa simulada · no cotizable
      </div>
    ) : null;

  if (allGroups.length > 0 && roundTrip !== null) {
    return (
      <section className="animate-fade-in-up mt-8">
        <DegradedProvidersNotice providers={result.providers} />
        <SimulatedFaresNotice result={result} />
        {baggageNotice}
        {withSidebar(
          <RoundTripFlow
            onStepChange={setStep}
            outboundGroups={flightGroups}
            allOffers={allOffers}
            searchKey={result.offers}
            onLoadMoreFares={onLoadMoreFares}
            criteria={roundTrip}
            showProvider={result.showProviderInResults}
            rowNotice={simulatedBadge}
            tagsFor={(group) => tags.get(group.key)}
            formatMoney={formatMoney}
            formatTime={flightTime}
            formatDate={flightDate}
            formatDuration={formatDuration}
            onQuote={onQuote}
            outboundHeader={
              <>
                {header}
                {flightGroups.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[var(--color-border-strong)]/60 bg-[var(--color-surface)] px-6 py-12 text-center">
                    <p className="text-sm font-medium text-[var(--color-fg)]">
                      Ningún vuelo coincide con los filtros
                    </p>
                    <p className="mt-1 text-xs text-[var(--color-fg-muted)]">
                      Prueba quitando algún filtro.
                    </p>
                  </div>
                ) : null}
              </>
            }
          />,
          step === 1,
        )}
      </section>
    );
  }

  // Se entra por allGroups, no por flightGroups: si los filtros excluyen todo, la sección
  // tiene que seguir en pantalla para poder limpiarlos. Con la condición sobre los grupos
  // ya filtrados, la UI de filtros desaparecía junto con los resultados y el usuario
  // quedaba encerrado en un estado vacío que él mismo había provocado.
  if (allGroups.length > 0) {
    return (
      <section className="animate-fade-in-up mt-8">
        <DegradedProvidersNotice providers={result.providers} />
        <SimulatedFaresNotice result={result} />
        {baggageNotice}
        {withSidebar(
          <>
            {header}
            {flightGroups.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--color-border-strong)]/60 bg-[var(--color-surface)] px-6 py-12 text-center">
                <p className="text-sm font-medium text-[var(--color-fg)]">
                  Ningún vuelo coincide con los filtros
                </p>
                <p className="mt-1 text-xs text-[var(--color-fg-muted)]">
                  Hay {allGroups.length} {allGroups.length === 1 ? 'resultado' : 'resultados'} en
                  total. Prueba quitando algún filtro.
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                {flightGroups.map((group) => (
                  <div key={group.key}>
                    {/* El badge acompaña a las tarifas de ESTE vuelo, no a la búsqueda entera:
                    con dos proveedores, uno real y otro sin credenciales, el aviso global
                    o mentía sobre las tarifas buenas o callaba sobre las falsas. */}
                    {group.offers.some((offer) => isSimulatedOffer(offer, simulated)) && (
                      <div className="mb-1.5 inline-flex items-center gap-1.5 rounded-full border border-[var(--color-warning)]/40 bg-[var(--color-warning)]/10 px-2.5 py-1 text-[10px] font-bold text-[var(--color-fg)]">
                        <AlertTriangle className="size-3 shrink-0 text-[var(--color-warning)]" />
                        Tarifa simulada · no cotizable
                      </div>
                    )}
                    <FlightRow
                      group={group}
                      {...(tags.get(group.key) ? { tags: tags.get(group.key) } : {})}
                      showProvider={result.showProviderInResults}
                      formatMoney={formatMoney}
                      formatTime={flightTime}
                      formatDate={flightDate}
                      formatDuration={formatDuration}
                      onQuote={onQuote}
                      onLoadMoreFares={onLoadMoreFares}
                    />
                  </div>
                ))}
              </div>
            )}
          </>,
        )}
      </section>
    );
  }

  // Había tarifas, pero ninguna trae el equipaje pedido: decirlo así, con el aviso para quitar el
  // filtro. «Ningún vuelo disponible» sería falso.
  if (
    hasSearched &&
    result.ok &&
    !result.error &&
    wantsBaggage(baggage) &&
    result.offers.length > 0
  ) {
    return (
      <div className="mt-8 animate-fade-in-up">
        <DegradedProvidersNotice providers={result.providers} />
        {baggageNotice}
        <div className="rounded-xl border border-dashed border-[var(--color-border-strong)]/60 bg-[var(--color-surface)] px-6 py-12 text-center">
          <p className="text-sm font-semibold text-[var(--color-fg)]">
            Ninguna tarifa con {baggageWantedLabel(baggage)} para {echo || 'esta búsqueda'}
          </p>
          <p className="mx-auto mt-1 max-w-md text-xs text-[var(--color-fg-muted)]">
            Quita el filtro para ver las tarifas encontradas y revisar el equipaje de cada una.
          </p>
        </div>
      </div>
    );
  }

  if (hasSearched && result.ok && !result.error) {
    // El aviso de degradación va TAMBIÉN acá, y sobre todo acá: sin él, "no se encontraron
    // vuelos" es una afirmación falsa cuando el proveedor que los tenía se cayó, y el
    // vendedor se la repite al cliente.
    return (
      <div className="mt-8 animate-fade-in-up">
        <DegradedProvidersNotice providers={result.providers} />
        <div className="rounded-xl border border-dashed border-[var(--color-border-strong)]/60 bg-[var(--color-surface)] px-6 py-12 text-center">
          <p className="text-sm font-semibold text-[var(--color-fg)]">
            Ningún vuelo disponible para {echo || 'esta búsqueda'}
          </p>
          <UnreachedProvidersNote providers={result.providers} />
          {searchedLegs && isOpenJaw(searchedLegs) ? (
            <>
              <p className="mx-auto mt-1 max-w-lg text-xs text-[var(--color-fg-muted)]">
                Un tramo sale de una ciudad distinta a donde llegó el anterior, y las aerolíneas
                casi nunca venden esa combinación en un solo tiquete. Puedes buscar cada tramo por
                separado, como solo ida, y cotizarlos juntos.
              </p>
              {onSearchLegAlone ? (
                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  {searchedLegs.map((leg, index) => (
                    <button
                      key={`${leg.origin}-${leg.destination}-${leg.departureDate}`}
                      type="button"
                      onClick={() => onSearchLegAlone(leg)}
                      className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-xs font-semibold text-[var(--color-fg)] hover:border-[var(--color-border-strong)]"
                    >
                      Buscar tramo {index + 1}: {leg.origin} → {leg.destination}
                    </button>
                  ))}
                </div>
              ) : null}
            </>
          ) : (
            <p className="mx-auto mt-1 max-w-md text-xs text-[var(--color-fg-muted)]">
              Prueba corriendo las fechas un día, un aeropuerto alternativo de la misma ciudad, o
              cambiando la cabina.
            </p>
          )}
        </div>
      </div>
    );
  }

  /*
    Sin búsqueda todavía no va nada. Acá había un recuadro de media pantalla —un avión latiendo
    y «Comience su consulta comercial»— que le explicaba el formulario a alguien que ya lo tiene
    delante y usa esta pantalla veinte veces por día. Su único efecto medible era empujar la
    franja de búsqueda hacia arriba y dejar el resto del alto ocupado por un cartel.
  */
  return null;
}
