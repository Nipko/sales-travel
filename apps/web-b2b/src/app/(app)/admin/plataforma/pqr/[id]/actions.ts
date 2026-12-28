'use server';

import { revalidatePath } from 'next/cache';
import { api } from '../../../../../../lib/api';
import { isPqrId } from '../../../../../../lib/pqr';

export type PqrActionResult =
  | { readonly ok: true; readonly emailed?: boolean }
  | { readonly ok: false; readonly error: string };

const INVALID: PqrActionResult = { ok: false, error: 'Esa solicitud no existe.' };

export async function startPqrAction(id: string): Promise<PqrActionResult> {
  if (!isPqrId(id)) return INVALID;
  const res = await api(`/admin/pqr/${id}/start`, { method: 'POST' });
  if (!res.ok) return { ok: false, error: res.error.message };
  revalidatePath('/admin/plataforma/pqr', 'layout');
  return { ok: true };
}

export async function answerPqrAction(id: string, body: string): Promise<PqrActionResult> {
  if (!isPqrId(id)) return INVALID;
  const res = await api<{ emailed: boolean }>(`/admin/pqr/${id}/answer`, {
    method: 'POST',
    body: JSON.stringify({ body }),
  });
  if (!res.ok) return { ok: false, error: res.error.message };
  revalidatePath('/admin/plataforma/pqr', 'layout');
  return { ok: true, emailed: res.data.emailed };
}
