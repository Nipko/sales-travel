import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BaggageFilterNotice, BaggageToggle } from './baggage-options';
import { NO_BAGGAGE_WANTED } from './baggage-search-filter';

const noop = () => {};

describe('BaggageToggle', () => {
  it('ofrece mano y bodega como casillas, sin marcar por defecto y sin viajar al server action', () => {
    const html = renderToStaticMarkup(
      createElement(BaggageToggle, { value: NO_BAGGAGE_WANTED, onChange: noop }),
    );
    expect(html).toContain('<legend class="sr-only">Buscar solo tarifas con equipaje</legend>');
    expect(html.match(/type="checkbox"/g)).toHaveLength(2);
    expect(html).toContain('De mano');
    expect(html).toContain('De bodega');
    expect(html).not.toContain('checked=""');
    expect(html).not.toContain('name=');
  });

  it('marca la que está elegida', () => {
    const html = renderToStaticMarkup(
      createElement(BaggageToggle, { value: { carryOn: false, checked: true }, onChange: noop }),
    );
    expect(html.match(/checked=""/g)).toHaveLength(1);
    expect(html).toContain('aria-label="Con equipaje de bodega" checked=""');
  });
});

describe('BaggageFilterNotice', () => {
  const result = { offers: [], hiddenMissing: 4, hiddenUnknown: 2 };

  it('sin opciones marcadas no pinta nada', () => {
    const html = renderToStaticMarkup(
      createElement(BaggageFilterNotice, { wanted: NO_BAGGAGE_WANTED, result, onClear: noop }),
    );
    expect(html).toBe('');
  });

  it('dice qué se muestra, cuánto se ocultó y ofrece quitar el filtro', () => {
    const html = renderToStaticMarkup(
      createElement(BaggageFilterNotice, {
        wanted: { carryOn: true, checked: true },
        result,
        onClear: noop,
      }),
    );
    expect(html).toContain('role="status"');
    expect(html).toContain('Mostrando solo tarifas con equipaje de mano y bodega.');
    expect(html).toContain('Ocultas: 4 tarifas que no lo incluyen y 2 tarifas sin dato');
    expect(html).toMatch(/<button type="button"[^>]*>.*Quitar filtro<\/button>/);
  });
});
