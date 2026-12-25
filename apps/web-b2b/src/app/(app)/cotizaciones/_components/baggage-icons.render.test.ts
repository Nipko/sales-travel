import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AttrValue } from '../../../../lib/fare-attributes';
import { BaggageIcons } from './baggage-icons';

function pintar(checked: AttrValue, checkedPieces?: number): string {
  return renderToStaticMarkup(
    createElement(BaggageIcons, {
      attributes: {
        personalItem: { value: 'yes' },
        carryOn: { value: 'yes' },
        checked: { value: checked },
        ...(checkedPieces === undefined ? {} : { checkedPieces }),
      },
    }),
  );
}

/** La pastilla de la maleta facturada. */
const maleta = (html: string) => html.slice(html.indexOf('data-baggage="checked"'));

describe('BaggageIcons — cada estado se distingue por color y por forma', () => {
  it('incluida: verde lleno, sin tachar', () => {
    const html = maleta(pintar('yes'));
    expect(html).toContain('bg-[var(--color-success)]');
    expect(html).not.toContain('data-baggage-mark');
  });

  it('con cargo: ámbar y con «$»', () => {
    const html = maleta(pintar('partial'));
    expect(html).toContain('bg-[var(--color-warning)]');
    expect(html).toContain('data-baggage-mark="partial"');
  });

  it('no incluida: tachada', () => {
    expect(maleta(pintar('no'))).toContain('data-baggage-mark="no"');
  });

  it('no informada: punteada y sin tachar, no se confunde con «no incluida»', () => {
    const html = maleta(pintar('unknown'));
    expect(html).toContain('border-dashed');
    expect(html).not.toContain('data-baggage-mark');
  });

  it('el lector de pantalla oye el estado de cada pieza', () => {
    expect(pintar('no')).toContain(
      'aria-label="Artículo personal: incluido, Equipaje de mano: incluido, Maleta facturada: no incluido"',
    );
  });

  it('dos maletas llevan el número', () => {
    expect(maleta(pintar('yes', 2))).toMatch(/>2<\/span>/);
  });
});
