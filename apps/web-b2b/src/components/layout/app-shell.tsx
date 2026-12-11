import type { AgencyOption } from '../../lib/agencies';
import { brandStyleSheet } from '../../lib/brand-tokens';
import { ANONYMOUS_VIEWER, type Viewer } from '../../lib/viewer';
import { AgencySwitcherProvider } from './agency-switcher';
import { AnnouncementBanner } from './announcement-banner';
import { BrowserStorageScope } from './browser-storage-scope';
import { SessionGuard } from './session-guard';
import type { SessionSnapshot } from './session-guard-state';
import { Sidebar } from './sidebar';
import { Topbar } from './topbar';
import { ViewerProvider } from './viewer-context';

interface TenantBranding {
  logoUrl: string | null;
  primaryColor: string | null;
  accentColor: string | null;
}

interface AppShellProps {
  children: React.ReactNode;
  userEmail?: string;
  /** El nombre visible de la persona; sin él, la barra muestra el correo. */
  userName?: string;
  tenantName?: string;
  tenantSlug?: string;
  role?: string;
  branding?: TenantBranding;
  /** Quién mira: decide si se ofrecen las pantallas de venta (el superadmin no vende). */
  viewer?: Viewer;
  /**
   * El estado de la sesión (`GET /auth/session`) que leyó el layout: la guardia arranca sabiendo
   * la inactividad y el vencimiento, sin esperar al primer ping.
   */
  session?: SessionSnapshot | null;
  /** Las agencias del usuario para el selector (topbar, drawer móvil y ⌘K). */
  agencies?: AgencyOption[];
  /**
   * Usuario + agencia: el alcance de lo que las pantallas guardan en `localStorage`
   * (`lib/storage-scope.ts`). Sin él no se guarda nada.
   */
  storageScope?: string;
}

/**
 * Los colores de la agencia como hoja de estilo con alcance :root, en vez de un style inline. Dos
 * razones: los Portals de React (toasts, diálogos) se montan fuera del árbol del shell y con el
 * style inline se quedaban con los colores de la plataforma; y así se derivan hover y foreground
 * del color elegido en lugar de repetir el mismo hex (ver brand-tokens.ts).
 *
 * Exportada para la pantalla de enrolamiento de 2FA, que se dibuja sin el shell pero con la marca.
 * Vive acá porque es uno de los dos lugares autorizados a inyectar HTML (ver
 * `rate-conditions.guard.test.ts`): el contenido son colores ya validados, nunca texto de nadie.
 */
export function BrandStyle({ branding }: { branding?: TenantBranding }) {
  const brandCss = brandStyleSheet(branding?.primaryColor, branding?.accentColor);
  return brandCss ? <style dangerouslySetInnerHTML={{ __html: brandCss }} /> : null;
}

export function AppShell({
  children,
  userEmail,
  userName,
  tenantName,
  tenantSlug,
  role,
  branding,
  viewer = ANONYMOUS_VIEWER,
  session = null,
  agencies = [],
  storageScope,
}: AppShellProps) {
  const shell = (
    // `h-dvh` + `overflow-hidden`, NO `min-h-screen`: con `min-h-screen` el contenedor crece
    // con el contenido, así que quien scrollea es el documento entero y el sidebar se va con
    // él. El `overflow-y-auto` del `<main>` no salvaba nada porque `main` no tenía altura
    // acotada de la que desbordar. Acotando la raíz a la altura de la ventana, el único que
    // scrollea es `main` y el menú se queda quieto, que es lo que hace un shell de aplicación.
    //
    // `dvh` y no `vh`: en móvil la barra de direcciones del navegador se recoge al scrollear y
    // `100vh` cuenta la ventana SIN recoger, así que el shell quedaba más alto que la pantalla
    // y volvía a aparecer un scroll del documento — el fallo original, disfrazado.
    //
    // `relative` acá y en `<main>`: sin un ancestro posicionado, el bloque contenedor de todo
    // `position: absolute` —los `sr-only` de cada tarjeta, por ejemplo— es el documento. Esos
    // elementos no los recorta el `overflow` de `main` ni el de acá, y se quedan en el lugar que
    // tendrían en la lista: con 40 hoteles el documento medía 8.300 px y, al terminar la lista,
    // la rueda seguía por una franja en blanco que se llevaba el menú y la barra.
    <div className="relative flex h-dvh overflow-hidden bg-[var(--color-bg)]">
      <BrandStyle branding={branding} />
      <BrowserStorageScope scope={storageScope} />
      <Sidebar
        role={role}
        tenantName={tenantName}
        tenantSlug={tenantSlug}
        logoUrl={branding?.logoUrl ?? undefined}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar
          userEmail={userEmail}
          userName={userName}
          tenantName={tenantName}
          tenantSlug={tenantSlug}
          logoUrl={branding?.logoUrl ?? undefined}
          role={role}
        />
        {/* Los anuncios de la plataforma (0079). Con `key` por nodo: al cambiar de agencia se vuelven
            a pedir, porque cada nodo ve los suyos. */}
        <AnnouncementBanner key={tenantSlug ?? ''} />
        {/* `min-h-0` es obligatorio, no cosmético: un item de flex column arranca con
            `min-height: auto` y se niega a encoger por debajo de su contenido, con lo que
            `overflow-y-auto` nunca llega a desbordar y el scroll se escapa otra vez al padre. */}
        {/* `key` por nodo, como los anuncios: al cambiar de agencia `router.refresh()` conserva el
            estado del cliente, y Configuración guardaba el nombre, la moneda o la marca de la agencia
            anterior sobre la nueva. Remontar la página descarta ese estado. */}
        <main key={tenantSlug ?? ''} className="relative min-h-0 flex-1 overflow-y-auto">
          {children}
        </main>
      </div>
      <SessionGuard initial={session} />
    </div>
  );

  return (
    <ViewerProvider viewer={viewer}>
      <AgencySwitcherProvider agencies={agencies} role={role}>
        {shell}
      </AgencySwitcherProvider>
    </ViewerProvider>
  );
}
