import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./actions', () => ({ filePqrAction: vi.fn(), pqrStatusAction: vi.fn() }));

import { PqrForm } from './_components/pqr-form';
import { PqrReceipt } from './_components/pqr-receipt';
import { PqrStatusCard } from './consulta/_components/pqr-lookup';

const form = (privacyPolicyPublished: boolean) =>
  renderToStaticMarkup(
    createElement(PqrForm, {
      company: 'Planetour S.A.S.',
      contactEmail: 'pqr@example.com',
      privacyPolicyPublished,
    }),
  );

describe('formulario', () => {
  it('pide autorización para tratar los datos y no la da por marcada', () => {
    const html = form(false);
    expect(html).toContain('Autorizo a Planetour S.A.S.');
    expect(html).not.toMatch(/name="consent"[^>]*checked/);
  });

  it('enlaza la política de datos sólo si está publicada', () => {
    expect(form(true)).toContain('href="/legal/privacidad"');
    expect(form(false)).not.toContain('/legal/');
  });
});

const FILED = {
  radicado: 'PQR-2026-7KQF9XMT',
  kind: 'claim' as const,
  receivedAt: '2026-12-24T20:05:00.000Z',
  dueOn: '2027-01-19',
};

it('la constancia trae radicado, fecha, hora y plazo, y avisa si el correo no salió', () => {
  const html = (emailed: boolean) =>
    renderToStaticMarkup(
      createElement(PqrReceipt, {
        filed: { ...FILED, emailed },
        contactEmail: 'pqr@example.com',
      }),
    );
  expect(html(true)).toContain('PQR-2026-7KQF9XMT');
  expect(html(true)).toMatch(/24 de diciembre de 2026, 3:05/);
  expect(html(true)).toContain('19 de enero de 2027');
  expect(html(false)).toContain('No pudimos enviarte la constancia');
});

it('la consulta pinta la respuesta como texto, sin HTML', () => {
  const html = renderToStaticMarkup(
    createElement(PqrStatusCard, {
      pqr: {
        ...FILED,
        status: 'answered',
        answers: [{ body: '<b>Hola</b>', at: '2026-12-26T15:00:00.000Z' }],
      },
    }),
  );
  expect(html).toContain('Respondida');
  expect(html).toContain('&lt;b&gt;Hola&lt;/b&gt;');
  expect(html).not.toContain('Te respondemos a más tardar');
});
