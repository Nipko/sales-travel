import {
  Activity,
  BarChart3,
  Building2,
  Calendar,
  CalendarCheck,
  Car,
  CreditCard,
  FileText,
  Gauge,
  History,
  Home,
  Hotel,
  KeyRound,
  LayoutDashboard,
  Lock,
  MapPin,
  MessageSquareWarning,
  Network,
  Package,
  Plane,
  Plug,
  Scale,
  Settings,
  Settings2,
  ShieldCheck,
  Ticket,
  Shield,
  UserCog,
  UserRound,
  Users,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import type { Route } from 'next';
import { isAdminRole } from './roles';
import { navForViewer, type Viewer } from './viewer';

export interface NavItem {
  label: string;
  href: Route;
  icon: LucideIcon;
  /** Un contador al lado (lo que espera acción); el menú lo lee con `useNavBadges`. */
  badge?: NavBadge;
}

/** Los contadores que sabe pintar el menú. */
export type NavBadge = 'pendingDeposits';

export const operationsNav: NavItem[] = [
  { label: 'Inicio', href: '/', icon: Home },
  { label: 'Vuelos', href: '/cotizaciones', icon: Plane },
  { label: 'Hoteles', href: '/hoteles', icon: Hotel },
  { label: 'Autos', href: '/autos', icon: Car },
  { label: 'Actividades', href: '/actividades', icon: Ticket },
  { label: 'Paquetes', href: '/paquetes', icon: Package },
  { label: 'Oficinas', href: '/autos/oficinas', icon: MapPin },
  { label: 'Reporte autos', href: '/autos/reporte', icon: FileText },
  { label: 'Mis Reservas', href: '/reservas', icon: Calendar },
];

export const managementNav: NavItem[] = [
  { label: 'Clientes', href: '/clientes', icon: Users },
  { label: 'Cartera B2B', href: '/carteras', icon: Wallet },
  { label: 'Reportes', href: '/reportes', icon: BarChart3 },
];

export const adminNav: NavItem[] = [
  { label: 'Mi Red', href: '/red', icon: Network },
  { label: 'Proveedores (GDS)', href: '/admin/proveedores', icon: KeyRound },
  { label: 'Mi Agencia', href: '/configuracion', icon: Settings },
  { label: 'Equipo (Usuarios)', href: '/admin/usuarios', icon: Shield },
];

/**
 * La propia cuenta: el perfil (tu nombre) y la seguridad (2FA, contraseña, dispositivos). Va aparte
 * de adminNav porque no es administración de la agencia: la usa cualquier usuario, incluido un
 * vendedor.
 */
export const accountNav: NavItem[] = [
  { label: 'Perfil', href: '/configuracion/perfil', icon: UserRound },
  { label: 'Seguridad', href: '/configuracion/seguridad', icon: Lock },
];

/**
 * La consola de la plataforma, sólo del superadmin, agrupada por TAREA (founder 2026-11-12): antes
 * era una lista de diez entradas más la Administración de la agencia, con dobles que confundían
 * («Proveedores» y «Proveedores (GDS)», «Usuarios» y «Equipo»). Salud va primero: es lo que dice si
 * algo está roto (un proveedor que dejó de traer resultados).
 */
export const platformGroups: readonly NavSection[] = [
  {
    label: 'Plataforma',
    items: [
      // Lo primero: qué está roto o espera a alguien, y los pendientes del proyecto (founder 2026-11-19).
      { label: 'Estado', href: '/admin/plataforma/estado', icon: Gauge },
      { label: 'Salud', href: '/admin/plataforma/salud', icon: Activity },
      { label: 'Resumen', href: '/admin/plataforma/resumen', icon: LayoutDashboard },
      // Quién hizo qué, dónde y cuándo, en toda la plataforma.
      { label: 'Actividad', href: '/admin/plataforma/actividad', icon: History },
      // Lo que corre solo: el barrido de post-venta, la conciliación y los catálogos.
      { label: 'Sistema', href: '/admin/plataforma/sistema', icon: Settings2 },
    ],
  },
  {
    label: 'Red',
    items: [
      { label: 'Agencias', href: '/admin/tenants', icon: Building2 },
      // Las reservas de toda la red. Mis Reservas no: la plataforma no vende y no tiene reservas propias.
      { label: 'Reservas', href: '/admin/plataforma/reservas', icon: CalendarCheck },
      {
        label: 'Carteras',
        href: '/admin/plataforma/carteras',
        icon: Wallet,
        badge: 'pendingDeposits',
      },
      // Las peticiones, quejas y reclamos del formulario público, con su plazo legal.
      { label: 'PQR', href: '/admin/plataforma/pqr', icon: MessageSquareWarning },
    ],
  },
  {
    label: 'Proveedores',
    items: [
      // Fuera de `/admin/proveedores` a propósito: el sidebar marca activo por prefijo y esa ruta es
      // la de las credenciales (abajo, con la plataforma activa).
      { label: 'Activación', href: '/admin/plataforma/proveedores', icon: Plug },
      // Lo que ofrece cada API para pagar, y su interruptor para toda la plataforma.
      { label: 'Formas de pago', href: '/admin/plataforma/formas-de-pago', icon: CreditCard },
      // Qué proveedores y formas de pago puede usar cada nodo: perfiles y reglas globales.
      { label: 'Gobierno', href: '/admin/plataforma/gobierno', icon: Scale },
    ],
  },
  {
    label: 'Acceso',
    items: [
      { label: 'Usuarios', href: '/admin/plataforma/usuarios', icon: UserCog },
      // Quién es superadmin (pleno o supervisado) y las solicitudes que esperan a un pleno.
      { label: 'Superadmins', href: '/admin/plataforma/superadmins', icon: ShieldCheck },
    ],
  },
];

/** Todas las pantallas de la consola, en orden: la paleta (⌘K) y los contadores las leen planas. */
export const superAdminNav: NavItem[] = platformGroups.flatMap((group) => group.items);

/**
 * Con la plataforma ACTIVA, lo de «Administración» que sí sirve se integra a la consola y lo demás
 * se va: «Mi Red» y «Equipo» repetían Agencias y Usuarios. Las credenciales de la plataforma
 * (sus cuentas de Sabre, TBO…) van con los proveedores, y sus ajustes con la plataforma.
 */
function platformConsole(platformActive: boolean): NavSection[] {
  if (!platformActive) return platformGroups.map((g) => ({ ...g, items: [...g.items] }));
  return platformGroups.map((group) => {
    if (group.label === 'Proveedores') {
      return {
        ...group,
        items: [
          ...group.items,
          { label: 'Credenciales', href: '/admin/proveedores', icon: KeyRound },
        ],
      };
    }
    if (group.label === 'Plataforma') {
      return {
        ...group,
        items: [...group.items, { label: 'Ajustes', href: '/configuracion', icon: Settings }],
      };
    }
    return { ...group, items: [...group.items] };
  });
}

/** ¿Ve la sección Administración (Mi Red, Mi Agencia, Equipo…) con este rol en la agencia activa? */
export function seesAdministration(role: string | undefined): boolean {
  return isAdminRole(role);
}

/** Mis Reservas: las reservas del tenant activo. */
const MY_ORDERS_HREF = '/reservas';

export interface NavSection {
  label: string;
  items: NavItem[];
}

/**
 * Las secciones del menú que ve este usuario con el rol de la agencia activa. La misma lista para
 * el sidebar y para la paleta de comandos (⌘K): si no, una ofrecía pantallas que la otra no.
 */
export function navSections(role: string | undefined, viewer: Viewer): NavSection[] {
  // La consola es de la PERSONA superadmin, esté en el nodo que esté (H12, docs/platform/16): el API
  // la autoriza por identidad. Lo que depende del nodo activo (Mis Reservas, Gestión) sigue el rol.
  const platform = role === 'superadmin';
  const seesConsole = viewer.superadmin || platform;
  // El superadmin no vende: sin Buscar/Cotizar, Hoteles ni Autos (lib/viewer.ts). Con la plataforma
  // activa tampoco Mis Reservas: su tenant no tiene reservas, las de la red están en Plataforma.
  const operations = navForViewer(operationsNav, viewer).filter(
    (item) => !platform || item.href !== MY_ORDERS_HREF,
  );
  const sections: NavSection[] = [
    { label: 'Operaciones', items: operations },
    // La plataforma va primero entre lo suyo; Gestión (Clientes, Cartera B2B, Reportes) mostraría
    // los datos del tenant de la plataforma, que no vende: vacíos.
    ...(seesConsole ? platformConsole(platform) : []),
    ...(platform ? [] : [{ label: 'Gestión', items: managementNav }]),
  ];
  // Con la plataforma activa, su Administración ya está dentro de la consola (Credenciales, Ajustes).
  if (seesAdministration(role) && !platform) {
    sections.push({ label: 'Administración', items: adminNav });
  }
  // La seguridad de la propia cuenta no es administración: la ve cualquiera.
  sections.push({ label: 'Mi cuenta', items: accountNav });
  return sections;
}
