import { Logger } from '@nestjs/common';

export interface ProviderRun<T> {
  code: string;
  /**
   * `signal` se aborta cuando el fan-out deja de esperar a este proveedor (plazo vencido): lo que
   * la llamada haga después ya no cuenta, y quien la escribe puede dejar de anotar. Opcional para
   * quien llama a `run` por su cuenta (hoteles lo envuelve con su propio plazo).
   */
  run: (signal?: AbortSignal) => Promise<T[]>;
}

export interface FanoutResult<T> {
  items: T[];
  /** Proveedores que respondieron bien. */
  succeeded: string[];
  /** Los que fallaron, con el motivo legible. La UI puede decir qué falta. */
  failed: { code: string; reason: string; timedOut?: true }[];
}

export interface FanoutOptions {
  /**
   * Plazo total en ms. Vencido, el proveedor que siga sin responder sale en `failed` y su resultado
   * tardío se descarta. Sin plazo, se espera a que cada uno termine por su cuenta.
   */
  readonly budgetMs?: number;
  /** Motivo legible del que no llegó a tiempo. */
  readonly timeoutReason?: (code: string) => string;
}

type Outcome<T> =
  | { status: 'fulfilled'; value: T[] }
  | { status: 'rejected'; reason: unknown }
  | { status: 'timeout' };

/**
 * Consulta N proveedores EN PARALELO y agrega lo que responda cada uno.
 *
 * Antes había un proveedor hardcodeado por vertical y ninguna forma de sumar otro sin
 * tocar el servicio. Peor: si ese único proveedor fallaba, la búsqueda entera fallaba.
 *
 * La degradación es PARCIAL: si Amadeus responde y LATAM no, el vendedor ve lo de Amadeus y un
 * aviso de qué falta, en vez de una pantalla de error. Devolver resultados incompletos EN SILENCIO
 * sería peor que fallar — por eso `failed` viaja en la respuesta y no sólo al log.
 *
 * Con `budgetMs` tampoco se espera al más lento: sin plazo, la búsqueda duraba el timeout propio del
 * proveedor más lento (45 s el de Travelport) aunque los demás hubieran contestado en 3.
 */
export async function fanOut<T>(
  runs: ProviderRun<T>[],
  logger = new Logger('ProviderFanout'),
  options: FanoutOptions = {},
): Promise<FanoutResult<T>> {
  const { budgetMs, timeoutReason } = options;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const vencido =
    budgetMs === undefined
      ? undefined
      : new Promise<Outcome<T>>((resolve) => {
          timer = setTimeout(() => resolve({ status: 'timeout' }), Math.max(0, budgetMs));
          timer.unref?.();
        });

  const settled = await Promise.all(
    runs.map(async (r): Promise<Outcome<T>> => {
      const controller = new AbortController();
      // Envuelto para que un `run` que lanza sincrónicamente quede como rechazo y no tumbe a los
      // demás. Las dos ramas del `then` lo consumen: un rechazo tardío no queda sin manejar.
      const resultado = Promise.resolve()
        .then(() => r.run(controller.signal))
        .then(
          (value): Outcome<T> => ({ status: 'fulfilled', value }),
          (reason: unknown): Outcome<T> => ({ status: 'rejected', reason }),
        );
      const outcome =
        vencido === undefined ? await resultado : await Promise.race([resultado, vencido]);
      if (outcome.status === 'timeout') controller.abort();
      return outcome;
    }),
  );
  if (timer !== undefined) clearTimeout(timer);

  const items: T[] = [];
  const succeeded: string[] = [];
  const failed: FanoutResult<T>['failed'] = [];

  settled.forEach((res, i) => {
    const code = runs[i]!.code;
    if (res.status === 'fulfilled') {
      items.push(...res.value);
      succeeded.push(code);
    } else if (res.status === 'timeout') {
      const reason = timeoutReason?.(code) ?? 'timeout';
      failed.push({ code, reason, timedOut: true });
      logger.warn(`proveedor ${code} no respondió dentro del plazo del fan-out (${budgetMs} ms)`);
    } else {
      const reason = res.reason instanceof Error ? res.reason.message : String(res.reason);
      failed.push({ code, reason });
      logger.warn(`proveedor ${code} falló en el fan-out: ${reason}`);
    }
  });

  return { items, succeeded, failed };
}

/**
 * Deduplica ofertas equivalentes de proveedores distintos, quedándose con la más barata.
 *
 * Dos GDS pueden vender el MISMO vuelo: sin esto el vendedor ve la misma opción repetida
 * y no sabe cuál elegir. La clave la define el llamador porque qué hace equivalentes a
 * dos ofertas depende de la vertical (itinerario en vuelos, hotel+roompack en hoteles).
 */
export function dedupeCheapest<T>(
  items: T[],
  keyOf: (item: T) => string,
  priceOf: (item: T) => number,
): T[] {
  const best = new Map<string, T>();
  for (const item of items) {
    const key = keyOf(item);
    const current = best.get(key);
    if (!current || priceOf(item) < priceOf(current)) best.set(key, item);
  }
  return [...best.values()];
}
