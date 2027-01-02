import type { NextResponse } from 'next/server';
import { paymentBoardTarget } from '../../../../../lib/governance-proxy';
import { forwardRead } from '../../../../../lib/tenant-admin-proxy-route';

/** El tablero de formas de pago: lo que ofrece cada API, con su estado en la plataforma. */
export async function GET(): Promise<NextResponse> {
  return forwardRead(paymentBoardTarget());
}
