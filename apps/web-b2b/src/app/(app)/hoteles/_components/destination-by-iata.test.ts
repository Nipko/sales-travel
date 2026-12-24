import { describe, expect, it, vi } from 'vitest';
import type { GeoSuggestion } from '../actions';
import { cityOfIata, suggestWithIata } from './destination-by-iata';
import type { DestinationSuggestionsResult } from './destination-suggestions';

const ciudad = (gid: string, display: string, country?: string): GeoSuggestion => ({
  id: gid,
  gid,
  type: 0,
  display,
  ...(country === undefined ? {} : { country }),
});

/** Un proveedor que, como los reales, busca por nombre y no conoce códigos. */
function proveedor(respuestas: Record<string, DestinationSuggestionsResult>) {
  return vi.fn((q: string) => Promise.resolve(respuestas[q] ?? { items: [] }));
}

describe('cityOfIata', () => {
  it('el código da la ciudad y su país, en mayúsculas o minúsculas', async () => {
    expect(await cityOfIata(' ctg ')).toMatchObject({
      code: 'CTG',
      names: ['Cartagena'],
      countryCode: 'CO',
    });
    expect(await cityOfIata('BOG')).toMatchObject({ countryCode: 'CO' });
  });

  it('un aeropuerto en otro municipio da la ciudad donde se duerme', async () => {
    expect((await cityOfIata('MDE'))?.names).toEqual(['Medellín']);
    expect((await cityOfIata('PTY'))?.names).toContain('Panama City');
    expect((await cityOfIata('EWR'))?.names[0]).toBe('Nueva York');
  });

  it('el código de ciudad también sirve, con el nombre en los dos idiomas', async () => {
    expect((await cityOfIata('NYC'))?.names).toEqual(['Nueva York', 'New York']);
    expect((await cityOfIata('LON'))?.names).toEqual(['Londres', 'London']);
  });

  it('el nombre sale sin el municipio entre paréntesis', async () => {
    expect((await cityOfIata('SJO'))?.names).toEqual(['San José']);
  });

  it('ni nombres, ni códigos que no existen, ni pistas sin vuelos regulares', async () => {
    for (const q of ['bogo', 'bo', 'QQQ', 'b1g', '', 'NEI']) {
      expect(await cityOfIata(q)).toBeUndefined();
    }
  });
});

describe('suggestWithIata', () => {
  it('CTG: Cartagena de Colombia, no la de España', async () => {
    const suggest = proveedor({
      Cartagena: {
        items: [ciudad('es', 'Cartagena', 'España'), ciudad('co', 'Cartagena', 'Colombia')],
      },
    });
    expect((await suggestWithIata('ctg', suggest)).items).toEqual([
      { ...ciudad('co', 'Cartagena', 'Colombia'), iata: 'CTG' },
    ]);
  });

  it('reconoce el país como lo manda cada proveedor', async () => {
    for (const item of [
      ciudad('a', 'Bogotá, Colombia', 'COU_CO'),
      ciudad('b', 'Bogotá, Colombia'),
      ciudad('c', 'Bogota', 'Colombia'),
    ]) {
      const res = await suggestWithIata('BOG', proveedor({ Bogota: { items: [item] } }));
      expect(res.items).toEqual([{ ...item, iata: 'BOG' }]);
    }
  });

  it('un nombre más largo vale si no hay uno exacto', async () => {
    const larga = ciudad('ci', 'Cartagena de Indias', 'Colombia');
    const suggest = proveedor({ Cartagena: { items: [larga] } });
    expect((await suggestWithIata('CTG', suggest)).items[0]?.iata).toBe('CTG');

    const exacta = ciudad('mia', 'Miami', 'Estados Unidos');
    const playa = ciudad('mb', 'Miami Beach', 'Estados Unidos');
    const miami = await suggestWithIata('MIA', proveedor({ Miami: { items: [playa, exacta] } }));
    expect(miami.items.map((i) => i.gid)).toEqual(['mia']);
  });

  it('lo que coincide con las tres letras sigue saliendo, después y sin repetir', async () => {
    const lima = ciudad('lim', 'Lima', 'Perú');
    const limache = ciudad('lmc', 'Limache', 'Chile');
    const suggest = proveedor({ Lima: { items: [lima] }, lim: { items: [limache, lima] } });
    const res = await suggestWithIata('lim', suggest);
    expect(res.items.map((i) => [i.gid, i.iata])).toEqual([
      ['lim', 'LIM'],
      ['lmc', undefined],
    ]);
  });

  it('un nombre se pregunta una sola vez, como siempre', async () => {
    const suggest = proveedor({});
    await suggestWithIata('Bogotá', suggest);
    expect(suggest.mock.calls).toEqual([['Bogotá']]);
  });

  it('si una consulta falla: con ciudades se muestran, sin ellas se dice que falló', async () => {
    const bogota = ciudad('b', 'Bogota', 'Colombia');
    const falla: DestinationSuggestionsResult = { items: [], error: 'no se pudo' };
    expect(
      await suggestWithIata('BOG', proveedor({ BOG: falla, Bogota: { items: [bogota] } })),
    ).toEqual({ items: [{ ...bogota, iata: 'BOG' }] });
    expect(await suggestWithIata('BOG', proveedor({ Bogota: falla }))).toEqual(falla);
  });
});
