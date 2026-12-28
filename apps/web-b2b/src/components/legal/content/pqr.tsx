import Link from 'next/link';
import { AUTHORITIES, PLATFORM_OPERATOR as op, telHref } from '../../../lib/legal/company';
import { External, LegalLink, List, P, Table } from '../prose';
import { source } from './sources';
import type { LegalContent } from './types';

export const PQR: LegalContent = {
  intro: (
    <P>
      Si eres viajero, empieza por la agencia que te vendió: tiene tu contrato y tu reserva. Si no
      te responde, o si tu solicitud es sobre Planetour, usa los canales de esta página.
    </P>
  ),
  sections: [
    {
      id: 'canales',
      title: 'Dónde escribir',
      body: (
        <List
          items={[
            <>
              <Link href="/pqr">Formulario de peticiones, quejas y reclamos</Link>: al enviarlo
              recibes tu número de radicado.
            </>,
            <>
              Correo: <a href={`mailto:${op.email}`}>{op.email}</a>
            </>,
            <>
              Orientación por teléfono: <a href={telHref(op.phone)}>{op.phone}</a>
            </>,
            `Correspondencia: ${op.address}, ${op.city}`,
          ]}
        />
      ),
    },
    {
      id: 'que-incluir',
      title: 'Qué incluir',
      body: (
        <>
          <List
            items={[
              'Tu nombre y un correo o dirección de respuesta.',
              'La agencia y el número de reserva, si existe.',
              'Qué pasó, cuándo y qué solicitas.',
              'Los soportes necesarios.',
            ]}
          />
          <P>No envíes números completos de tarjeta, códigos de seguridad ni contraseñas.</P>
        </>
      ),
    },
    {
      id: 'plazos',
      title: 'En cuánto tiempo se responde',
      body: (
        <Table
          caption="Plazos de respuesta por tipo de solicitud"
          head={['Solicitud', 'Plazo']}
          rows={[
            ['Petición, queja o reclamo', '15 días hábiles desde que se recibe.'],
            [
              'Consulta sobre datos personales',
              '10 días hábiles, prorrogables hasta por 5 días hábiles más.',
            ],
            [
              'Reclamo sobre datos personales',
              '15 días hábiles, prorrogables hasta por 8 días hábiles más.',
            ],
            ['Solicitud comercial de una agencia', 'El que se haya acordado con ella.'],
          ]}
        />
      ),
    },
    {
      id: 'constancia',
      title: 'Constancia',
      body: (
        <>
          <P>
            El formulario te entrega un número de radicado con la fecha y la hora. Con él y tu
            correo puedes <Link href="/pqr/consulta">consultar en qué va tu solicitud</Link> y leer
            la respuesta.
          </P>
          <P>
            Si escribes por correo, tu mensaje es la prueba de la solicitud y de su fecha. Si
            reclamas de forma verbal, puedes exigir una constancia escrita con la fecha y el objeto
            del reclamo.
          </P>
        </>
      ),
    },
    {
      id: 'autoridades',
      title: 'A qué autoridad acudir',
      body: (
        <>
          <List
            items={[
              <>
                <External href={AUTHORITIES.sic.url}>{AUTHORITIES.sic.name}</External>: protección
                al consumidor y datos personales.
              </>,
              <>
                <External href={AUTHORITIES.transport.url}>{AUTHORITIES.transport.name}</External>:
                protección de los usuarios del transporte aéreo.
              </>,
            ]}
          />
          <P>
            Para demandar como consumidor debes haber reclamado antes directamente a quien te
            vendió. Para quejarte por tus datos personales, debes haber hecho antes la consulta o el
            reclamo descritos en la <LegalLink to="privacidad" />.
          </P>
        </>
      ),
    },
  ],
  sources: [
    source('ley1480', 'arts. 50, literal g, y 58, numeral 5'),
    source('ley1581', 'arts. 14, 15 y 16'),
  ],
};
