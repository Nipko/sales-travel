import { PLATFORM_OPERATOR as op } from '../../../lib/legal/company';
import { LegalLink, List, P, Steps, Table } from '../prose';
import { source } from './sources';
import type { LegalContent } from './types';

export const CANCELACIONES: LegalContent = {
  intro: (
    <P>
      Las condiciones dependen del servicio, de la tarifa elegida y de la ley. Las reglas del
      prestador que aceptaste al reservar aplican siempre que no desconozcan un derecho legal del
      viajero.
    </P>
  ),
  sections: [
    {
      id: 'cancelar-en-la-plataforma',
      title: 'Qué se puede cancelar desde la plataforma',
      body: (
        <>
          <Table
            caption="Cancelación por tipo de servicio"
            head={['Servicio', 'Qué se puede hacer', 'Qué pasa con el dinero']}
            rows={[
              [
                'Vuelo sin emitir',
                'Cancelar la reserva.',
                'Se libera el valor retenido en la cartera, si lo hubo.',
              ],
              [
                'Vuelo emitido',
                'Anular el tiquete, sólo si la aerolínea confirma en ese momento que no tiene costo. Los demás casos se solicitan a Planetour.',
                'Depende de la tarifa y de lo que devuelva la aerolínea.',
              ],
              [
                'Hotel',
                'Cancelar antes del día de entrada. Desde ese día se gestiona con Planetour.',
                'Se libera el valor retenido. Si el hotel cobra una penalidad, se carga después a la agencia.',
              ],
              [
                'Vehículo',
                'Cancelar la reserva.',
                'Se libera el valor retenido. Si la arrendadora cobra una penalidad, se carga después a la agencia.',
              ],
              [
                'Actividad',
                'La cancelación se solicita a Planetour.',
                'Según las condiciones que se mostraron al reservar.',
              ],
            ]}
          />
          <P>
            La penalidad que se muestra antes de cancelar un hotel es una estimación hecha con la
            política de la tarifa. La definitiva es la que cobre el prestador.
          </P>
          <P>En un paquete, cada servicio se cancela por separado y con sus propias condiciones.</P>
        </>
      ),
    },
    {
      id: 'no-reembolsables',
      title: 'Tarifas no reembolsables',
      body: (
        <P>
          Se identifican antes de reservar y, en hoteles, exigen una aceptación expresa. Cancelarlas
          puede costar el total. Esa restricción no elimina los derechos que la ley reconozca al
          viajero.
        </P>
      ),
    },
    {
      id: 'cambios-voluntarios',
      title: 'Cambios que pide el viajero',
      body: (
        <P>
          Dependen de la disponibilidad y de la tarifa. Antes de confirmar un cambio se informan la
          diferencia de precio, la penalidad del prestador y cualquier cargo de gestión.
        </P>
      ),
    },
    {
      id: 'cambios-del-prestador',
      title: 'Cambios o cancelaciones del prestador',
      body: (
        <>
          <P>
            No se tratan como un cambio voluntario. Si un prestador de servicios turísticos incumple
            total o parcialmente lo pactado, también por sobreventa, el viajero puede elegir entre
            otro servicio de la misma calidad y el reembolso o la compensación del precio de lo
            incumplido.
          </P>
          <P>
            Las demoras, los cambios y las cancelaciones de vuelos se rigen por los Reglamentos
            Aeronáuticos de Colombia. Planetour gestiona ante la aerolínea las opciones que
            correspondan.
          </P>
        </>
      ),
    },
    {
      id: 'no-presentacion',
      title: 'Si el viajero no se presenta',
      body: (
        <P>
          Aplican las condiciones de no presentación (no-show) informadas al reservar. La ley
          permite al prestador turístico cobrar el 20 % del precio o retener el anticipo, si así se
          convino por escrito. En vuelos, no presentarse puede cancelar los demás trayectos según
          las reglas de la aerolínea.
        </P>
      ),
    },
    {
      id: 'desistimiento-aereo',
      title: 'Desistir de un vuelo',
      body: (
        <P>
          El pasajero puede desistir avisando al menos 24 horas antes del vuelo. La devolución
          depende de la tarifa: la aerolínea puede aplicar una retención, y las tarifas
          promocionales pueden no admitirla. Es una figura distinta del retracto.
        </P>
      ),
    },
    {
      id: 'retracto',
      title: 'Derecho de retracto',
      body: (
        <>
          <P>
            Lo tiene el consumidor que compra a distancia, por ejemplo por internet o por teléfono.
            Se ejerce ante la agencia que le vendió, dentro de los 5 días hábiles siguientes a la
            celebración del contrato.
          </P>
          <P>
            No aplica, entre otros casos, si el servicio debe comenzar antes de cinco días o si ya
            comenzó con el acuerdo del consumidor. La compra que hace una agencia para revender se
            rige por estos términos y no por el retracto.
          </P>
          <P>
            En comercio electrónico, el dinero se devuelve en máximo 15 días calendario desde que el
            consumidor ejerce el derecho y entrega los datos necesarios para la devolución.
          </P>
        </>
      ),
    },
    {
      id: 'reversion-del-pago',
      title: 'Reversión del pago',
      body: (
        <>
          <P>
            Si el consumidor pagó por internet u otro medio a distancia con tarjeta u otro
            instrumento electrónico, puede pedir que se reverse el pago cuando:
          </P>
          <List
            items={[
              'Fue víctima de fraude.',
              'No solicitó la operación.',
              'No recibió lo que compró.',
              'Lo recibido no corresponde a lo solicitado o es defectuoso.',
            ]}
          />
          <P>Dentro de los 5 días hábiles siguientes a conocer el hecho debe:</P>
          <Steps
            items={[
              'Presentar la queja a quien le vendió.',
              'Notificar el reclamo a la entidad que emitió el medio de pago.',
            ]}
          />
          <P>
            La entidad emisora y los demás participantes del pago tramitan la reversión. Como la
            plataforma no recibe pagos con tarjeta de los viajeros, la queja se presenta ante la
            agencia que cobró.
          </P>
        </>
      ),
    },
    {
      id: 'plazos-de-devolucion',
      title: 'Cuándo se devuelve el dinero',
      body: (
        <>
          <P>
            Lo que se devuelve a una agencia vuelve a su cartera. La agencia le devuelve al viajero
            por el medio acordado con él: la plataforma no hace devoluciones a cuentas ni tarjetas
            de viajeros.
          </P>
          <P>
            Las devoluciones al viajero por incumplimiento, sobreventa o cancelación de un plan
            turístico deben hacerse a más tardar en los 30 días calendario siguientes a su
            reclamación. La demora de un prestador no amplía los plazos que fija la ley.
          </P>
        </>
      ),
    },
    {
      id: 'como-solicitarlo',
      title: 'Cómo pedir un reembolso',
      body: (
        <P>
          Si el caso no se puede resolver desde la plataforma, la agencia escribe a{' '}
          <a href={`mailto:${op.email}`}>{op.email}</a> con el número de reserva, el motivo y los
          soportes. El viajero lo pide a la agencia que le vendió. Más información en{' '}
          <LegalLink to="pqr" />.
        </P>
      ),
    },
  ],
  sources: [
    source('ley300', 'arts. 63, 64 y 65'),
    source('decreto1074', 'arts. 2.2.4.3.2.3, 2.2.4.3.2.4 y 2.2.4.3.2.6'),
    source('ley1480', 'arts. 47 y 51'),
    source('ley2439', 'art. 3'),
    source('decreto587'),
    source('rac3'),
  ],
};
