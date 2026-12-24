import { CHILD_PROTECTION_NOTICE } from '../../../lib/legal/company';
import { External, List, P } from '../prose';
import { source } from './sources';
import type { LegalContent } from './types';

export const TURISMO: LegalContent = {
  intro: <P>{CHILD_PROTECTION_NOTICE}</P>,
  sections: [
    {
      id: 'proteccion-de-la-ninez',
      title: 'Protección de niños, niñas y adolescentes',
      body: (
        <>
          <P>
            Planetour rechaza la explotación sexual comercial de niños, niñas y adolescentes. No
            ofrece ni permite que se ofrezcan por la plataforma servicios que la promuevan o la
            faciliten, de forma directa o disimulada.
          </P>
          <P>La ley prohíbe a los prestadores de servicios turísticos, entre otras conductas:</P>
          <List
            items={[
              'Usar publicidad que sugiera servicios sexuales con menores de edad.',
              'Dar información sobre lugares donde se presten.',
              'Conducir a turistas a esos lugares, o a menores hasta donde se hospedan los turistas.',
            ]}
          />
        </>
      ),
    },
    {
      id: 'denunciar',
      title: 'Dónde denunciar',
      body: (
        <P>
          Si conoces o sospechas de un caso en Colombia, llama gratis a la{' '}
          <a href="tel:141">línea 141</a> del{' '}
          <External href="https://www.icbf.gov.co">
            Instituto Colombiano de Bienestar Familiar
          </External>
          , disponible las 24 horas.
        </P>
      ),
    },
    {
      id: 'comunidades-y-patrimonio',
      title: 'Comunidades, patrimonio y naturaleza',
      body: (
        <P>
          Planetour rechaza también la explotación laboral infantil, la discriminación y el tráfico
          de bienes culturales o de especies de fauna y flora. Pedimos a las agencias que orienten a
          los viajeros a respetar las comunidades, el patrimonio y los ecosistemas que visitan.
        </P>
      ),
    },
  ],
  sources: [
    source('ley679', 'arts. 16, 17 y 19'),
    source('ley1336', 'art. 1'),
    source('resolucion3840'),
  ],
};
