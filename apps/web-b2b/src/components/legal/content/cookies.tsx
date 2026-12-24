import {
  SESSION_COOKIE,
  TENANT_COOKIE,
  TENANT_COOKIE_MAX_AGE_SECONDS,
  SESSION_FALLBACK_SECONDS,
  TRUSTED_DEVICE_COOKIE,
  TRUSTED_DEVICE_FALLBACK_SECONDS,
} from '../../../lib/session-cookies';
import { External, LegalLink, List, P, Table } from '../prose';
import type { LegalContent } from './types';

/* Nombres y plazos salen del código que escribe las cookies: si cambian, la política cambia con ellos. */
const days = (seconds: number) => `${seconds / 86_400} días`;
const hours = (seconds: number) => `${seconds / 3_600} horas`;

const code = (name: string) => <code className="font-mono text-[0.8125rem]">{name}</code>;

export const COOKIES: LegalContent = {
  intro: (
    <P>
      La plataforma sólo usa cookies propias y necesarias para funcionar. No usa cookies de
      publicidad ni de medición, y por eso no muestra un panel de preferencias.
    </P>
  ),
  sections: [
    {
      id: 'que-son',
      title: 'Qué son',
      body: (
        <P>
          Una cookie es un archivo pequeño que el sitio guarda en tu navegador y que éste le
          devuelve en cada visita. Permite, por ejemplo, que no tengas que ingresar en cada página.
        </P>
      ),
    },
    {
      id: 'cookies-que-usamos',
      title: 'Las que usamos',
      body: (
        <Table
          caption="Cookies de la plataforma"
          head={['Cookie', 'Para qué', 'Duración']}
          rows={[
            [
              code(SESSION_COOKIE),
              'Mantener tu sesión abierta después de ingresar.',
              `Hasta ${hours(SESSION_FALLBACK_SECONDS)}, o hasta que cierres sesión.`,
            ],
            [
              code(TENANT_COOKIE),
              'Recordar con qué agencia estás trabajando.',
              `${days(TENANT_COOKIE_MAX_AGE_SECONDS)}, o hasta que cierres sesión.`,
            ],
            [
              code(TRUSTED_DEVICE_COOKIE),
              'Reconocer un equipo que marcaste como de confianza, para no pedir el segundo paso en cada ingreso. Sólo existe si lo eliges.',
              `${days(TRUSTED_DEVICE_FALLBACK_SECONDS)}.`,
            ],
          ]}
        />
      ),
    },
    {
      id: 'almacenamiento-del-navegador',
      title: 'Otros datos en tu navegador',
      body: (
        <>
          <P>
            Además de las cookies, la plataforma guarda en el almacenamiento local de tu navegador:
          </P>
          <List
            items={[
              'El tema claro u oscuro.',
              'Los aeropuertos que buscaste hace poco.',
              'Tus últimas búsquedas y tarifas de hotel, y la última nacionalidad elegida.',
              'Los avisos que ocultaste.',
              'La hora de tu última actividad, para cerrar la sesión a tiempo en todas las pestañas.',
            ]}
          />
        </>
      ),
    },
    {
      id: 'terceros',
      title: 'Contenido de terceros',
      body: (
        <P>
          Los logos de las aerolíneas se cargan desde {code('images.kiwi.com')}, y el de una
          agencia, desde la dirección que ella configure. Al pedir la imagen, tu navegador le
          comunica a ese servicio tu dirección IP. La red que protege la plataforma, Cloudflare,
          puede usar cookies técnicas de seguridad; las describe en{' '}
          <External href="https://www.cloudflare.com/cookie-policy/">
            su política de cookies
          </External>
          .
        </P>
      ),
    },
    {
      id: 'como-borrarlas',
      title: 'Cómo borrarlas o bloquearlas',
      body: (
        <P>
          Puedes hacerlo desde la configuración de tu navegador. Si bloqueas las cookies, no podrás
          ingresar. Si algún día se usan cookies que no sean necesarias, se informará aquí y se
          pedirá tu autorización antes. El tratamiento de los datos personales se explica en la{' '}
          <LegalLink to="privacidad" />.
        </P>
      ),
    },
  ],
  sources: [],
};
