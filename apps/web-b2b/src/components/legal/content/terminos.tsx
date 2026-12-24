import { PLATFORM_OPERATOR as op } from '../../../lib/legal/company';
import { LegalLink, List, P } from '../prose';
import { source } from './sources';
import type { LegalContent } from './types';

export const TERMINOS: LegalContent = {
  intro: (
    <P>
      Estos términos regulan el uso de la plataforma por parte de las agencias de viajes afiliadas.
      Los acuerdos particulares que Planetour firme con una agencia prevalecen en lo que traten
      expresamente.
    </P>
  ),
  sections: [
    {
      id: 'quienes-somos',
      title: 'Quiénes somos',
      body: (
        <>
          <P>
            {op.name}, {op.taxIdLabel} {op.taxId}, con Registro Nacional de Turismo{' '}
            {op.tourismRegistry}, es una agencia de viajes mayorista y consolidadora aérea
            domiciliada en {op.address}, {op.city}. Opera esta plataforma y es su contacto{' '}
            <a href={`mailto:${op.email}`}>{op.email}</a>.
          </P>
          <P>
            La plataforma es una herramienta de trabajo para agencias: no es una tienda abierta al
            público. El viajero contrata con su agencia.
          </P>
        </>
      ),
    },
    {
      id: 'acceso',
      title: 'Acceso y cuentas',
      body: (
        <>
          <P>
            Se ingresa por invitación o con una cuenta creada por un administrador. Cada agencia
            define quién de su equipo entra y con qué permisos, y mantiene al día sus datos y los
            registros que la ley le exija para operar.
          </P>
          <List
            items={[
              'Las credenciales son personales: no se comparten.',
              'La agencia responde por las operaciones que hagan sus usuarios y avisa pronto si sospecha un uso indebido.',
              'Los administradores deben activar la verificación en dos pasos.',
              'La sesión se cierra tras un tiempo de inactividad.',
            ]}
          />
        </>
      ),
    },
    {
      id: 'cotizaciones-y-reservas',
      title: 'Cotizaciones, reservas y emisión',
      body: (
        <>
          <P>
            Una cotización no reserva cupo ni congela el precio. Hasta la confirmación, la
            disponibilidad, la tarifa, los impuestos y las condiciones dependen del prestador.
          </P>
          <P>
            Los paquetes que se arman en la plataforma son cotizaciones: cada servicio se reserva,
            confirma y cancela por separado.
          </P>
          <P>
            Reservar un vuelo no es emitirlo. Si el tiquete no se emite dentro del plazo de la
            aerolínea, ella puede cancelar la reserva. Los avisos de vencimiento que envía la
            plataforma son una ayuda y no reemplazan el control de la agencia.
          </P>
          <P>Antes de confirmar o emitir, la agencia revisa:</P>
          <List
            items={[
              'Nombres y documentos, tal como aparecen en el documento de viaje.',
              'Fechas, horarios e itinerario.',
              'Reglas de la tarifa: equipaje, cambios, cancelación y reembolso.',
              'Cargos que se pagan en el destino.',
            ]}
          />
        </>
      ),
    },
    {
      id: 'obligaciones-de-la-agencia',
      title: 'Lo que le corresponde a la agencia',
      body: (
        <List
          items={[
            'Informar al viajero, antes de contratar, qué incluye y qué no incluye el servicio, sus condiciones, los documentos y los requisitos migratorios y de salud conocidos.',
            'Entregarle un comprobante de lo contratado.',
            'Contar con la autorización del viajero para tratar sus datos y compartirlos con los prestadores.',
            'Atender las solicitudes de sus clientes y trasladar a Planetour las que dependan de ella.',
          ]}
        />
      ),
    },
    {
      id: 'obligaciones-de-planetour',
      title: 'Lo que le corresponde a Planetour',
      body: (
        <List
          items={[
            'Mostrar las condiciones que informa cada prestador antes de reservar.',
            'Poner a disposición los datos y documentos de los servicios confirmados.',
            'Gestionar ante los prestadores las incidencias de lo reservado por la plataforma.',
            'Responder por sus propias obligaciones y por las que la ley le asigne junto con la agencia vendedora.',
          ]}
        />
      ),
    },
    {
      id: 'suspension',
      title: 'Suspensión del acceso',
      body: (
        <P>
          Planetour o quien administra la red de la agencia puede suspender un acceso ante un riesgo
          de seguridad o un incumplimiento. La suspensión no elimina los derechos adquiridos sobre
          reservas vigentes; para gestionarlas durante ese tiempo, la agencia escribe a{' '}
          <a href={`mailto:${op.email}`}>{op.email}</a>.
        </P>
      ),
    },
    {
      id: 'documentos-relacionados',
      title: 'Documentos relacionados',
      body: (
        <List
          items={[
            <LegalLink key="1" to="tarifas-y-pagos" />,
            <LegalLink key="2" to="cancelaciones-y-reembolsos" />,
            <LegalLink key="3" to="responsabilidad" />,
            <LegalLink key="4" to="privacidad" />,
          ]}
        />
      ),
    },
    {
      id: 'cambios',
      title: 'Cambios y ley aplicable',
      body: (
        <P>
          Los cambios se publican en esta página con una nueva versión y fecha, y se aplican a las
          operaciones posteriores. Rige la ley colombiana. Nada de lo escrito aquí limita derechos
          irrenunciables del consumidor.
        </P>
      ),
    },
  ],
  sources: [
    source('decreto1074', 'arts. 2.2.4.3.1.6, 2.2.4.3.1.7 y 2.2.4.3.2.1'),
    source('ley1480', 'arts. 2 y 50'),
    source('ley1558', 'art. 30'),
  ],
};
