import { describe, expect, it } from 'vitest';
import { pqrAnswerMail, pqrFiledMail, pqrMailConfig, pqrNoticeMail } from './pqr-mail.js';
import { AnswerPqrSchema, FilePqrSchema, ListPqrSchema, PqrStatusSchema } from './pqr.schemas.js';
import { newRadicado } from './radicado.js';

const VALID = {
  kind: 'claim',
  name: '  Ana   Pérez ',
  email: ' Ana@Example.com ',
  description: 'El hotel no tenía mi reserva al llegar.',
  consentVersion: '1.0',
};

describe('lo que entra al radicar', () => {
  it('normaliza y deja en null lo opcional vacío', () => {
    expect(FilePqrSchema.parse({ ...VALID, phone: '  ', agencyName: 'Viajes Andes' })).toEqual({
      kind: 'claim',
      name: 'Ana Pérez',
      email: 'ana@example.com',
      phone: null,
      agencyName: 'Viajes Andes',
      bookingRef: null,
      description: VALID.description,
      consentVersion: '1.0',
    });
  });

  it.each([
    ['sin autorización de datos', { consentVersion: undefined }],
    ['un tipo que no existe', { kind: 'otro' }],
    ['un correo inválido', { email: 'ana' }],
    ['una descripción muy corta', { description: 'Mal' }],
    ['una descripción eterna', { description: 'a'.repeat(4001) }],
    ['un campo de más', { status: 'answered' }],
  ])('rechaza %s', (_, patch) => {
    expect(FilePqrSchema.safeParse({ ...VALID, ...patch }).success).toBe(false);
  });

  it('la consulta pide los dos datos', () => {
    expect(PqrStatusSchema.safeParse({ radicado: 'PQR-2026-7KQF9XMT' }).success).toBe(false);
    expect(PqrStatusSchema.safeParse({ email: 'a@b.co' }).success).toBe(false);
  });

  it('la bandeja no acepta un correo como búsqueda: quedaría en los registros', () => {
    expect(ListPqrSchema.safeParse({ radicado: 'ana@example.com' }).success).toBe(false);
    expect(ListPqrSchema.parse({ radicado: 'pqr-2026' })).toEqual({
      view: 'open',
      radicado: 'PQR-2026',
    });
    expect(AnswerPqrSchema.safeParse({ body: 'ok' }).success).toBe(false);
  });
});

it('el radicado lleva el año y no se repite ni usa caracteres que se confunden', () => {
  const many = Array.from({ length: 500 }, () => newRadicado('2026-12-24'));
  for (const r of many) expect(r).toMatch(/^PQR-2026-[2-9A-HJ-NP-Z]{8}$/);
  expect(new Set(many).size).toBe(many.length);
});

describe('los correos', () => {
  const config = pqrMailConfig({
    APP_WEB_URL: 'https://panel.example/',
    PQR_CONTACT_EMAIL: 'pqr@example.com',
  });
  const pqr = {
    id: '11111111-1111-4111-8111-111111111111',
    radicado: 'PQR-2026-7KQF9XMT',
    kind: 'claim' as const,
    receivedAt: new Date('2026-12-25T03:05:00Z'),
    dueOn: '2027-01-19',
  };

  it('la constancia lleva radicado, fecha y hora de Colombia, plazo y dónde seguirla', () => {
    const { subject, text } = pqrFiledMail(pqr, config);
    expect(subject).toContain('PQR-2026-7KQF9XMT');
    expect(text).toMatch(/24 de diciembre de 2026, 10:05/);
    expect(text).toContain('19 de enero de 2027');
    expect(text).toContain('https://panel.example/pqr/consulta');
    expect(text).toContain('pqr@example.com');
  });

  it('sin buzón configurado no inventa uno', () => {
    expect(pqrFiledMail(pqr, pqrMailConfig({})).text).not.toContain('envíalos');
  });

  it('el aviso interno enlaza la solicitud', () => {
    expect(pqrNoticeMail(pqr, config).text).toContain(`/admin/plataforma/pqr/${pqr.id}`);
  });

  it('la respuesta va escapada', () => {
    const { html, text } = pqrAnswerMail(pqr.radicado, 'Hola <b>Ana</b>\nListo', config);
    expect(html).toContain('Hola &lt;b&gt;Ana&lt;/b&gt;<br>Listo');
    expect(text).toContain('Superintendencia de Industria y Comercio');
  });
});
