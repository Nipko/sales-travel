'use server';

import { api } from '../../lib/api';

export interface ForgotState {
  error?: string;
  sent?: boolean;
}

export async function forgotPasswordAction(
  _prev: ForgotState,
  formData: FormData,
): Promise<ForgotState> {
  const raw = formData.get('email');
  const email = typeof raw === 'string' ? raw.trim() : '';
  if (!email) return { error: 'Ingresa tu correo electrónico.' };

  const res = await api<{ sent: true }>('/auth/forgot-password', {
    method: 'POST',
    body: JSON.stringify({ email }),
  });

  if (!res.ok) {
    if (res.error.status === 429) {
      return { error: 'Demasiados pedidos. Espera un minuto antes de reintentar.' };
    }
    // El 400 del API trae el validador en inglés («email: Invalid email»); el navegador acepta
    // `nombre@agencia`, que el API rechaza.
    if (res.error.status === 400) {
      return {
        error: 'Revisa el correo: falta el dominio completo (por ejemplo, @tuagencia.com).',
      };
    }
    return { error: 'No pudimos enviar el pedido. Inténtalo de nuevo en un momento.' };
  }

  // La API responde igual exista o no la cuenta (anti-enumeración), así que el mensaje
  // que mostramos también tiene que ser neutro.
  return { sent: true };
}
