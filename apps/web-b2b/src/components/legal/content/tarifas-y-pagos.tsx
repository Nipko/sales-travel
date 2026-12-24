import { PLATFORM_OPERATOR as op } from '../../../lib/legal/company';
import { LegalLink, List, P } from '../prose';
import { source } from './sources';
import type { LegalContent } from './types';

export const TARIFAS: LegalContent = {
  intro: (
    <P>
      Cómo se forman los precios que ve la agencia, qué cargos pueden pagarse aparte y cómo se paga
      lo que se reserva.
    </P>
  ),
  sections: [
    {
      id: 'como-se-forma-el-precio',
      title: 'Cómo se forma el precio',
      body: (
        <>
          <P>
            El precio reúne la tarifa del prestador, los impuestos y cargos que éste informa y los
            márgenes comerciales configurados en la red de la agencia. Se muestra en la moneda en
            que se va a reservar.
          </P>
          <P>
            Los precios que ve la agencia son comerciales, entre empresas. La agencia define el
            precio final para su cliente.
          </P>
        </>
      ),
    },
    {
      id: 'cambios-de-precio',
      title: 'Cambios de precio',
      body: (
        <P>
          El prestador puede cambiar una tarifa hasta la confirmación. En vuelos y hoteles, la
          plataforma vuelve a consultar el precio antes de reservar. Si subió, la reserva no se hace
          al precio nuevo sin que la agencia lo acepte.
        </P>
      ),
    },
    {
      id: 'cargos-aparte',
      title: 'Cargos que se pagan aparte',
      body: (
        <>
          <P>
            Algunos servicios tienen cargos que el viajero paga directamente en el destino y que no
            están en el precio de la reserva. Cuando el prestador los informa, la plataforma los
            muestra antes de reservar. Por ejemplo:
          </P>
          <List
            items={[
              'Impuestos de ciudad o cargos del hotel.',
              'Seguros, conductor adicional o depósito en el mostrador de la arrendadora.',
              'Equipaje, sillas u otros servicios que se compran a la aerolínea.',
            ]}
          />
          <P>Cualquier otro cargo de gestión se informa antes de que la agencia lo acepte.</P>
        </>
      ),
    },
    {
      id: 'cartera',
      title: 'Cartera y cupo',
      body: (
        <>
          <P>
            La mayoría de las reservas se pagan con la cartera de la agencia: su saldo y, si lo
            tiene aprobado, su cupo de crédito. Hay una cartera por moneda.
          </P>
          <List
            items={[
              'Al reservar, el valor se retiene. Al confirmarse, pasa a ser un cargo.',
              'Un depósito informado por la agencia suma saldo sólo cuando lo aprueba quien financia su cartera.',
              'El cupo, su plazo y sus condiciones se acuerdan por separado. Afiliarse no da derecho a crédito.',
            ]}
          />
          <P>
            En algunas aerolíneas el pago se hace directamente a ellas, con los medios que
            habiliten, y no pasa por la cartera.
          </P>
        </>
      ),
    },
    {
      id: 'tarjetas',
      title: 'Tarjetas',
      body: (
        <P>
          La plataforma no tiene una pasarela propia de pago con tarjeta. Nunca envíes a Planetour
          números de tarjeta, códigos de seguridad ni contraseñas por correo o WhatsApp.
        </P>
      ),
    },
    {
      id: 'ajustes',
      title: 'Ajustes posteriores',
      body: (
        <P>
          Si una aerolínea o un prestador cobra un ajuste después de la venta —por ejemplo, una nota
          de débito de agencia (ADM) o una penalidad—, se informa a la agencia la causa y el
          soporte, y se define a quién corresponde según lo pactado y la ley.
        </P>
      ),
    },
    {
      id: 'precios-al-viajero',
      title: 'Precios que se anuncian al viajero',
      body: (
        <>
          <P>
            Quien anuncia un precio al público debe incluir todos los impuestos, tasas, cargos y
            sobrecargos que afecten el valor final, la moneda de pago, el tipo de cambio si el
            precio no está en pesos y su número de Registro Nacional de Turismo. Esa obligación es
            de quien publica la oferta.
          </P>
          <P>
            Para lo que ocurre al cancelar, consulta <LegalLink to="cancelaciones-y-reembolsos" />.
            Para preguntas sobre un cobro, escribe a <a href={`mailto:${op.email}`}>{op.email}</a>.
          </P>
        </>
      ),
    },
  ],
  sources: [
    source('ley1558', 'art. 30'),
    source('ley1480', 'art. 50'),
    source('decreto1074', 'art. 2.2.4.3.2.2'),
  ],
};
