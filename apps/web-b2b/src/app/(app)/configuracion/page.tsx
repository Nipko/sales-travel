'use client';

import {
  Building2,
  Globe,
  Loader2,
  Palette,
  Save,
  ImageIcon,
  Users,
  Shield,
  AlertCircle,
  CheckCircle2,
} from 'lucide-react';
import { cloneElement, isValidElement, useEffect, useId, useState } from 'react';
import { Button } from '../../../components/ui/button';
import { Card, CardContent } from '../../../components/ui/card';
import { useAgencySwitcher } from '../../../components/layout/agency-switcher';
import { cn } from '../../../lib/cn';
import { seesAdministration } from '../../../lib/nav';
import { NoAccess } from '../../../components/layout/no-access';
import { TeamCard } from './_components/team-card';
import { SupportContactCard } from './_components/support-contact-card';
import { trimmedSupportContact } from './_components/support-contact';

// --- Types ---
interface TenantConfig {
  name: string;
  slug: string;
  countryCode: string;
  defaultCurrency: string;
  defaultLanguage: string;
}

interface Branding {
  logoUrl: string | null;
  primaryColor: string | null;
  accentColor: string | null;
  supportEmail: string | null;
  supportPhone: string | null;
}

// --- Constants ---
const TABS = [
  { id: 'general', label: 'General', icon: Building2 },
  { id: 'branding', label: 'Marca', icon: Palette },
  { id: 'domain', label: 'Dominio', icon: Globe },
  { id: 'team', label: 'Equipo', icon: Users },
] as const;

type TabId = (typeof TABS)[number]['id'];

const COLOR_PRESETS = [
  '#e37b23', // Naranja Planetour Premium
  '#2563eb', // Azul Vercel
  '#7c3aed', // Púrpura Linear
  '#059669', // Esmeralda Stripe
  '#d97706', // Ámbar Cálido
  '#0f355c', // Azul Medianoche GDS
  '#4f46e5', // Índigo Moderno
  '#be185d', // Rosa Intenso
  '#0f766e', // Teal Elegante
  '#1e293b', // Grafito/Pizarra
];

/** El motivo que dio el servidor (`error` del BFF), o uno genérico (QA-H-06). */
async function motivoDe(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown; message?: unknown };
    const texto = typeof body.error === 'string' ? body.error : body.message;
    if (typeof texto === 'string' && texto.trim() !== '') return texto;
  } catch {
    // sin cuerpo legible
  }
  return res.status === 403
    ? 'Tu rol en esta agencia no permite cambiar sus ajustes.'
    : 'No se pudo guardar la configuración.';
}

// --- Page ---
export default function ConfiguracionPage() {
  const [selectedTab, setSelectedTab] = useState<TabId>('general');
  // Equipo sólo para quien administra la agencia activa: al resto no le sirve de nada.
  const admin = seesAdministration(useAgencySwitcher().current?.role);
  const tabs = admin ? TABS : TABS.filter((tab) => tab.id !== 'team');
  // Si cambia a una agencia donde no administra con Equipo abierto, vuelve a General en vez de
  // quedarse con la pestaña desaparecida y el contenido en blanco.
  const activeTab: TabId = selectedTab === 'team' && !admin ? 'general' : selectedTab;
  const [branding, setBranding] = useState<Branding>({
    logoUrl: null,
    primaryColor: null,
    accentColor: null,
    supportEmail: null,
    supportPhone: null,
  });
  const [config, setConfig] = useState<TenantConfig>({
    name: '',
    slug: '',
    countryCode: '',
    defaultCurrency: '',
    defaultLanguage: 'es',
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ text: string; success: boolean } | null>(null);

  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    // Sin `r.ok`, un fallo de lectura dejaba el formulario vacío y «Guardar» escribía ese vacío:
    // borraba logo, colores y sitio de la agencia. Si algo no carga, no se ofrece guardar.
    const read = <T,>(url: string) =>
      fetch(url)
        .then((r) => (r.ok ? (r.json() as Promise<T>) : null))
        .catch(() => null);
    void Promise.all([
      read<Branding>('/api/tenant/branding'),
      read<TenantConfig>('/api/tenant/config'),
    ]).then(([b, c]) => {
      if (b) setBranding(b);
      if (c) setConfig(c);
      setLoadFailed(!b || !c || !c.slug);
      setLoading(false);
    });
  }, []);

  useEffect(() => {
    if (message) {
      const timer = setTimeout(() => setMessage(null), 5000);
      return () => clearTimeout(timer);
    }
  }, [message]);

  async function handleSaveBranding() {
    setSaving(true);
    setMessage(null);
    try {
      const res = await fetch('/api/tenant/branding', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(trimmedSupportContact(branding)),
      });
      if (res.ok) {
        setMessage({
          text: 'Identidad corporativa guardada. Recarga la página para aplicar los cambios.',
          success: true,
        });
      } else {
        setMessage({ text: await motivoDe(res), success: false });
      }
    } catch {
      setMessage({ text: 'Error de conexión con el servidor.', success: false });
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveConfig() {
    const problema = agencyNameProblem(config.name);
    if (problema) {
      setMessage({ text: problema, success: false });
      return;
    }
    setSaving(true);
    setMessage(null);
    try {
      const res = await fetch('/api/tenant/config', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: config.name.replace(/\s+/gu, ' ').trim(),
          countryCode: config.countryCode,
          defaultCurrency: config.defaultCurrency,
          defaultLanguage: config.defaultLanguage,
        }),
      });
      if (res.ok) {
        setMessage({
          text: 'Configuración general guardada exitosamente.',
          success: true,
        });
      } else {
        setMessage({ text: await motivoDe(res), success: false });
      }
    } catch {
      setMessage({ text: 'Error de conexión con el servidor.', success: false });
    } finally {
      setSaving(false);
    }
  }

  // La plataforma también tiene sus Ajustes (lib/nav.ts): el superadmin entra con su rol.
  if (!admin) {
    return (
      <NoAccess
        title="Los ajustes son de quien administra la agencia"
        reason="Con tu rol en esta agencia no puedes cambiar su nombre, su marca ni su contacto. Tu cuenta personal está en Mi cuenta."
      />
    );
  }

  if (loading) {
    return (
      <div className="mx-auto max-w-3xl px-6 py-8">
        <div className="animate-pulse space-y-6">
          <div className="h-4 w-24 rounded bg-slate-200" />
          <div className="h-8 w-48 rounded bg-slate-200" />
          <div className="h-10 w-full rounded-xl bg-slate-200" />
          <div className="h-64 rounded-2xl bg-[var(--color-surface-muted)]" />
        </div>
      </div>
    );
  }

  if (loadFailed) {
    return (
      <div className="mx-auto max-w-3xl px-6 py-8">
        <div
          role="alert"
          className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-6 text-sm text-[var(--color-fg)]"
        >
          <p className="font-semibold">No pudimos cargar la configuración de tu agencia.</p>
          <p className="mt-1 text-[var(--color-fg-muted)]">
            Para no guardar datos vacíos encima de los tuyos, el formulario no se muestra hasta que
            cargue.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-4 rounded-lg border border-[var(--color-border)] px-3 py-1.5 text-xs font-semibold"
          >
            Reintentar
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl px-6 py-8 space-y-8 animate-fade-in-up">
      {/* Header Sección */}
      <header className="flex flex-col gap-1.5">
        <div className="inline-flex items-center gap-1.5 rounded-full bg-[var(--color-primary)]/10 px-2.5 py-0.5 text-[10px] font-bold text-[var(--color-primary)] uppercase tracking-wider w-fit">
          <Shield className="size-3" />
          Configuración del Sistema
        </div>
        <h1 className="text-2xl font-bold tracking-tight text-[var(--color-fg)] mt-1.5">
          Configuración de la Agencia
        </h1>
        <p className="text-xs text-[var(--color-fg-muted)]">
          Gestiona la identidad visual, las preferencias y el dominio de tu agencia.
        </p>
      </header>

      {/* Tabs - Segmented Control Moderno */}
      <div className="flex gap-1 rounded-xl border border-[var(--color-border)]/50 bg-[var(--color-surface-muted)]/80 p-1 shadow-[var(--shadow-xs)]">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          return (
            <button
              key={tab.id}
              type="button"
              // En el teléfono la etiqueta visible se oculta: sin esto el botón no tiene nombre.
              aria-label={tab.label}
              aria-pressed={activeTab === tab.id}
              onClick={() => {
                setSelectedTab(tab.id);
                setMessage(null);
              }}
              className={cn(
                'flex flex-1 items-center justify-center gap-2 rounded-lg px-3 py-2.5 text-xs font-semibold transition-all duration-200 cursor-pointer',
                activeTab === tab.id
                  ? 'bg-[var(--color-surface)] text-[var(--color-fg)] shadow-[var(--shadow-sm)] border border-[var(--color-border)]/40'
                  : 'text-[var(--color-fg-subtle)] hover:text-[var(--color-fg)]',
              )}
            >
              <Icon aria-hidden="true" className="size-3.5 shrink-0" />
              <span className="hidden sm:inline">{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab Content wrapped in Premium visual containers */}
      <div className="space-y-6">
        {activeTab === 'general' && (
          <GeneralTab
            config={config}
            setConfig={setConfig}
            onSave={() => void handleSaveConfig()}
            saving={saving}
            message={message}
          />
        )}
        {activeTab === 'branding' && (
          <BrandingTab
            branding={branding}
            setBranding={setBranding}
            onSave={() => void handleSaveBranding()}
            saving={saving}
            message={message}
          />
        )}
        {activeTab === 'domain' && <DomainTab config={config} />}
        {activeTab === 'team' && admin && <TeamCard />}
      </div>
    </div>
  );
}

// --- General Tab ---
function GeneralTab({
  config,
  setConfig,
  onSave,
  saving,
  message,
}: {
  config: TenantConfig;
  setConfig: (c: TenantConfig) => void;
  onSave: () => void;
  saving: boolean;
  message: { text: string; success: boolean } | null;
}) {
  return (
    <div className="space-y-6">
      <Card className="border border-[var(--color-border)]/50 shadow-[var(--shadow-sm)] rounded-xl overflow-hidden">
        <CardContent className="p-6 space-y-6">
          <SectionHeader
            title="Información general"
            description="Datos básicos de identificación y operación de tu agencia de viajes."
          />

          <div className="space-y-5">
            <FormField
              label="Nombre de la agencia"
              required
              helper="Nombre legal o comercial visible en la plataforma."
            >
              <input
                type="text"
                value={config.name}
                onChange={(e) => setConfig({ ...config, name: e.target.value })}
                placeholder="Ej. Viajes Planetour S.A.S"
                className="form-input shadow-[var(--shadow-xs)]"
              />
            </FormField>

            <FormField
              label="Identificador único (Slug)"
              helper="Identificador en base de datos. No editable por seguridad."
            >
              <input
                type="text"
                value={config.slug}
                disabled
                className="form-input opacity-50 cursor-not-allowed bg-[var(--color-surface-muted)] font-mono text-xs"
              />
            </FormField>

            <div className="grid grid-cols-1 gap-5 sm:grid-cols-3 border-t border-[var(--color-border)] pt-5">
              <FormField label="País de Operación">
                <select
                  value={config.countryCode}
                  onChange={(e) => setConfig({ ...config, countryCode: e.target.value })}
                  className="form-input cursor-pointer"
                >
                  <option value="CO">Colombia</option>
                  <option value="PE">Perú</option>
                  <option value="BR">Brasil</option>
                  <option value="MX">México</option>
                  <option value="CL">Chile</option>
                  <option value="AR">Argentina</option>
                </select>
              </FormField>

              <FormField label="Moneda Base">
                <select
                  value={config.defaultCurrency}
                  onChange={(e) => setConfig({ ...config, defaultCurrency: e.target.value })}
                  className="form-input cursor-pointer font-mono"
                >
                  <option value="COP">COP ($)</option>
                  <option value="USD">USD ($)</option>
                  <option value="PEN">PEN (S/.)</option>
                  <option value="BRL">BRL (R$)</option>
                  <option value="MXN">MXN ($)</option>
                </select>
              </FormField>

              <FormField label="Idioma Preferido">
                <select
                  value={config.defaultLanguage}
                  onChange={(e) => setConfig({ ...config, defaultLanguage: e.target.value })}
                  className="form-input cursor-pointer"
                >
                  <option value="es">Español (ES)</option>
                  <option value="pt">Portugués (PT)</option>
                  <option value="en">Inglés (EN)</option>
                </select>
              </FormField>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Floating Save Footer - Glassmorphic */}
      <div className="sticky bottom-0 -mx-6 border-t border-[var(--color-border)]/60 bg-[var(--color-surface)]/80 px-6 py-4.5 backdrop-blur-md z-10 rounded-b-xl flex items-center justify-between shadow-[0_-4px_12px_rgba(0,0,0,0.03)]">
        {message ? (
          <div
            role={message.success ? 'status' : 'alert'}
            className={cn(
              'flex items-center gap-1.5 text-xs font-semibold',
              message.success
                ? 'text-emerald-700 dark:text-emerald-300'
                : 'text-[var(--color-danger)]',
            )}
          >
            {message.success ? (
              <CheckCircle2 className="size-4 shrink-0" />
            ) : (
              <AlertCircle className="size-4 shrink-0" />
            )}
            <span>{message.text}</span>
          </div>
        ) : (
          <div className="text-xs text-[var(--color-fg-subtle)] font-medium">
            Revisa los cambios antes de guardar
          </div>
        )}
        <div className="ml-auto">
          <Button
            onClick={onSave}
            disabled={saving}
            className="gap-2 bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] text-[var(--color-primary-fg)] shadow-md transition-all duration-200 font-semibold cursor-pointer"
          >
            {saving ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
            {saving ? 'Guardando...' : 'Guardar configuración'}
          </Button>
        </div>
      </div>
    </div>
  );
}

// --- Branding Tab ---
function BrandingTab({
  branding,
  setBranding,
  onSave,
  saving,
  message,
}: {
  branding: Branding;
  setBranding: (b: Branding) => void;
  onSave: () => void;
  saving: boolean;
  message: { text: string; success: boolean } | null;
}) {
  return (
    <div className="space-y-6">
      {/* Sección Logo */}
      <Card className="border border-[var(--color-border)]/50 shadow-[var(--shadow-sm)] rounded-xl overflow-hidden">
        <CardContent className="p-6 space-y-5">
          <SectionHeader
            title="Logotipo Corporativo"
            description="Sube el logo oficial de tu marca. Se usa en la barra lateral, los reportes y las cotizaciones por correo."
          />

          <div className="space-y-4">
            {branding.logoUrl ? (
              <div className="flex items-center gap-4 rounded-xl border border-[var(--color-border)]/60 bg-[var(--color-surface-muted)]/50 p-4 shadow-inner">
                <img
                  src={branding.logoUrl}
                  alt="Previsualización del logo"
                  className="size-16 rounded-lg border border-[var(--color-border)] bg-white object-contain p-1.5 shadow-sm"
                />
                <div className="flex-1 min-w-0">
                  <p className="truncate text-xs font-bold text-[var(--color-fg)]">
                    Logo actual activo
                  </p>
                  <p className="truncate text-[10px] text-[var(--color-fg-subtle)] font-mono mt-0.5">
                    {branding.logoUrl}
                  </p>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setBranding({ ...branding, logoUrl: null })}
                  className="border-[var(--color-border)] text-[var(--color-fg-muted)] hover:bg-[var(--color-surface-muted)]"
                >
                  Quitar logo
                </Button>
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-[var(--color-border-strong)] bg-[var(--color-surface-muted)]/30 px-6 py-10 transition-colors hover:border-[var(--color-primary)] hover:bg-[var(--color-primary)]/[0.02]">
                <ImageIcon
                  aria-hidden="true"
                  className="mb-3 size-8 text-[var(--color-fg-subtle)]"
                />
                <p className="text-xs font-bold text-[var(--color-fg-muted)]">
                  Todavía no hay logotipo
                </p>
                <p className="mt-1 text-[10px] text-[var(--color-fg-subtle)]">
                  Pega abajo la dirección https de la imagen. Recomendado: PNG o SVG con fondo
                  transparente (200x200px).
                </p>
              </div>
            )}

            <FormField label="URL del logotipo (Alternativa)">
              <input
                type="url"
                value={branding.logoUrl ?? ''}
                onChange={(e) => setBranding({ ...branding, logoUrl: e.target.value || null })}
                placeholder="https://ejemplo.com/logotipo-marca.png"
                className="form-input shadow-[var(--shadow-xs)]"
              />
            </FormField>
          </div>
        </CardContent>
      </Card>

      {/* Sección Colores de Marca */}
      <Card className="border border-[var(--color-border)]/50 shadow-[var(--shadow-sm)] rounded-xl overflow-hidden">
        <CardContent className="p-6 space-y-6">
          <SectionHeader
            title="Colores Corporativos"
            description="Personaliza la experiencia visual: botones, alertas y acentos con los colores de tu marca."
          />

          <div className="space-y-6">
            {/* Color Primario */}
            <div className="space-y-3.5">
              <label className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-fg-subtle)]">
                Color Primario (Botones, elementos interactivos principales)
              </label>

              {/* Ajuste de paleta recomendada */}
              <div className="flex flex-wrap gap-2">
                {COLOR_PRESETS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    onClick={() => setBranding({ ...branding, primaryColor: color })}
                    className={cn(
                      'size-9 rounded-lg border-2 transition-all duration-200 hover:scale-105 shadow-sm cursor-pointer',
                      branding.primaryColor === color
                        ? 'border-slate-800 ring-4 ring-slate-800/10 scale-105'
                        : 'border-white',
                    )}
                    style={{ backgroundColor: color }}
                    aria-label={`Seleccionar color ${color}`}
                  />
                ))}
              </div>

              {/* Selector e Input de color primario */}
              <div className="flex items-center gap-3 border-t border-[var(--color-border)] pt-4">
                <div
                  className="size-10 shrink-0 rounded-lg border border-[var(--color-border)] shadow-sm"
                  style={{ backgroundColor: branding.primaryColor ?? '#e37b23' }}
                />
                <input
                  type="text"
                  value={branding.primaryColor ?? ''}
                  onChange={(e) =>
                    setBranding({ ...branding, primaryColor: e.target.value || null })
                  }
                  placeholder="#e37b23"
                  aria-label="Color primario (hexadecimal)"
                  className="form-input flex-1 font-mono text-xs shadow-[var(--shadow-xs)]"
                />
                <input
                  type="color"
                  value={branding.primaryColor ?? '#e37b23'}
                  aria-label="Elegir color primario"
                  onChange={(e) => setBranding({ ...branding, primaryColor: e.target.value })}
                  className="size-10 cursor-pointer rounded-lg border border-[var(--color-border)] p-0.5 hover:scale-[1.02] transition-transform"
                />
              </div>
            </div>

            {/* Color Acento */}
            <div className="space-y-3.5 border-t border-[var(--color-border)] pt-5">
              <label className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-fg-subtle)]">
                Color de Acento (Badges, notificaciones y elementos secundarios)
              </label>
              <div className="flex items-center gap-3">
                <div
                  className="size-10 shrink-0 rounded-lg border border-[var(--color-border)] shadow-sm"
                  style={{ backgroundColor: branding.accentColor ?? '#0f355c' }}
                />
                <input
                  type="text"
                  value={branding.accentColor ?? ''}
                  onChange={(e) =>
                    setBranding({ ...branding, accentColor: e.target.value || null })
                  }
                  placeholder="#0f355c"
                  aria-label="Color de acento (hexadecimal)"
                  className="form-input flex-1 font-mono text-xs shadow-[var(--shadow-xs)]"
                />
                <input
                  type="color"
                  value={branding.accentColor ?? '#0f355c'}
                  aria-label="Elegir color de acento"
                  onChange={(e) => setBranding({ ...branding, accentColor: e.target.value })}
                  className="size-10 cursor-pointer rounded-lg border border-[var(--color-border)] p-0.5 hover:scale-[1.02] transition-transform"
                />
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      <SupportContactCard
        value={{ supportEmail: branding.supportEmail, supportPhone: branding.supportPhone }}
        onChange={(contact) => setBranding({ ...branding, ...contact })}
      />

      {/* Previsualización en Vivo */}
      {(branding.primaryColor || branding.logoUrl) && (
        <Card className="border border-[var(--color-border)]/50 bg-[var(--color-surface-muted)]/20 shadow-[var(--shadow-sm)] rounded-xl overflow-hidden">
          <CardContent className="p-6 space-y-4">
            <SectionHeader
              title="Previsualización en tiempo real"
              description="Mira cómo se verá la interfaz con los colores y el logotipo cargados."
            />

            <div className="overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] shadow-[var(--shadow-sm)]">
              {/* Simulador de cabecera */}
              <div className="flex h-12 items-center gap-3 border-b border-[var(--color-border)] bg-white px-4">
                {branding.logoUrl ? (
                  <img src={branding.logoUrl} alt="" className="size-6 rounded object-contain" />
                ) : (
                  <div
                    className="flex size-6 items-center justify-center rounded text-[9px] font-bold text-white shadow-sm"
                    style={{ backgroundColor: branding.primaryColor ?? '#e37b23' }}
                  >
                    AG
                  </div>
                )}
                <span className="text-xs font-semibold text-[var(--color-fg)]">
                  Mi Agencia de Viajes
                </span>
              </div>

              {/* Simulador de cuerpo con botones */}
              <div className="flex flex-wrap items-center gap-3.5 p-5 bg-[var(--color-surface-muted)]/40">
                <button
                  type="button"
                  className="rounded-lg px-4 py-2 text-xs font-bold text-white shadow-md active:scale-95 transition-all"
                  style={{ backgroundColor: branding.primaryColor ?? '#e37b23' }}
                >
                  Botón Primario
                </button>
                <button
                  type="button"
                  className="rounded-lg border border-[var(--color-border)] bg-white px-4 py-2 text-xs font-bold text-[var(--color-fg-muted)] shadow-sm hover:bg-[var(--color-surface-muted)]"
                >
                  Botón Secundario
                </button>
                {branding.accentColor && (
                  <span
                    className="rounded-full px-2.5 py-0.5 text-[10px] font-bold border"
                    style={{
                      backgroundColor: `${branding.accentColor}12`,
                      color: branding.accentColor,
                      borderColor: `${branding.accentColor}25`,
                    }}
                  >
                    Badge secundario
                  </span>
                )}
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Floating Save Footer - Glassmorphic */}
      <div className="sticky bottom-0 -mx-6 border-t border-[var(--color-border)]/60 bg-[var(--color-surface)]/80 px-6 py-4.5 backdrop-blur-md z-10 rounded-b-xl flex items-center justify-between shadow-[0_-4px_12px_rgba(0,0,0,0.03)]">
        {message ? (
          <div
            role={message.success ? 'status' : 'alert'}
            className={cn(
              'flex items-center gap-1.5 text-xs font-semibold',
              message.success
                ? 'text-emerald-700 dark:text-emerald-300'
                : 'text-[var(--color-danger)]',
            )}
          >
            {message.success ? (
              <CheckCircle2 className="size-4 shrink-0" />
            ) : (
              <AlertCircle className="size-4 shrink-0" />
            )}
            <span>{message.text}</span>
          </div>
        ) : (
          <div className="text-xs text-[var(--color-fg-subtle)] font-medium">
            Revisa los cambios antes de guardar
          </div>
        )}
        <div className="ml-auto">
          <Button
            onClick={onSave}
            disabled={saving}
            className="gap-2 bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] text-[var(--color-primary-fg)] shadow-md transition-all duration-200 font-semibold cursor-pointer"
          >
            {saving ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
            {saving ? 'Guardando...' : 'Guardar identidad'}
          </Button>
        </div>
      </div>
    </div>
  );
}

// --- Domain Tab ---
function DomainTab({ config }: { config: TenantConfig }) {
  return (
    <Card className="border border-[var(--color-border)]/50 shadow-[var(--shadow-sm)] rounded-xl overflow-hidden">
      <CardContent className="p-6 space-y-5">
        {/* No existe el subdominio por agencia (no hay DNS comodín): prometerlo daba una dirección
            que no abre (CAMP-40). Se dice por dónde se entra hoy y se muestra el identificador. */}
        <SectionHeader
          title="Dominio"
          description="Tu agencia entra al panel por app.planetour.cloud. El subdominio propio de cada agencia todavía no está habilitado."
        />

        <div className="space-y-5 pt-3">
          <FormField label="Identificador de la agencia">
            <input
              type="text"
              value={config.slug}
              disabled
              aria-label="Identificador de la agencia"
              className="form-input opacity-60 bg-[var(--color-surface-muted)] font-mono text-xs cursor-not-allowed"
            />
          </FormField>

          <div className="border-t border-[var(--color-border)] pt-5">
            {/* El campo no guardaba nada: la API todavía no administra dominios propios (QA-H-08). */}
            <FormField label="Dominio personalizado">
              <p className="text-xs leading-relaxed text-[var(--color-fg-muted)]">
                El dominio propio (por ejemplo viajes.miagencia.com) todavía no se configura desde
                aquí. Si lo necesitas, pídeselo al equipo de la plataforma.
              </p>
            </FormField>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

// --- Reusable components ---
function SectionHeader({ title, description }: { title: string; description: string }) {
  return (
    <div className="space-y-1 border-b border-[var(--color-border)] pb-4">
      <h2 className="text-sm font-bold text-[var(--color-fg)] flex items-center gap-2">
        <span>{title}</span>
      </h2>
      <p className="text-xs text-[var(--color-fg-subtle)] leading-relaxed">{description}</p>
    </div>
  );
}

function FormField({
  label,
  helper,
  required,
  children,
}: {
  label: string;
  helper?: string;
  required?: boolean;
  children: React.ReactNode;
}) {
  const id = useId();
  const control =
    isValidElement<{ id?: string }>(children) &&
    ['input', 'select', 'textarea'].includes(children.type as string)
      ? cloneElement(children, { id: children.props.id ?? id })
      : null;
  return (
    <div className="flex flex-col gap-1.5">
      <label
        htmlFor={control ? id : undefined}
        className="text-xs font-semibold text-[var(--color-fg-muted)]"
      >
        {label}
        {required && (
          <span className="ml-0.5 text-rose-500" aria-hidden="true">
            *
          </span>
        )}
      </label>
      {control ?? children}
      {helper && (
        <p className="text-[10px] text-[var(--color-fg-subtle)] font-medium leading-relaxed">
          {helper}
        </p>
      )}
    </div>
  );
}

/** Lo mismo que exige la API (UpdateConfigSchema), dicho antes de mandar. */
function agencyNameProblem(raw: string): string | null {
  const name = raw.replace(/\s+/gu, ' ').trim();
  if (name.length < 2) return 'El nombre de la agencia tiene que tener al menos 2 caracteres.';
  if (name.length > 120) return 'El nombre de la agencia puede tener hasta 120 caracteres.';
  return null;
}
