'use client';

import Link from 'next/link';
import { useRef, useState, type FormEvent } from 'react';
import { Button } from '../../../components/ui/button';
import { Checkbox, Field, Select, TextInput, Textarea } from '../../../components/ui/field';
import { FormError } from '../../../components/layout/auth-shell';
import {
  PQR_FIELD_ORDER,
  PQR_KIND,
  PQR_KINDS,
  isPqrKind,
  validatePqr,
  type FiledPqr,
  type PqrErrors,
  type PqrInput,
} from '../../../lib/pqr';
import { filePqrAction } from '../actions';
import { PqrReceipt } from './pqr-receipt';

/** 44 px de alto y letra de 16 px en el teléfono: con menos, iOS acerca la página al enfocar. */
const CONTROL = 'h-11 text-base sm:h-10 sm:text-sm';

function inputOf(form: HTMLFormElement): PqrInput {
  const data = new FormData(form);
  const value = (name: string) => {
    const v = data.get(name);
    return typeof v === 'string' ? v : '';
  };
  return {
    kind: value('kind'),
    description: value('description'),
    agencyName: value('agencyName'),
    bookingRef: value('bookingRef'),
    name: value('name'),
    email: value('email'),
    phone: value('phone'),
    consent: data.has('consent'),
  };
}

export function PqrForm({
  company,
  contactEmail,
  privacyPolicyPublished,
}: {
  company: string;
  contactEmail: string;
  privacyPolicyPublished: boolean;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [kind, setKind] = useState('');
  const [errors, setErrors] = useState<PqrErrors>({});
  const [failure, setFailure] = useState<string>();
  const [sending, setSending] = useState(false);
  const [filed, setFiled] = useState<FiledPqr>();

  if (filed) return <PqrReceipt filed={filed} contactEmail={contactEmail} />;

  function showErrors(next: PqrErrors) {
    setErrors(next);
    const first = PQR_FIELD_ORDER.find((name) => next[name]);
    const control = first && formRef.current?.elements.namedItem(first);
    if (control instanceof HTMLElement) control.focus();
  }

  // Con `onSubmit` y no con `action`: React vacía el formulario después de una acción, y un error
  // del servidor le borraba a la persona todo lo que había escrito.
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending) return;
    const input = inputOf(event.currentTarget);
    setFailure(undefined);
    const found = validatePqr(input);
    showErrors(found);
    if (Object.keys(found).length > 0) return;

    setSending(true);
    try {
      const res = await filePqrAction(input);
      if (res.ok) setFiled(res.filed);
      else if (res.fields) showErrors(res.fields);
      else setFailure(res.error);
    } catch {
      setFailure(
        'No pudimos conectar con el servidor. Tu solicitud no se registró: inténtalo de nuevo.',
      );
    } finally {
      setSending(false);
    }
  }

  const chosen = isPqrKind(kind) ? PQR_KIND[kind] : undefined;

  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={(e) => void submit(e)}
      className="mt-6 space-y-8 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4 sm:p-6"
    >
      <section aria-labelledby="pqr-solicitud" className="space-y-5">
        <h2 id="pqr-solicitud" className="text-base font-semibold text-[var(--color-fg)]">
          Tu solicitud
        </h2>
        <Field
          label="Tipo de solicitud"
          required
          error={errors.kind}
          hint={
            chosen
              ? `${chosen.hint} Respondemos en máximo ${chosen.businessDays} días hábiles.`
              : undefined
          }
        >
          {(props) => (
            <Select
              {...props}
              name="kind"
              value={kind}
              onChange={(e) => setKind(e.target.value)}
              className={CONTROL}
            >
              <option value="" disabled>
                Elige una opción
              </option>
              {PQR_KINDS.map((k) => (
                <option key={k} value={k}>
                  {PQR_KIND[k].label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field
          label="Qué pasó y qué solicitas"
          required
          error={errors.description}
          hint="Incluye las fechas. No escribas números completos de tarjeta, códigos de seguridad ni contraseñas."
        >
          {(props) => (
            <Textarea
              {...props}
              name="description"
              rows={6}
              className="min-h-36 text-base sm:text-sm"
            />
          )}
        </Field>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Agencia que te vendió (opcional)">
            {(props) => (
              <TextInput {...props} name="agencyName" maxLength={160} className={CONTROL} />
            )}
          </Field>
          <Field label="Número de reserva (opcional)">
            {(props) => (
              <TextInput
                {...props}
                name="bookingRef"
                maxLength={60}
                autoCapitalize="characters"
                className={CONTROL}
              />
            )}
          </Field>
        </div>
      </section>

      <section aria-labelledby="pqr-datos" className="space-y-5">
        <h2 id="pqr-datos" className="text-base font-semibold text-[var(--color-fg)]">
          Tus datos
        </h2>
        <Field label="Nombre completo" required error={errors.name}>
          {(props) => (
            <TextInput
              {...props}
              name="name"
              autoComplete="name"
              maxLength={120}
              className={CONTROL}
            />
          )}
        </Field>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field
            label="Correo electrónico"
            required
            error={errors.email}
            hint="Ahí te respondemos."
          >
            {(props) => (
              <TextInput
                {...props}
                name="email"
                type="email"
                autoComplete="email"
                maxLength={254}
                className={CONTROL}
              />
            )}
          </Field>
          <Field label="Teléfono (opcional)">
            {(props) => (
              <TextInput
                {...props}
                name="phone"
                type="tel"
                autoComplete="tel"
                maxLength={40}
                className={CONTROL}
              />
            )}
          </Field>
        </div>

        <div className="space-y-1.5">
          <label className="flex min-h-11 cursor-pointer items-start gap-3 text-sm leading-relaxed text-[var(--color-fg)]">
            <Checkbox
              name="consent"
              required
              aria-invalid={Boolean(errors.consent)}
              aria-describedby={errors.consent ? 'pqr-consent-error pqr-privacy' : 'pqr-privacy'}
              className="mt-0.5 size-5 shrink-0"
            />
            <span>
              Autorizo a {company} a tratar estos datos para registrar y responder mi solicitud.
            </span>
          </label>
          {errors.consent ? (
            <p id="pqr-consent-error" role="alert" className="text-xs text-[var(--color-danger)]">
              {errors.consent}
            </p>
          ) : null}
          <p id="pqr-privacy" className="text-xs leading-relaxed text-[var(--color-fg-muted)]">
            Puedes conocer, corregir o pedir que eliminemos tus datos con este mismo formulario o en{' '}
            <a href={`mailto:${contactEmail}`} className="underline underline-offset-2">
              {contactEmail}
            </a>
            .
            {privacyPolicyPublished ? (
              <>
                {' '}
                <Link href="/legal/privacidad" className="underline underline-offset-2">
                  Política de tratamiento de datos
                </Link>
              </>
            ) : null}
          </p>
        </div>
      </section>

      {failure ? <FormError message={failure} /> : null}
      <Button
        type="submit"
        aria-disabled={sending || undefined}
        className="h-11 w-full px-6 aria-disabled:cursor-wait aria-disabled:opacity-60 sm:w-auto"
      >
        {sending ? 'Enviando…' : 'Enviar solicitud'}
      </Button>
    </form>
  );
}
