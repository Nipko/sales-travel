import { AUTHORITIES, PLATFORM_OPERATOR as op } from '../../../lib/legal/company';
import { External, LegalLink, List, P, Table } from '../prose';
import { source } from './sources';
import type { LegalContent } from './types';

export const PRIVACIDAD: LegalContent = {
  intro: (
    <P>
      Esta política explica cómo se tratan los datos personales en la plataforma: los de las
      personas que trabajan en las agencias y los de los viajeros para quienes se cotiza o reserva.
    </P>
  ),
  sections: [
    {
      id: 'responsable',
      title: 'Quién responde por los datos',
      body: (
        <>
          <List
            items={[
              `${op.name}, ${op.taxIdLabel} ${op.taxId}`,
              `${op.address}, ${op.city}`,
              <>
                Correo: <a href={`mailto:${op.email}`}>{op.email}</a>
              </>,
              `Teléfono: ${op.phone}`,
            ]}
          />
          <P>
            Planetour es responsable de los datos de las cuentas y de los tratamientos que decide.
            La agencia es responsable de los datos de sus clientes y viajeros; Planetour los trata
            para prestarle el servicio.
          </P>
        </>
      ),
    },
    {
      id: 'datos-y-finalidades',
      title: 'Qué datos tratamos y para qué',
      body: (
        <Table
          caption="Datos personales por tipo de titular y finalidad"
          head={['Titular', 'Datos', 'Para qué']}
          rows={[
            [
              'Usuarios de las agencias',
              'Nombre, correo, rol, dirección IP, navegador y registro de las acciones que hacen.',
              'Dar acceso, proteger la cuenta, dejar constancia de las operaciones y enviar avisos del servicio.',
            ],
            [
              'Clientes de las agencias',
              'Nombre, contacto, documento, fecha de nacimiento, género, nacionalidad, dirección, preferencias y datos de facturación.',
              'Cotizar, facturar y llevar la relación de la agencia con su cliente.',
            ],
            [
              'Viajeros',
              'Nombre, documento, fecha de nacimiento, género, nacionalidad, contacto, número de viajero frecuente e itinerario.',
              'Reservar, emitir, modificar o cancelar los servicios y atender incidencias.',
            ],
          ]}
        />
      ),
    },
    {
      id: 'autorizacion',
      title: 'Autorización',
      body: (
        <>
          <P>
            El tratamiento requiere la autorización previa e informada del titular, salvo en los
            casos que exceptúa la ley. La agencia que registra datos de un viajero debe tener esa
            autorización e informarle para qué se usan y con quién se comparten.
          </P>
          <P>La plataforma no usa estos datos para enviar publicidad.</P>
        </>
      ),
    },
    {
      id: 'datos-sensibles',
      title: 'Datos sensibles y de menores de edad',
      body: (
        <>
          <P>
            Una solicitud de silla de ruedas o de comida especial puede revelar datos de salud o de
            creencias. Darla es voluntario: sólo se registra si el viajero la necesita, y se
            comunica a la aerolínea para que preste la asistencia.
          </P>
          <P>
            Los datos de niños, niñas y adolescentes se tratan sólo para gestionar su viaje, con la
            autorización de su representante legal y en respeto de su interés superior.
          </P>
        </>
      ),
    },
    {
      id: 'con-quien-se-comparten',
      title: 'Con quién se comparten',
      body: (
        <>
          <P>Se comparte lo que cada uno necesita para cumplir su parte:</P>
          <List
            items={[
              'Aerolíneas y sistemas de distribución aérea.',
              'Hoteles, arrendadoras de vehículos, operadores de actividades e intermediarios que los contratan.',
              'Proveedores de tecnología que alojan la plataforma, la protegen o entregan sus correos.',
              'Autoridades, cuando la ley lo ordena.',
            ]}
          />
          <P>
            Varios de ellos están fuera de Colombia, según el destino y el servicio reservado. Las
            transferencias y transmisiones internacionales se rigen por la ley colombiana de
            protección de datos.
          </P>
          <P>
            Los datos de cada agencia se mantienen separados de los de las demás. El personal
            autorizado de Planetour puede consultar una reserva para dar soporte, y esa consulta
            queda registrada.
          </P>
        </>
      ),
    },
    {
      id: 'seguridad',
      title: 'Seguridad',
      body: (
        <List
          items={[
            'Usuario individual y permisos según el rol.',
            'Verificación en dos pasos obligatoria para administradores.',
            'Bloqueo temporal tras varios intentos fallidos y cierre por inactividad.',
            'Registro de las acciones sensibles.',
          ]}
        />
      ),
    },
    {
      id: 'conservacion',
      title: 'Cuánto tiempo se conservan',
      body: (
        <P>
          Los datos y las bases que los contienen se conservan mientras sean necesarios para las
          finalidades descritas y para cumplir las obligaciones legales, contables y contractuales
          que correspondan. Cuando dejan de serlo, el titular puede pedir que se supriman, como se
          explica más abajo.
        </P>
      ),
    },
    {
      id: 'derechos',
      title: 'Tus derechos',
      body: (
        <List
          items={[
            'Conocer, actualizar y rectificar tus datos.',
            'Pedir prueba de la autorización que diste.',
            'Saber qué uso se les ha dado.',
            'Revocar la autorización o pedir que se supriman, cuando proceda.',
            'Acceder a ellos en forma gratuita.',
            <>
              Presentar una queja ante la{' '}
              <External href={AUTHORITIES.sic.url}>{AUTHORITIES.sic.name}</External>, después de
              haber hecho la consulta o el reclamo ante nosotros.
            </>,
          ]}
        />
      ),
    },
    {
      id: 'como-ejercerlos',
      title: 'Cómo ejercerlos',
      body: (
        <>
          <P>
            Escribe a <a href={`mailto:${op.email}`}>{op.email}</a> con tu nombre, tu
            identificación, una dirección o correo de respuesta y lo que solicitas. Si reclamas,
            describe los hechos y adjunta los documentos que quieras hacer valer. Podemos pedirte
            que acredites tu identidad o representación.
          </P>
          <Table
            caption="Plazos de respuesta de consultas y reclamos de datos personales"
            head={['Solicitud', 'Plazo', 'Prórroga']}
            rows={[
              [
                'Consulta',
                '10 días hábiles desde que se recibe.',
                'Hasta 5 días hábiles más, informando el motivo.',
              ],
              [
                'Reclamo',
                '15 días hábiles desde el día siguiente al recibo.',
                'Hasta 8 días hábiles más, informando el motivo.',
              ],
            ]}
          />
          <P>
            Si el reclamo está incompleto, pediremos lo que falte dentro de los 5 días siguientes.
            Si pasan dos meses sin respuesta, se entiende que desististe. Si no nos corresponde, lo
            trasladaremos en máximo 2 días hábiles y te avisaremos.
          </P>
          <P>Si eres viajero, también puedes dirigirte a la agencia que te vendió el servicio.</P>
        </>
      ),
    },
    {
      id: 'vigencia',
      title: 'Vigencia y cambios',
      body: (
        <P>
          La fecha de vigencia aparece al inicio de esta página. Los cambios sustanciales se
          comunican antes de aplicarlos. Sobre las cookies, consulta la <LegalLink to="cookies" />.
        </P>
      ),
    },
  ],
  sources: [
    source('ley1581', 'arts. 8, 9, 14, 15 y 16'),
    source('decreto1074', 'arts. 2.2.2.25.2.8 y 2.2.2.25.3.1'),
  ],
};
