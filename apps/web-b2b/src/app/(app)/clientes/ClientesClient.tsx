'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { useAgencySwitcher } from '../../../components/layout/agency-switcher';
import { useConfirm, useModalBehavior } from '../../../components/ui/dialog';
import { seesAdministration } from '../../../lib/nav';
import { sendClientesRequest } from './clientes-api';
import {
  Search,
  Plus,
  Users,
  FileText,
  UserCheck,
  Calendar,
  MoreVertical,
  Edit2,
  Trash2,
  X,
  CreditCard,
  Mail,
  Phone,
  Compass,
  AlertTriangle,
  Info,
  CheckCircle,
  Bot,
  Sparkles,
  MessageSquare,
  MapPin,
  Clock,
  ArrowRight,
  Kanban,
  Plane,
  ShieldCheck,
  Tag,
  DollarSign,
  ChevronRight,
  Hotel,
} from 'lucide-react';

interface Customer {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  documentType: string;
  documentNumber: string;
  documentIssuingCountry: string;
  birthdate: string;
  gender: string;
  nationality: string;
  passportExpiry: string | null;
  preferences?: {
    meal?: string;
    seat?: string;
    hotelRoom?: string;
    specialNeeds?: string;
  };
  tags?: string[];
  createdAt: string;
}

/** La fecha de nacimiento como fecha, sin la hora en UTC que trae el API (CAMP-37). */
export function birthdateLabel(raw: string): string {
  const day = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  if (day === null) return raw;
  return `${day[3]}/${day[2]}/${day[1]}`;
}

/** Las preferencias guardadas del cliente, una por línea. */
export function preferenceLines(p: Customer['preferences']): string[] {
  if (p === undefined) return [];
  return [
    p.seat ? `💺 Asiento: ${p.seat}` : null,
    p.meal ? `🥗 Dieta: ${p.meal}` : null,
    p.hotelRoom ? `🏨 Hotel: ${p.hotelRoom}` : null,
    p.specialNeeds ? `♿ Necesidades: ${p.specialNeeds}` : null,
  ].filter((l): l is string => l !== null);
}

interface Opportunity {
  id: string;
  tenantId: string;
  customerId: string;
  assignedUserId: string | null;
  stage:
    | 'AI_HANDLING'
    | 'LEAD_UNASSIGNED'
    | 'QUALIFIED_LEAD'
    | 'QUOTE_SENT'
    | 'NEGOTIATION'
    | 'BOOKING_CONFIRMED'
    | 'IN_TRAVEL'
    | 'POST_TRAVEL_COMPLETED'
    | 'CLOSED_LOST';
  title: string;
  estimatedValueMinor: number;
  currency: string;
  destinationCity: string | null;
  travelStartDate: string | null;
  travelEndDate: string | null;
  paxCount: number;
  packageQuotationId: string | null;
  orderId: string | null;
  sourceChannel: string;
  isAiControlled: boolean;
  lostReason: string | null;
  createdAt: string;
  customer?: {
    firstName?: string;
    lastName?: string;
    phone?: string;
    email?: string;
  };
}

interface ClientesClientProps {
  initialCustomers: Customer[];
  initialOpportunities?: Opportunity[];
  /** No se pudo leer clientes u oportunidades: las listas vacías NO significan que no haya. */
  loadError?: boolean;
}

const STAGES: { key: Opportunity['stage']; label: string; color: string; icon: any }[] = [
  {
    key: 'AI_HANDLING',
    label: 'Copiloto IA',
    color: 'border-purple-500/30 bg-purple-500/10 text-purple-700 dark:text-purple-300',
    icon: Bot,
  },
  {
    key: 'QUALIFIED_LEAD',
    label: 'Calificado',
    color: 'border-blue-500/30 bg-blue-500/10 text-blue-700',
    icon: UserCheck,
  },
  {
    key: 'QUOTE_SENT',
    label: 'Cotización Enviada',
    color: 'border-amber-500/30 bg-amber-500/10 text-amber-700',
    icon: FileText,
  },
  {
    key: 'BOOKING_CONFIRMED',
    label: 'Reserva Confirmada',
    color: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
    icon: CheckCircle,
  },
  {
    key: 'IN_TRAVEL',
    label: 'En Viaje',
    color: 'border-cyan-500/30 bg-cyan-500/10 text-cyan-700',
    icon: Plane,
  },
  {
    key: 'POST_TRAVEL_COMPLETED',
    label: 'Completado',
    color:
      'border-[var(--color-border)] bg-[var(--color-surface-muted)] text-[var(--color-fg-subtle)]',
    icon: Sparkles,
  },
];

/** El enlace de WhatsApp sólo con un número que marcar: `wa.me/` vacío abre una página rota. */
export function whatsappHref(phone: string | null | undefined): string | null {
  const digits = (phone ?? '').replace(/[^0-9]/g, '');
  return digits ? `https://wa.me/${digits}` : null;
}

export function ClientesClient({
  initialCustomers,
  initialOpportunities = [],
  loadError = false,
}: ClientesClientProps) {
  const router = useRouter();
  const fieldId = useId();
  const [saving, setSaving] = useState(false);
  const [movingOppId, setMovingOppId] = useState<string | null>(null);
  const [activeView, setActiveView] = useState<'kanban' | 'directory'>('kanban');
  const [confirmAction, confirmDialog] = useConfirm();
  // Borrar un cliente es de quien administra la agencia (DELETE con AGENCY_ADMIN_ROLES en la API).
  const administra = seesAdministration(useAgencySwitcher().current?.role);

  // Customer State
  const [customers, setCustomers] = useState<Customer[]>(initialCustomers);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedGender, setSelectedGender] = useState('ALL');
  const [activeTab, setActiveTab] = useState<'all' | 'passports'>('all');

  // Opportunities State
  const [opportunities, setOpportunities] = useState<Opportunity[]>(initialOpportunities);
  const [isAddOppModalOpen, setIsAddOppModalOpen] = useState(false);
  const [oppTitle, setOppTitle] = useState('');
  const [oppCustomer, setOppCustomer] = useState(initialCustomers[0]?.id ?? '');
  const [oppValue, setOppValue] = useState('1500000');
  const [oppDestination, setOppDestination] = useState('Cancún (CUN)');
  const [oppPax, setOppPax] = useState('2');
  const [oppChannel, setOppChannel] = useState('WHATSAPP');

  // Modal states for customer
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  // Diálogos de verdad (QA-H-48): foco atrapado, Escape cierra y el lector de pantalla los anuncia.
  const oppPanelRef = useModalBehavior(isAddOppModalOpen, () => setIsAddOppModalOpen(false));
  const oppTitleId = useId();
  const travelerPanelRef = useModalBehavior(isAddModalOpen, () => setIsAddModalOpen(false));
  const travelerTitleId = useId();
  const [isEditMode, setIsEditMode] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  // Form states for customer
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [documentType, setDocumentType] = useState('PASAPORTE');
  const [documentNumber, setDocumentNumber] = useState('');
  const [documentIssuingCountry, setDocumentIssuingCountry] = useState('COL');
  // Sin valores de relleno: antes todo cliente nuevo salía nacido el 1990-05-15, de género M y
  // colombiano, con esos campos ocultos (QA-H-19).
  const [birthdate, setBirthdate] = useState('');
  const [gender, setGender] = useState('');
  const [nationality, setNationality] = useState('COL');
  const [passportExpiry, setPassportExpiry] = useState('');

  // Selected customer for detail drawer
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(
    initialCustomers[0] ?? null,
  );

  const filteredCustomers = customers.filter((c) => {
    const fullName = `${c.firstName} ${c.lastName}`.toLowerCase();
    const doc = c.documentNumber.toLowerCase();
    const mail = (c.email ?? '').toLowerCase();
    const matchesSearch =
      fullName.includes(searchTerm.toLowerCase()) ||
      doc.includes(searchTerm.toLowerCase()) ||
      mail.includes(searchTerm.toLowerCase());

    const matchesGender = selectedGender === 'ALL' || c.gender === selectedGender;

    if (activeTab === 'passports') {
      return matchesSearch && matchesGender && c.documentType === 'PASAPORTE';
    }

    return matchesSearch && matchesGender;
  });

  const handleOpenAddModal = () => {
    setIsEditMode(false);
    setEditingId(null);
    setFirstName('');
    setLastName('');
    setEmail('');
    setPhone('');
    setDocumentType('PASAPORTE');
    setDocumentNumber('');
    setDocumentIssuingCountry('COL');
    setBirthdate('');
    setGender('');
    setNationality('COL');
    setPassportExpiry('');
    setIsAddModalOpen(true);
  };

  const handleCreateCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firstName || !lastName || !documentNumber || !birthdate || !gender || !nationality) {
      toast.error('Completa los campos obligatorios.');
      return;
    }

    const payload = {
      firstName,
      lastName,
      email: email || null,
      phone: phone || null,
      documentType,
      documentNumber,
      documentIssuingCountry,
      birthdate,
      gender,
      nationality,
      passportExpiry: passportExpiry || null,
    };

    const editing = isEditMode && editingId ? editingId : null;
    setSaving(true);
    const result = await sendClientesRequest<{ customer: Customer }>(
      editing ? `/api/customers/${editing}` : '/api/customers',
      {
        method: editing ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    );
    setSaving(false);

    const customer = result.ok ? result.data?.customer : undefined;
    if (!customer) {
      const fallback = editing ? 'Error al actualizar el cliente' : 'Error al crear el cliente';
      toast.error((!result.ok && result.error) || fallback);
      return;
    }
    if (editing) {
      setCustomers((prev) => prev.map((c) => (c.id === editing ? customer : c)));
      if (selectedCustomer?.id === editing) setSelectedCustomer(customer);
    } else {
      setCustomers((prev) => [customer, ...prev]);
      setSelectedCustomer(customer);
    }
    setIsAddModalOpen(false);
  };

  /**
   * Crea la oportunidad EN LA BASE.
   *
   * Antes construía un objeto en memoria con un id sintético (`opp-${Date.now()}`) y un
   * tenantId hardcodeado, y sólo lo metía en el estado de React: la oportunidad
   * desaparecía al recargar y nunca llegaba a Postgres.
   */
  const handleCreateOpportunity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!oppCustomer) {
      toast.error('Elige un cliente para la oportunidad');
      return;
    }

    setSaving(true);
    const result = await sendClientesRequest<{ opportunity: Opportunity }>(
      '/api/crm/opportunities',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerId: oppCustomer,
          title: oppTitle || `Viaje a ${oppDestination}`,
          // El campo pide pesos; la API guarda centavos y la lista divide por 100 (QA-H-20).
          estimatedValueMinor: Math.round((Number(oppValue) || 0) * 100),
          destinationCity: oppDestination || null,
          paxCount: Number(oppPax) || 1,
          sourceChannel: oppChannel,
        }),
      },
    );

    setSaving(false);

    const opportunity = result.ok ? result.data?.opportunity : undefined;
    if (!opportunity) {
      toast.error((!result.ok && result.error) || 'No pudimos crear la oportunidad');
      return;
    }

    const custObj = customers.find((c) => c.id === oppCustomer);
    setOpportunities((prev) => [
      {
        ...opportunity,
        // El endpoint devuelve la fila cruda; el kanban muestra además el cliente.
        customer: {
          firstName: custObj?.firstName ?? '',
          lastName: custObj?.lastName ?? '',
          phone: custObj?.phone ?? '',
          email: custObj?.email ?? '',
        },
      },
      ...prev,
    ]);
    setIsAddOppModalOpen(false);
    setOppTitle('');
    toast.success('Oportunidad creada');
  };

  /** Abre el mismo formulario con los datos del cliente (QA-H-19: editar no tenía cómo llegar). */
  const handleOpenEdit = (c: Customer) => {
    setIsEditMode(true);
    setEditingId(c.id);
    setFirstName(c.firstName);
    setLastName(c.lastName);
    setEmail(c.email ?? '');
    setPhone(c.phone ?? '');
    setDocumentType(c.documentType);
    setDocumentNumber(c.documentNumber);
    setDocumentIssuingCountry(c.documentIssuingCountry);
    setBirthdate(c.birthdate ? c.birthdate.slice(0, 10) : '');
    setGender(c.gender ?? '');
    setNationality(c.nationality ?? '');
    setPassportExpiry(c.passportExpiry ? c.passportExpiry.slice(0, 10) : '');
    setIsAddModalOpen(true);
  };

  const handleDelete = async (id: string) => {
    const ok = await confirmAction({
      title: 'Eliminar pasajero',
      description:
        'Se borra el cliente y, en cascada, sus oportunidades e historial de interacciones. No se puede deshacer.',
      confirmLabel: 'Eliminar',
    });
    if (!ok) return;
    setSaving(true);
    const result = await sendClientesRequest<unknown>(`/api/customers/${id}`, {
      method: 'DELETE',
    });
    setSaving(false);
    if (!result.ok) {
      toast.error(result.error ?? 'Error al eliminar cliente');
      return;
    }
    const updatedList = customers.filter((c) => c.id !== id);
    setCustomers(updatedList);
    if (selectedCustomer?.id === id) {
      setSelectedCustomer(updatedList[0] ?? null);
    }
  };

  /**
   * Mueve la oportunidad de etapa Y LO PERSISTE.
   *
   * Antes sólo tocaba el estado de React: el pipeline volvía atrás en cuanto se recargaba
   * la página, así que el Kanban parecía funcionar pero no guardaba nada.
   *
   * Optimista: se pinta el cambio de inmediato y se revierte si el servidor lo rechaza,
   * para que arrastrar una tarjeta no se sienta lento.
   */
  const handleMoveStage = async (oppId: string, nextStage: Opportunity['stage']) => {
    const previous = opportunities;
    setOpportunities((prev) => prev.map((o) => (o.id === oppId ? { ...o, stage: nextStage } : o)));

    setMovingOppId(oppId);
    const result = await sendClientesRequest<unknown>(`/api/crm/opportunities/${oppId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stage: nextStage }),
    });
    setMovingOppId(null);

    if (!result.ok) {
      setOpportunities(previous);
      toast.error(result.error ?? 'No pudimos mover la oportunidad');
    }
  };

  const isPassportExpiringSoon = (expiryDate: string | null) => {
    if (!expiryDate) return false;
    const exp = new Date(expiryDate);
    const sixMonthsFromNow = new Date();
    sixMonthsFromNow.setMonth(sixMonthsFromNow.getMonth() + 6);
    return exp <= sixMonthsFromNow;
  };

  return (
    <div className="p-6 max-w-[1600px] mx-auto space-y-6">
      {confirmDialog}
      {/* HEADER PRINCIPAL & SWICHER DE VISTAS */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b border-[var(--color-border)] pb-5">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-[var(--color-fg)]">Clientes</h1>
          </div>
          <p className="text-xs text-[var(--color-fg-subtle)] mt-1">
            Gestión inteligente de oportunidades de viajes, atención automática por WhatsApp y
            expediente 360° de pasajeros.
          </p>
        </div>

        <div className="flex items-center gap-3">
          {/* View Switcher */}
          <div className="flex bg-[var(--color-surface)] border border-[var(--color-border)] rounded-lg p-1">
            <button
              onClick={() => setActiveView('kanban')}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-md text-xs font-semibold transition-all ${
                activeView === 'kanban'
                  ? 'bg-[var(--color-primary)] text-[var(--color-primary-fg)] shadow-sm'
                  : 'text-[var(--color-fg-subtle)] hover:text-[var(--color-fg)]'
              }`}
            >
              <Kanban className="size-3.5" /> Embudo
            </button>
            <button
              onClick={() => setActiveView('directory')}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-md text-xs font-semibold transition-all ${
                activeView === 'directory'
                  ? 'bg-[var(--color-primary)] text-[var(--color-primary-fg)] shadow-sm'
                  : 'text-[var(--color-fg-subtle)] hover:text-[var(--color-fg)]'
              }`}
            >
              <Users className="size-3.5" /> Directorio Viajeros
            </button>
          </div>

          {activeView === 'kanban' ? (
            <button
              onClick={() => setIsAddOppModalOpen(true)}
              className="inline-flex items-center gap-2 bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] text-[var(--color-primary-fg)] text-xs font-semibold px-4 py-2 rounded-lg transition-all shadow-md"
            >
              <Plus className="size-4" /> Nueva Oportunidad
            </button>
          ) : (
            <button
              onClick={handleOpenAddModal}
              className="inline-flex items-center gap-2 bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] text-[var(--color-primary-fg)] text-xs font-semibold px-4 py-2 rounded-lg transition-all shadow-md"
            >
              <Plus className="size-4" /> Nuevo Viajero
            </button>
          )}
        </div>
      </div>

      {loadError ? (
        <div
          role="alert"
          className="flex flex-col gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-800 dark:text-amber-200 sm:flex-row sm:items-center sm:justify-between"
        >
          <p>
            No pudimos cargar todos tus clientes y oportunidades. Lo que ves puede estar incompleto.
          </p>
          <button
            type="button"
            onClick={() => router.refresh()}
            className="self-start rounded-lg border border-amber-500/40 px-3 py-1.5 font-semibold hover:bg-amber-500/10 sm:self-auto"
          >
            Reintentar
          </button>
        </div>
      ) : null}

      {/* METRICAS RAPIDAS CRM */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4 flex items-center justify-between">
          <div>
            <p className="text-xs text-[var(--color-fg-subtle)] font-medium">
              Atendidos por IA (WhatsApp)
            </p>
            <p className="text-2xl font-bold text-purple-700 dark:text-purple-300 mt-1">
              {opportunities.filter((o) => o.isAiControlled || o.stage === 'AI_HANDLING').length}
            </p>
          </div>
          <div className="size-10 rounded-lg bg-purple-500/10 border border-purple-500/20 flex items-center justify-center">
            <Bot className="size-5 text-purple-700 dark:text-purple-300" />
          </div>
        </div>

        <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4 flex items-center justify-between">
          <div>
            <p className="text-xs text-[var(--color-fg-subtle)] font-medium">
              Cotizaciones Activas
            </p>
            <p className="text-2xl font-bold text-amber-700 mt-1">
              {
                opportunities.filter(
                  (o) => o.stage === 'QUOTE_SENT' || o.stage === 'QUALIFIED_LEAD',
                ).length
              }
            </p>
          </div>
          <div className="size-10 rounded-lg bg-amber-500/10 border border-amber-500/20 flex items-center justify-center">
            <FileText className="size-5 text-amber-700" />
          </div>
        </div>

        <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4 flex items-center justify-between">
          <div>
            <p className="text-xs text-[var(--color-fg-subtle)] font-medium">
              Pasajeros Registrados
            </p>
            <p className="text-2xl font-bold text-emerald-700 dark:text-emerald-300 mt-1">
              {customers.length}
            </p>
          </div>
          <div className="size-10 rounded-lg bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center">
            <Users className="size-5 text-emerald-700 dark:text-emerald-300" />
          </div>
        </div>

        <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4 flex items-center justify-between">
          <div>
            <p className="text-xs text-[var(--color-fg-subtle)] font-medium">
              Pasaportes por Vencer
            </p>
            <p className="text-2xl font-bold text-rose-700 mt-1">
              {customers.filter((c) => isPassportExpiringSoon(c.passportExpiry)).length}
            </p>
          </div>
          <div className="size-10 rounded-lg bg-rose-500/10 border border-rose-500/20 flex items-center justify-center">
            <AlertTriangle className="size-5 text-rose-700" />
          </div>
        </div>
      </div>

      {/* VISTA 1: PIPELINE KANBAN DE OPORTUNIDADES */}
      {activeView === 'kanban' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-6 gap-4 overflow-x-auto pb-4">
            {STAGES.map((stg) => {
              const StageIcon = stg.icon;
              const stageOpps = opportunities.filter((o) => o.stage === stg.key);
              return (
                <div
                  key={stg.key}
                  className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-muted)] p-3.5 flex flex-col min-h-[500px] space-y-3"
                >
                  <div className="flex items-center justify-between border-b border-[var(--color-border)] pb-2.5">
                    <div className="flex items-center gap-2">
                      <StageIcon className="size-4 text-[var(--color-fg-subtle)]" />
                      <h3 className="text-xs font-bold text-[var(--color-fg)]">{stg.label}</h3>
                    </div>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--color-surface-muted)] text-[var(--color-fg-muted)]">
                      {stageOpps.length}
                    </span>
                  </div>

                  <div className="flex-1 space-y-3">
                    {stageOpps.length === 0 ? (
                      <div className="h-32 border border-dashed border-[var(--color-border)] rounded-lg flex items-center justify-center text-[11px] text-[var(--color-fg-muted)] font-medium">
                        Sin oportunidades
                      </div>
                    ) : (
                      stageOpps.map((opp) => (
                        <div
                          key={opp.id}
                          className="group relative rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface)] p-3.5 transition-all shadow-sm space-y-2.5 hover:border-[var(--color-border-strong)]"
                        >
                          {opp.isAiControlled && (
                            <div className="flex items-center justify-between">
                              <span className="inline-flex items-center gap-1 text-[9px] font-bold px-2 py-0.5 rounded bg-purple-500/20 text-purple-700 dark:text-purple-300 border border-purple-500/30">
                                <Bot className="size-3" /> Copiloto IA Atendiendo
                              </span>
                              <span className="text-[10px] text-[var(--color-fg-subtle)] font-mono">
                                WhatsApp
                              </span>
                            </div>
                          )}

                          <div>
                            <h4 className="text-xs font-semibold text-[var(--color-fg)] group-hover:text-sky-700 transition-colors">
                              {opp.title}
                            </h4>
                            <p className="text-[11px] text-[var(--color-fg-subtle)] mt-0.5">
                              {opp.customer?.firstName} {opp.customer?.lastName}
                            </p>
                          </div>

                          <div className="flex items-center justify-between text-[11px] text-[var(--color-fg-muted)] pt-1 border-t border-[var(--color-border)] font-mono">
                            <span className="flex items-center gap-1 text-[var(--color-fg-subtle)]">
                              <MapPin className="size-3 text-sky-700" />{' '}
                              {opp.destinationCity || 'Sin destino'}
                            </span>
                            <span className="font-bold text-emerald-700 dark:text-emerald-300">
                              ${(opp.estimatedValueMinor / 100).toLocaleString('es-CO')}{' '}
                              {opp.currency}
                            </span>
                          </div>

                          {/* Stage Transition Selector */}
                          <div className="pt-2 flex items-center justify-between gap-2">
                            {whatsappHref(opp.customer?.phone) ? (
                              <a
                                href={whatsappHref(opp.customer?.phone) ?? undefined}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 text-[10px] text-emerald-700 dark:text-emerald-300 hover:text-emerald-700 font-medium"
                              >
                                <MessageSquare className="size-3" /> Chat WhatsApp
                              </a>
                            ) : (
                              <span />
                            )}

                            <select
                              aria-label={`Etapa de ${opp.title}`}
                              disabled={movingOppId === opp.id}
                              value={opp.stage}
                              onChange={(e) =>
                                handleMoveStage(opp.id, e.target.value as Opportunity['stage'])
                              }
                              className="bg-[var(--color-surface-muted)] text-[10px] text-[var(--color-fg-muted)] border border-[var(--color-border)] rounded px-1.5 py-0.5 focus:outline-none focus:border-[var(--color-primary)]"
                            >
                              {STAGES.map((s) => (
                                <option key={s.key} value={s.key}>
                                  ➔ {s.label}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* VISTA 2: DIRECTORIO DE VIAJEROS (FICHA 360°) */}
      {activeView === 'directory' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* TABLA Y FILTROS VIAJEROS */}
          <div className="lg:col-span-8 space-y-4">
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 bg-[var(--color-surface)] border border-[var(--color-border)] rounded-xl p-3.5">
              <div className="relative flex-1 w-full">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-[var(--color-fg-subtle)]" />
                <input
                  type="text"
                  aria-label="Buscar clientes"
                  placeholder="Buscar por nombre, pasaporte o documento..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="w-full bg-[var(--color-surface-muted)] text-xs text-[var(--color-fg)] placeholder-[var(--color-fg-subtle)] pl-9 pr-3 py-2 rounded-lg border border-[var(--color-border)] focus:outline-none focus:border-[var(--color-primary)]"
                />
              </div>

              <div className="flex items-center gap-2 w-full sm:w-auto">
                <button
                  onClick={() => setActiveTab('all')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                    activeTab === 'all'
                      ? 'bg-[var(--color-surface-muted)] text-[var(--color-fg)]'
                      : 'text-[var(--color-fg-subtle)] hover:text-[var(--color-fg)]'
                  }`}
                >
                  Todos ({customers.length})
                </button>
                <button
                  onClick={() => setActiveTab('passports')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                    activeTab === 'passports'
                      ? 'bg-[var(--color-surface-muted)] text-[var(--color-fg)]'
                      : 'text-[var(--color-fg-subtle)] hover:text-[var(--color-fg)]'
                  }`}
                >
                  Solo Pasaportes
                </button>
              </div>
            </div>

            {/* TABLA CUSTOMERS */}
            <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] overflow-x-auto">
              <table className="w-full text-left text-xs text-[var(--color-fg-muted)]">
                <thead className="bg-[var(--color-surface-muted)] text-[var(--color-fg-subtle)] border-b border-[var(--color-border)] uppercase font-semibold text-[10px] tracking-wider">
                  <tr>
                    <th className="py-3 px-4">Viajero</th>
                    <th className="py-3 px-4">Documento / Pasaporte</th>
                    <th className="py-3 px-4">Contacto</th>
                    <th className="py-3 px-4">Estado Pasaporte</th>
                    <th className="py-3 px-4 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--color-border)]">
                  {filteredCustomers.map((cust) => {
                    const isExpiring = isPassportExpiringSoon(cust.passportExpiry);
                    const isSelected = selectedCustomer?.id === cust.id;
                    return (
                      <tr
                        key={cust.id}
                        onClick={() => setSelectedCustomer(cust)}
                        tabIndex={0}
                        aria-current={isSelected ? 'true' : undefined}
                        onKeyDown={(e) => {
                          // Sólo la fila: Enter sobre el enlace de WhatsApp debe abrir el enlace.
                          if (e.target !== e.currentTarget) return;
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelectedCustomer(cust);
                          }
                        }}
                        className={`cursor-pointer transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--color-primary)] ${
                          isSelected
                            ? 'bg-[var(--color-primary)]/10'
                            : 'hover:bg-[var(--color-surface-muted)]'
                        }`}
                      >
                        <td className="py-3 px-4">
                          <div className="font-semibold text-[var(--color-fg)]">
                            {cust.firstName} {cust.lastName}
                          </div>
                          <div className="text-[10px] text-[var(--color-fg-subtle)]">
                            Nac: {birthdateLabel(cust.birthdate)}
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-mono text-[var(--color-fg)]">
                            {cust.documentType}: {cust.documentNumber}
                          </div>
                          <div className="text-[10px] text-[var(--color-fg-subtle)]">
                            {cust.documentIssuingCountry}
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          <div className="text-[var(--color-fg-muted)]">
                            {cust.phone ?? 'Sin teléfono'}
                          </div>
                          <div className="text-[10px] text-[var(--color-fg-subtle)]">
                            {cust.email ?? 'Sin email'}
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          {cust.passportExpiry ? (
                            isExpiring ? (
                              <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded bg-rose-500/10 text-rose-700 border border-rose-500/20">
                                <AlertTriangle className="size-3" /> Vence:{' '}
                                {birthdateLabel(cust.passportExpiry)}
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20">
                                <ShieldCheck className="size-3" /> Vigente (
                                {birthdateLabel(cust.passportExpiry)})
                              </span>
                            )
                          ) : (
                            <span className="text-[10px] text-[var(--color-fg-subtle)]">
                              Sin pasaporte
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right">
                          {whatsappHref(cust.phone) ? (
                            <a
                              href={whatsappHref(cust.phone) ?? undefined}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-300 hover:text-emerald-700 font-medium px-2 py-1 rounded hover:bg-emerald-500/10"
                            >
                              <MessageSquare className="size-3.5" /> WhatsApp
                            </a>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* FICHA DETALLE 360 DEL CLIENTE SELECCIONADO */}
          <div className="lg:col-span-4">
            {selectedCustomer ? (
              <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5 space-y-5 sticky top-6">
                <div className="flex items-center justify-between border-b border-[var(--color-border)] pb-4">
                  <div>
                    <h3 className="text-base font-bold text-[var(--color-fg)]">
                      {selectedCustomer.firstName} {selectedCustomer.lastName}
                    </h3>
                    <p className="text-xs text-[var(--color-fg-subtle)]">
                      Expediente del Viajero 360°
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-[var(--color-primary)]/10 text-sky-700 border border-[var(--color-primary)]/20">
                      {selectedCustomer.nationality}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleOpenEdit(selectedCustomer)}
                      className="rounded-lg border border-[var(--color-border)] px-2.5 py-1 text-xs font-semibold text-[var(--color-fg)] hover:bg-[var(--color-surface-muted)]"
                    >
                      Editar
                    </button>
                    {administra ? (
                      <button
                        type="button"
                        onClick={() => void handleDelete(selectedCustomer.id)}
                        disabled={saving}
                        className="rounded-lg border border-[var(--color-border)] px-2.5 py-1 text-xs font-semibold text-[var(--color-danger)] hover:bg-red-50"
                      >
                        Eliminar
                      </button>
                    ) : null}
                  </div>
                </div>

                {/* DATOS PERSONALES */}
                <div className="space-y-2 text-xs text-[var(--color-fg-muted)]">
                  <div className="flex justify-between py-1 border-b border-[var(--color-border)]">
                    <span className="text-[var(--color-fg-subtle)]">Documento:</span>
                    <span className="font-mono text-[var(--color-fg)]">
                      {selectedCustomer.documentType} {selectedCustomer.documentNumber}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-[var(--color-border)]">
                    <span className="text-[var(--color-fg-subtle)]">WhatsApp:</span>
                    <span className="text-emerald-700 dark:text-emerald-300 font-mono">
                      {selectedCustomer.phone}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-[var(--color-border)]">
                    <span className="text-[var(--color-fg-subtle)]">Email:</span>
                    <span className="text-[var(--color-fg)]">{selectedCustomer.email}</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-[var(--color-border)]">
                    <span className="text-[var(--color-fg-subtle)]">Fecha Nacimiento:</span>
                    <span>{birthdateLabel(selectedCustomer.birthdate)}</span>
                  </div>
                </div>

                {/* ETIQUETAS & PREFERENCIAS */}
                <div className="space-y-2">
                  <h4 className="text-xs font-bold text-[var(--color-fg-muted)] uppercase tracking-wider">
                    Preferencias de Viaje
                  </h4>
                  {/* Las del cliente, no un ejemplo fijo igual para todos (CAMP-37). */}
                  <div className="p-3 rounded-lg bg-[var(--color-surface-muted)] border border-[var(--color-border)] text-xs text-[var(--color-fg-subtle)] space-y-1">
                    {preferenceLines(selectedCustomer.preferences).length > 0 ? (
                      preferenceLines(selectedCustomer.preferences).map((line) => (
                        <p key={line}>{line}</p>
                      ))
                    ) : (
                      <p>Sin preferencias registradas.</p>
                    )}
                  </div>
                </div>

                {/* ACCIONES RAPIDAS */}
                <div className="space-y-2 pt-2">
                  {/* La búsqueda de hoteles toma de la ficha la nacionalidad del pasajero
                      principal: hay proveedores que tarifan según ella (RF-06). */}
                  <Link
                    href={`/hoteles?cliente=${encodeURIComponent(selectedCustomer.id)}`}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] py-2.5 text-xs font-semibold text-[var(--color-fg)] shadow-[var(--shadow-xs)] transition-colors hover:bg-[var(--color-surface-muted)]"
                  >
                    <Hotel aria-hidden="true" className="size-4" /> Buscar hotel para este cliente
                  </Link>
                  {whatsappHref(selectedCustomer.phone) ? (
                    <a
                      href={whatsappHref(selectedCustomer.phone) ?? undefined}
                      target="_blank"
                      rel="noreferrer"
                      className="w-full inline-flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-500 text-[var(--color-fg)] font-semibold text-xs py-2.5 rounded-lg transition-all shadow-md"
                    >
                      <MessageSquare className="size-4" /> Iniciar Chat por WhatsApp
                    </a>
                  ) : null}
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-8 text-center text-xs text-[var(--color-fg-subtle)]">
                Selecciona un viajero para ver su expediente 360°
              </div>
            )}
          </div>
        </div>
      )}

      {/* MODAL: NUEVA OPORTUNIDAD */}
      {isAddOppModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div
            ref={oppPanelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={oppTitleId}
            className="bg-[var(--color-surface)] border border-[var(--color-border)] rounded-2xl w-full max-w-md p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[var(--color-border)] pb-3">
              <h3
                id={oppTitleId}
                className="text-base font-bold text-[var(--color-fg)] flex items-center gap-2"
              >
                <Kanban className="size-4 text-sky-700" /> Crear Oportunidad de Viaje
              </h3>
              <button
                type="button"
                aria-label="Cerrar"
                onClick={() => setIsAddOppModalOpen(false)}
                className="text-[var(--color-fg-subtle)] hover:text-[var(--color-fg)]"
              >
                <X className="size-5" />
              </button>
            </div>

            <form onSubmit={handleCreateOpportunity} className="space-y-3.5 text-xs">
              <div>
                <label
                  htmlFor={`${fieldId}-opp-title`}
                  className="block text-[var(--color-fg-subtle)] font-medium mb-1"
                >
                  Título de la Oportunidad
                </label>
                <input
                  id={`${fieldId}-opp-title`}
                  type="text"
                  required
                  placeholder="Ej: Vacaciones Cancún 7 Noches"
                  value={oppTitle}
                  onChange={(e) => setOppTitle(e.target.value)}
                  className="w-full bg-[var(--color-surface-muted)] border border-[var(--color-border)] rounded-lg p-2.5 text-[var(--color-fg)] focus:outline-none focus:border-[var(--color-primary)]"
                />
              </div>

              <div>
                <label
                  htmlFor={`${fieldId}-opp-customer`}
                  className="block text-[var(--color-fg-subtle)] font-medium mb-1"
                >
                  Viajero / Cliente
                </label>
                <select
                  id={`${fieldId}-opp-customer`}
                  value={oppCustomer}
                  onChange={(e) => setOppCustomer(e.target.value)}
                  className="w-full bg-[var(--color-surface-muted)] border border-[var(--color-border)] rounded-lg p-2.5 text-[var(--color-fg)] focus:outline-none focus:border-[var(--color-primary)]"
                >
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.firstName} {c.lastName} ({c.phone})
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor={`${fieldId}-opp-destination`}
                    className="block text-[var(--color-fg-subtle)] font-medium mb-1"
                  >
                    Destino
                  </label>
                  <input
                    id={`${fieldId}-opp-destination`}
                    type="text"
                    placeholder="Cancún (CUN)"
                    value={oppDestination}
                    onChange={(e) => setOppDestination(e.target.value)}
                    className="w-full bg-[var(--color-surface-muted)] border border-[var(--color-border)] rounded-lg p-2.5 text-[var(--color-fg)] focus:outline-none focus:border-[var(--color-primary)]"
                  />
                </div>
                <div>
                  <label
                    htmlFor={`${fieldId}-opp-pax`}
                    className="block text-[var(--color-fg-subtle)] font-medium mb-1"
                  >
                    Pasajeros
                  </label>
                  <input
                    id={`${fieldId}-opp-pax`}
                    type="number"
                    min="1"
                    value={oppPax}
                    onChange={(e) => setOppPax(e.target.value)}
                    className="w-full bg-[var(--color-surface-muted)] border border-[var(--color-border)] rounded-lg p-2.5 text-[var(--color-fg)] focus:outline-none focus:border-[var(--color-primary)]"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor={`${fieldId}-opp-value`}
                  className="block text-[var(--color-fg-subtle)] font-medium mb-1"
                >
                  Valor Estimado (COP)
                </label>
                <input
                  id={`${fieldId}-opp-value`}
                  type="number"
                  placeholder="1500000"
                  value={oppValue}
                  onChange={(e) => setOppValue(e.target.value)}
                  className="w-full bg-[var(--color-surface-muted)] border border-[var(--color-border)] rounded-lg p-2.5 text-[var(--color-fg)] focus:outline-none focus:border-[var(--color-primary)] font-mono"
                />
              </div>

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsAddOppModalOpen(false)}
                  className="px-4 py-2 rounded-lg bg-[var(--color-surface-muted)] text-[var(--color-fg-muted)] font-semibold"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 rounded-lg bg-[var(--color-primary)] text-[var(--color-primary-fg)] font-semibold shadow-md disabled:opacity-60"
                >
                  {saving ? 'Creando…' : 'Crear Oportunidad'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: NUEVO VIAJERO */}
      {isAddModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div
            ref={travelerPanelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={travelerTitleId}
            className="bg-[var(--color-surface)] border border-[var(--color-border)] rounded-2xl w-full max-w-lg p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[var(--color-border)] pb-3">
              <h3
                id={travelerTitleId}
                className="text-base font-bold text-[var(--color-fg)] flex items-center gap-2"
              >
                <Users className="size-4 text-sky-700" /> Registrar Nuevo Viajero
              </h3>
              <button
                type="button"
                aria-label="Cerrar"
                onClick={() => setIsAddModalOpen(false)}
                className="text-[var(--color-fg-subtle)] hover:text-[var(--color-fg)]"
              >
                <X className="size-5" />
              </button>
            </div>

            <form onSubmit={handleCreateCustomer} className="space-y-3.5 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor={`${fieldId}-first-name`}
                    className="block text-[var(--color-fg-subtle)] font-medium mb-1"
                  >
                    Nombres
                  </label>
                  <input
                    id={`${fieldId}-first-name`}
                    type="text"
                    required
                    value={firstName}
                    onChange={(e) => setFirstName(e.target.value)}
                    className="w-full bg-[var(--color-surface-muted)] border border-[var(--color-border)] rounded-lg p-2.5 text-[var(--color-fg)] focus:outline-none focus:border-[var(--color-primary)]"
                  />
                </div>
                <div>
                  <label
                    htmlFor={`${fieldId}-last-name`}
                    className="block text-[var(--color-fg-subtle)] font-medium mb-1"
                  >
                    Apellidos
                  </label>
                  <input
                    id={`${fieldId}-last-name`}
                    type="text"
                    required
                    value={lastName}
                    onChange={(e) => setLastName(e.target.value)}
                    className="w-full bg-[var(--color-surface-muted)] border border-[var(--color-border)] rounded-lg p-2.5 text-[var(--color-fg)] focus:outline-none focus:border-[var(--color-primary)]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor={`${fieldId}-phone`}
                    className="block text-[var(--color-fg-subtle)] font-medium mb-1"
                  >
                    Teléfono / WhatsApp
                  </label>
                  <input
                    id={`${fieldId}-phone`}
                    type="text"
                    placeholder="+573001234567"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="w-full bg-[var(--color-surface-muted)] border border-[var(--color-border)] rounded-lg p-2.5 text-[var(--color-fg)] focus:outline-none focus:border-[var(--color-primary)] font-mono"
                  />
                </div>
                <div>
                  <label
                    htmlFor={`${fieldId}-email`}
                    className="block text-[var(--color-fg-subtle)] font-medium mb-1"
                  >
                    Email
                  </label>
                  <input
                    id={`${fieldId}-email`}
                    type="email"
                    placeholder="cliente@email.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full bg-[var(--color-surface-muted)] border border-[var(--color-border)] rounded-lg p-2.5 text-[var(--color-fg)] focus:outline-none focus:border-[var(--color-primary)]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label
                    htmlFor={`${fieldId}-doc-type`}
                    className="block text-[var(--color-fg-subtle)] font-medium mb-1"
                  >
                    Tipo Doc
                  </label>
                  <select
                    id={`${fieldId}-doc-type`}
                    value={documentType}
                    onChange={(e) => setDocumentType(e.target.value)}
                    className="w-full bg-[var(--color-surface-muted)] border border-[var(--color-border)] rounded-lg p-2.5 text-[var(--color-fg)] focus:outline-none focus:border-[var(--color-primary)]"
                  >
                    <option value="PASAPORTE">PASAPORTE</option>
                    <option value="CC">CC</option>
                    <option value="CE">CE</option>
                    <option value="DNI">DNI</option>
                  </select>
                </div>
                <div>
                  <label
                    htmlFor={`${fieldId}-doc-number`}
                    className="block text-[var(--color-fg-subtle)] font-medium mb-1"
                  >
                    Número
                  </label>
                  <input
                    id={`${fieldId}-doc-number`}
                    type="text"
                    required
                    value={documentNumber}
                    onChange={(e) => setDocumentNumber(e.target.value)}
                    className="w-full bg-[var(--color-surface-muted)] border border-[var(--color-border)] rounded-lg p-2.5 text-[var(--color-fg)] focus:outline-none focus:border-[var(--color-primary)] font-mono"
                  />
                </div>
                <div>
                  <label
                    htmlFor={`${fieldId}-passport-expiry`}
                    className="block text-[var(--color-fg-subtle)] font-medium mb-1"
                  >
                    Venc. Pasaporte
                  </label>
                  <input
                    id={`${fieldId}-passport-expiry`}
                    type="date"
                    value={passportExpiry}
                    onChange={(e) => setPassportExpiry(e.target.value)}
                    className="w-full bg-[var(--color-surface-muted)] border border-[var(--color-border)] rounded-lg p-2.5 text-[var(--color-fg)] focus:outline-none focus:border-[var(--color-primary)]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label
                    htmlFor="cliente-nacimiento"
                    className="block text-[var(--color-fg-subtle)] font-medium mb-1"
                  >
                    Nacimiento
                  </label>
                  <input
                    id="cliente-nacimiento"
                    type="date"
                    required
                    value={birthdate}
                    onChange={(e) => setBirthdate(e.target.value)}
                    className="w-full bg-[var(--color-surface-muted)] border border-[var(--color-border)] rounded-lg p-2.5 text-[var(--color-fg)] focus:outline-none focus:border-[var(--color-primary)]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="cliente-genero"
                    className="block text-[var(--color-fg-subtle)] font-medium mb-1"
                  >
                    Género
                  </label>
                  <select
                    id="cliente-genero"
                    required
                    value={gender}
                    onChange={(e) => setGender(e.target.value)}
                    className="w-full bg-[var(--color-surface-muted)] border border-[var(--color-border)] rounded-lg p-2.5 text-[var(--color-fg)] focus:outline-none focus:border-[var(--color-primary)]"
                  >
                    <option value="">Elige…</option>
                    <option value="F">Femenino</option>
                    <option value="M">Masculino</option>
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="cliente-nacionalidad"
                    className="block text-[var(--color-fg-subtle)] font-medium mb-1"
                  >
                    Nacionalidad
                  </label>
                  <input
                    id="cliente-nacionalidad"
                    type="text"
                    required
                    maxLength={60}
                    value={nationality}
                    onChange={(e) => setNationality(e.target.value.toUpperCase())}
                    placeholder="COL"
                    className="w-full bg-[var(--color-surface-muted)] border border-[var(--color-border)] rounded-lg p-2.5 text-[var(--color-fg)] focus:outline-none focus:border-[var(--color-primary)] font-mono"
                  />
                </div>
              </div>

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsAddModalOpen(false)}
                  className="px-4 py-2 rounded-lg bg-[var(--color-surface-muted)] text-[var(--color-fg-muted)] font-semibold"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 rounded-lg bg-[var(--color-primary)] text-[var(--color-primary-fg)] font-semibold shadow-md disabled:opacity-60"
                >
                  {saving ? 'Guardando…' : 'Guardar Viajero'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
