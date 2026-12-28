'use client';

import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { Button } from '../../../../../../../components/ui/button';
import { useConfirm } from '../../../../../../../components/ui/dialog';
import { Field, Textarea } from '../../../../../../../components/ui/field';
import { PQR_ANSWER_MAX, PQR_ANSWER_MIN, type PqrStatus } from '../../../../../../../lib/pqr';
import { answerPqrAction, startPqrAction } from '../actions';

const NO_CONNECTION =
  'No pudimos confirmar si se guardó. Recarga la página antes de volver a intentarlo.';

/** Responder (por correo y en la consulta pública) y, si recién llegó, marcarla en trámite. */
export function PqrReply({ id, status }: { id: string; status: PqrStatus }) {
  const [body, setBody] = useState('');
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const [confirm, confirmDialog] = useConfirm();
  const answered = status === 'answered';

  async function answer() {
    const length = Array.from(body.trim()).length;
    if (length < PQR_ANSWER_MIN || length > PQR_ANSWER_MAX) {
      setError(`Escribe entre ${PQR_ANSWER_MIN} y ${PQR_ANSWER_MAX} caracteres: van ${length}.`);
      return;
    }
    setError(undefined);
    const ok = await confirm({
      title: '¿Enviar la respuesta?',
      description:
        'Le llega a la persona por correo y queda en su consulta. No se puede editar ni borrar.',
      confirmLabel: 'Enviar respuesta',
    });
    if (!ok) return;
    startTransition(async () => {
      try {
        const res = await answerPqrAction(id, body);
        if (!res.ok) {
          setError(res.error);
          return;
        }
        setBody('');
        if (res.emailed) toast.success('Respuesta enviada.');
        else {
          toast.warning(
            'La respuesta quedó guardada, pero el correo no salió. Escríbele a la persona directamente.',
          );
        }
      } catch {
        setError(NO_CONNECTION);
      }
    });
  }

  function start() {
    startTransition(async () => {
      try {
        const res = await startPqrAction(id);
        if (!res.ok) toast.error(res.error);
      } catch {
        toast.error(NO_CONNECTION);
      }
    });
  }

  return (
    <section aria-labelledby="responder" className="space-y-3">
      <h2 id="responder" className="text-base font-semibold text-[var(--color-fg)]">
        {answered ? 'Agregar otra respuesta' : 'Responder'}
      </h2>
      <Field
        label="Respuesta"
        required
        error={error}
        hint="Responde todo lo que pide e incluye las pruebas en que te basas."
      >
        {(props) => (
          <Textarea
            {...props}
            rows={7}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            className="text-base sm:text-sm"
          />
        )}
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          onClick={() => void answer()}
          disabled={pending}
          className="h-11 sm:h-9"
        >
          {pending ? 'Guardando…' : 'Enviar respuesta'}
        </Button>
        {status === 'received' ? (
          <Button
            type="button"
            variant="secondary"
            onClick={start}
            disabled={pending}
            className="h-11 sm:h-9"
          >
            Marcar en trámite
          </Button>
        ) : null}
      </div>
      {confirmDialog}
    </section>
  );
}
