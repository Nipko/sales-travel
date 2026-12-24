import { PLATFORM_OPERATOR as op } from '../../../lib/legal/company';
import { LegalLink, List, P } from '../prose';
import { source } from './sources';
import type { LegalContent } from './types';

export const RESPONSABILIDAD: LegalContent = {
  intro: (
    <P>
      En una reserva participan el prestador del servicio, Planetour y la agencia que le vende al
      viajero. Aquí se explica de qué responde cada uno.
    </P>
  ),
  sections: [
    {
      id: 'planetour',
      title: 'Planetour',
      body: (
        <>
          <P>
            {op.name} actúa como agencia de viajes mayorista: pone a disposición de otras agencias
            servicios que prestan terceros. Responde por sus propias obligaciones y, frente al
            viajero, responde solidariamente con la agencia vendedora en los casos que prevé la
            regulación de las agencias mayoristas.
          </P>
          <P>Ser intermediario no la libera de esas obligaciones.</P>
        </>
      ),
    },
    {
      id: 'agencia',
      title: 'La agencia vendedora',
      body: (
        <P>
          Es quien contrata con el viajero. Responde por la información que le entrega, por el
          precio y las condiciones que ofrece y por la atención de sus solicitudes. Sus datos de
          contacto y su Registro Nacional de Turismo deben estar en los documentos que le entregue.
        </P>
      ),
    },
    {
      id: 'prestadores',
      title: 'Los prestadores',
      body: (
        <P>
          Hoteles, arrendadoras y operadores ejecutan el servicio y responden por su calidad y por
          cumplir lo ofrecido.
        </P>
      ),
    },
    {
      id: 'transporte-aereo',
      title: 'Transporte aéreo',
      body: (
        <P>
          Lo presta la aerolínea y se rige por las normas del transporte aéreo. Según la regulación
          turística, la agencia de viajes no responde ante el viajero por ese servicio, salvo en
          vuelos fletados y según lo que diga el contrato de transporte. Los retrasos, los cambios
          de horario y las devoluciones que generen se tramitan conforme a los Reglamentos
          Aeronáuticos de Colombia.
        </P>
      ),
    },
    {
      id: 'fuerza-mayor',
      title: 'Fuerza mayor y hechos ajenos',
      body: (
        <P>
          Salvo que se pacte otra cosa, el organizador y sus agentes no responden por accidentes,
          huelgas, fenómenos naturales, condiciones de seguridad, negación de permisos de ingreso,
          asuntos de salubridad u otros casos de fuerza mayor durante el viaje. Aun así, se tramitan
          las devoluciones que correspondan.
        </P>
      ),
    },
    {
      id: 'viajero',
      title: 'Lo que le corresponde al viajero',
      body: (
        <List
          items={[
            'Llevar vigentes sus documentos, visas y permisos.',
            'Cumplir los requisitos migratorios y de salud que se le informaron.',
            'Presentarse a tiempo y cuidar sus objetos personales.',
          ]}
        />
      ),
    },
    {
      id: 'planes-turisticos',
      title: 'Planes y paquetes',
      body: (
        <P>
          Quien vende un plan o paquete debe incluir en él su propia cláusula de responsabilidad,
          con las condiciones de reintegro, los cambios posibles, la documentación requerida y el
          anticipo. Esta página no la reemplaza. Los plazos de devolución están en{' '}
          <LegalLink to="cancelaciones-y-reembolsos" />.
        </P>
      ),
    },
    {
      id: 'derechos-del-consumidor',
      title: 'Derechos del consumidor',
      body: (
        <P>Nada de lo anterior limita los derechos irrenunciables del viajero como consumidor.</P>
      ),
    },
  ],
  sources: [
    source('decreto1074', 'arts. 2.2.4.3.1.7, 2.2.4.3.2.3 y 2.2.4.3.2.4'),
    source('ley300', 'arts. 63 a 65'),
  ],
};
