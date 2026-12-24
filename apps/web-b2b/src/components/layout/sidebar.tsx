'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { navSections, type NavItem } from '../../lib/nav';
import { cn } from '../../lib/cn';
import { PLATFORM_OPERATOR } from '../../lib/legal/company';
import { LEGAL_PUBLICATION, type LegalPublication } from '../../lib/legal/publication';
import { BrandMark } from './brand-mark';
import { badgeLabel, badgeText, useNavBadges } from './nav-badges';
import { useViewer } from './viewer-context';

interface SidebarProps {
  role?: string;
  tenantName?: string;
  /** Identificador del tenant. Se muestra bajo el nombre: es dato real, no una etiqueta fija. */
  tenantSlug?: string;
  logoUrl?: string;
  /** Debajo de la marca: el drawer móvil pone ahí el cambio de agencia. */
  brandAccessory?: ReactNode;
}

function NavLink({ item, active, count }: { item: NavItem; active: boolean; count?: number }) {
  const Icon = item.icon;
  const badge = badgeText(count);
  return (
    <Link
      href={item.href}
      className={cn(
        'group relative flex items-center gap-3 rounded-lg px-3.5 py-2.5 text-xs font-medium transition-all duration-200',
        active
          ? 'bg-white/[0.06] text-white font-semibold shadow-sm'
          : 'text-slate-400 hover:text-white hover:bg-white/[0.03]',
      )}
    >
      {/* Active Indicator Bar */}
      {active && (
        <span
          className="absolute left-0 top-1/2 -translate-y-1/2 h-5 w-0.5 rounded-r bg-[var(--color-primary)]"
          aria-hidden="true"
        />
      )}

      <Icon
        className={cn(
          'size-4 shrink-0 transition-transform duration-200 group-hover:scale-105',
          active ? 'text-[var(--color-primary)]' : 'text-slate-500 group-hover:text-slate-300',
        )}
      />
      <span>{item.label}</span>
      {badge !== undefined && item.badge !== undefined && count !== undefined ? (
        <span className="ml-auto inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--color-primary)] px-1.5 text-[10px] font-semibold tabular-nums text-[var(--color-primary-fg)]">
          <span aria-hidden="true">{badge}</span>
          <span className="sr-only">, {badgeLabel(item.badge, count)}</span>
        </span>
      ) : null}
    </Link>
  );
}

/**
 * El pie del panel, en su versión discreta: quién opera la plataforma y dónde están los documentos
 * legales. Va en el menú y no debajo de cada pantalla para no quitarle alto al área de trabajo; el
 * drawer móvil lo comparte. Arriba del menú sigue la marca de la agencia: acá Planetour aparece sólo
 * como operador, que es con quien la agencia tiene los términos.
 */
export function PanelFooter({
  publication = LEGAL_PUBLICATION,
}: {
  publication?: LegalPublication;
}) {
  return (
    <footer className="space-y-1 border-t border-slate-800/60 px-5 py-3 text-[11px] text-slate-400">
      <p>
        Operado por {PLATFORM_OPERATOR.name}{' '}
        <span className="whitespace-nowrap">
          {PLATFORM_OPERATOR.tourismRegistryLabel} {PLATFORM_OPERATOR.tourismRegistry}
        </span>
      </p>
      <div className="flex items-center justify-between gap-3">
        {publication.visible ? (
          <Link
            href="/legal"
            className="-mx-1 rounded px-1 py-1.5 font-medium text-slate-300 underline-offset-4 hover:text-white hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
          >
            Información legal
          </Link>
        ) : (
          <span>Planetour Cloud</span>
        )}
        <Link
          href="/pqr"
          className="rounded px-1 py-1.5 font-medium text-slate-300 underline-offset-4 hover:text-white hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
        >
          PQR
        </Link>
        <span className="font-mono text-[10px]">v0.2.0</span>
      </div>
    </footer>
  );
}

/**
 * Contenido del sidebar, sin el contenedor.
 *
 * Se comparte entre el `<aside>` de escritorio y el drawer móvil, para que la navegación
 * no se duplique y no se desincronice. Bajo 1024px el aside está oculto y, hasta ahora,
 * no había ninguna alternativa: la app se quedaba sin navegación.
 */
export function SidebarContent({
  role,
  tenantName,
  tenantSlug,
  logoUrl,
  brandAccessory,
}: SidebarProps) {
  const pathname = usePathname();
  const isActive = (href: string) => (href === '/' ? pathname === '/' : pathname.startsWith(href));
  const sections = navSections(role, useViewer());
  const badges = useNavBadges(role);

  return (
    <>
      {/* Marca de la agencia. Es el enlace al inicio: el gesto que todo el mundo intenta. */}
      <Link
        href="/"
        aria-label={`${tenantName ?? 'Sales-Travel'} — ir al inicio`}
        aria-current={isActive('/') ? 'page' : undefined}
        className={cn(
          'group flex h-[4.5rem] items-center gap-3 border-b border-slate-800/60 px-4',
          'transition-colors duration-200 hover:bg-white/[0.04]',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-primary)]',
        )}
      >
        <BrandMark
          tenantName={tenantName}
          logoUrl={logoUrl}
          size="lg"
          tone="onDark"
          className="transition-transform duration-200 group-hover:scale-[1.03]"
        />
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-[15px] font-bold leading-tight tracking-tight text-white">
            {tenantName ?? 'Sales-Travel'}
          </span>
          {/* El identificador REAL del tenant, no una etiqueta fija igual para toda la red. */}
          <span className="mt-1 truncate text-[10px] font-semibold uppercase leading-none tracking-wider text-slate-400">
            {tenantSlug ?? 'Agencia B2B'}
          </span>
        </span>
      </Link>

      {brandAccessory}

      {/* Navigation Links */}
      <nav className="min-h-0 flex-1 space-y-6 overflow-y-auto px-3.5 py-6">
        {sections.map((section) => (
          <div key={section.label} className="space-y-1.5">
            <p className="px-3.5 text-[9px] font-bold uppercase tracking-widest text-slate-400">
              {section.label}
            </p>
            <ul className="space-y-1">
              {section.items.map((item) => (
                <li key={item.href}>
                  <NavLink
                    item={item}
                    active={isActive(item.href)}
                    count={item.badge === undefined ? undefined : badges[item.badge]}
                  />
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>

      <PanelFooter />
    </>
  );
}

/** Sidebar fijo de escritorio. En móvil se usa MobileNav con el mismo contenido. */
export function Sidebar(props: SidebarProps) {
  return (
    <aside className="hidden lg:flex w-60 shrink-0 flex-col border-r border-slate-800/60 bg-[var(--color-navy-dark)] text-slate-300">
      <SidebarContent {...props} />
    </aside>
  );
}
