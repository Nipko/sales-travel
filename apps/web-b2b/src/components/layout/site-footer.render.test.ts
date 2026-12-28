import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ usePathname: () => '/' }));

import { PLATFORM_OPERATOR, type LegalEntity } from '../../lib/legal/company';
import { LEGAL_SLUGS } from '../../lib/legal/index-entries';
import type { LegalPublication } from '../../lib/legal/publication';
import { PanelFooter } from './sidebar';
import { SiteFooter } from './site-footer';

const VISIBLE: LegalPublication = { visible: true, effectiveDate: '2027-01-15' };
const HIDDEN: LegalPublication = { visible: false, effectiveDate: null };

const footer = (company: LegalEntity, publication = VISIBLE) =>
  renderToStaticMarkup(createElement(SiteFooter, { company, publication }));

describe('SiteFooter', () => {
  it('trae empresa, RNT, contacto, autoridad, advertencia y derechos', () => {
    const html = footer(PLATFORM_OPERATOR);
    for (const part of [
      'Planetour S.A.S.',
      '900.616.343',
      '30633',
      'mailto:info@planetour.com.co',
      'tel:+573178556909',
      'https://www.sic.gov.co',
      'explotación y el abuso sexual',
      'Todos los derechos reservados',
    ]) {
      expect(html).toContain(part);
    }
    for (const slug of LEGAL_SLUGS) expect(html).toContain(`href="/legal/${slug}"`);
  });

  it('sin publicar, no enlaza páginas que darían 404 y conserva lo obligatorio', () => {
    const html = footer(PLATFORM_OPERATOR, HIDDEN);
    expect(html).not.toContain('/legal');
    // Radicar una PQR no espera a que se publiquen los textos.
    expect(html).toContain('href="/pqr"');
    expect(html).toContain('30633');
    expect(html).toContain('https://www.sic.gov.co');
  });

  it('con la empresa de una agencia no queda ningún dato de Planetour', () => {
    const html = footer({
      name: 'Viajes Andes Ltda.',
      brand: 'Viajes Andes',
      taxIdLabel: 'NIT',
      taxId: '1',
      tourismRegistryLabel: 'RNT',
      tourismRegistry: '2',
      address: 'Calle 1',
      city: 'Cali',
      email: 'hola@andes.test',
      phone: '+57 1',
    });
    expect(html).toContain('Viajes Andes Ltda.');
    expect(html).not.toMatch(/planetour|900\.616|30633|Leticia|href="\/pqr"/i);
  });
});

describe('PanelFooter', () => {
  it('nombra al operador y enlaza lo legal sólo si está publicado', () => {
    const html = renderToStaticMarkup(createElement(PanelFooter, { publication: VISIBLE }));
    expect(html).toContain('Operado por Planetour S.A.S.');
    expect(html).toContain('href="/legal"');
    expect(html).toContain('href="/pqr"');
    expect(renderToStaticMarkup(createElement(PanelFooter, { publication: HIDDEN }))).not.toContain(
      '/legal',
    );
  });
});

/*
 * Cotizaciones, vouchers y PDF los recibe el cliente final de la agencia: llevan la marca de ella
 * (`resolve_tenant_branding`), no los datos del operador.
 */
describe('white-label', () => {
  it('ninguna pantalla del panel ni documento del cliente usa los datos del operador', () => {
    const src = path.resolve(__dirname, '../..');
    const offenders = ['app/(app)', 'app/api']
      .flatMap((dir) =>
        readdirSync(path.join(src, dir), { recursive: true, encoding: 'utf8' }).map((file) =>
          path.join(src, dir, file),
        ),
      )
      .filter((file) => /\.tsx?$/.test(file))
      .filter((file) => /PLATFORM_OPERATOR|legal\/company/.test(readFileSync(file, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
