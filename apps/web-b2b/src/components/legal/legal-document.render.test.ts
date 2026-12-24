import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LEGAL_ENTRIES, LEGAL_SLUGS, type LegalSlug } from '../../lib/legal/index-entries';
import { SESSION_COOKIE, TENANT_COOKIE, TRUSTED_DEVICE_COOKIE } from '../../lib/session-cookies';
import { LEGAL_CONTENT } from './content/registry';
import { LegalDocument } from './legal-document';

const IN_FORCE = { visible: true, effectiveDate: '2027-01-15' };
const IN_REVIEW = { visible: true, effectiveDate: null };

function render(slug: LegalSlug, publication: typeof IN_FORCE | typeof IN_REVIEW = IN_FORCE) {
  return renderToStaticMarkup(
    createElement(LegalDocument, {
      entry: LEGAL_ENTRIES[slug],
      content: LEGAL_CONTENT[slug],
      publication,
    }),
  );
}

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe.each(LEGAL_SLUGS)('política %s', (slug) => {
  const html = render(slug);

  it('muestra título, versión y fecha de vigencia', () => {
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(text(html)).toContain(LEGAL_ENTRIES[slug].title);
    expect(text(html)).toContain(`Versión ${LEGAL_ENTRIES[slug].version} · Vigente desde el`);
    expect(html).toContain('dateTime="2027-01-15"');
  });

  it('cada enlace interno llega a algo que existe', () => {
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    for (const [, anchor] of html.matchAll(/href="#([^"]+)"/g)) expect(ids).toContain(anchor);
    for (const [, target] of html.matchAll(/href="\/legal\/([^"]+)"/g)) {
      expect(LEGAL_SLUGS).toContain(target);
    }
  });

  it('no deja texto provisional a la vista', () => {
    expect(text(html)).not.toMatch(/pendiente|por definir|por confirmar|lorem|\[[^\]]*\]/i);
  });
});

describe('textos legales', () => {
  it('sin fecha dice que está en revisión, nunca que rige', () => {
    const html = text(render('terminos', IN_REVIEW));
    expect(html).toContain('En revisión jurídica, todavía no rige');
    expect(html).not.toContain('Vigente desde');
  });

  it('la política de cookies nombra todas las que escribe el panel', () => {
    const html = render('cookies');
    for (const name of [SESSION_COOKIE, TENANT_COOKIE, TRUSTED_DEVICE_COOKIE]) {
      expect(html).toContain(name);
    }
    expect(text(html)).toContain('Hasta 12 horas');
    expect(text(html)).toContain('7 días');
    expect(text(html)).toContain('30 días');
  });

  // La plataforma puede ocultar el proveedor a una agencia (0036): los textos hablan de categorías.
  it('no revela con qué proveedores se vende', () => {
    for (const slug of LEGAL_SLUGS) {
      expect(text(render(slug))).not.toMatch(
        /Sabre|Travelport|LATAM|TBO|Despegar|HotelDO|Agent ?Cars/i,
      );
    }
  });
});
