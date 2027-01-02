import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { boardFixture } from '../../../../../../lib/__fixtures__/payment-board';
import { parsePaymentBoard } from '../../../../../../lib/payment-board';
import { PaymentBoardView } from './payment-board-view';

const html = renderToStaticMarkup(
  createElement(PaymentBoardView, {
    board: parsePaymentBoard(boardFixture())!,
    onChange: () => undefined,
  }),
);

describe('PaymentBoardView', () => {
  it('da interruptor sólo a lo que se puede encender', () => {
    // 3 proveedores + 3 formas de pago gobernadas; el cheque y el cupo no tienen.
    expect([...html.matchAll(/role="switch"/g)]).toHaveLength(6);
    expect(html).toContain('Sin integrar');
    expect(html).toContain('Va con el proveedor');
  });

  it('dice el estado en palabras, el origen y quién decide distinto', () => {
    expect(html).toContain('Sin efecto');
    expect(html).toContain('Por el perfil «Configuración vigente»');
    expect(html).toContain('1 nodo decide distinto');
    expect(html).toContain('href="/admin/tenants/10000000-0000-4000-8000-000000000002"');
  });

  it('la regla global se puede quitar y la tarjeta fuera de SAQ-A se ve', () => {
    expect([...html.matchAll(/Quitar regla</g)]).toHaveLength(1);
    expect(html).toContain('Fuera de SAQ-A');
  });
});
