import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { LATAM_BUSINESS_ERROR_STATUS, LatamApiError } from '@sales-travel/latam-ndc';
import type { Response } from 'express';
import { humanizeLatamError } from './latam-ndc-errors.js';

/**
 * LATAM recibió la escritura y no se sabe si la aplicó (`…OutcomeUnknownError` del ACL). El texto
 * genérico de un 5xx («Prueba de nuevo») invitaba a pagar o reservar otra vez sobre algo que quizá
 * ya se hizo. Se reconoce por nombre, el mismo contrato que lee `cancel-retry-policy`.
 */
const OUTCOME_UNKNOWN_ERROR = /OutcomeUnknownError$/;

function outcomeUnknownMessage(err: LatamApiError): string | undefined {
  if (!OUTCOME_UNKNOWN_ERROR.test(err.name)) return undefined;
  if (/Pay/.test(err.name)) {
    return 'No sabemos si LATAM aplicó el pago. Antes de intentar de nuevo, consulta el estado de la reserva.';
  }
  return 'No sabemos si LATAM completó la operación. Antes de intentar de nuevo, consulta el estado de la reserva.';
}

/**
 * Convierte un error LANZADO por LATAM NDC (red/timeout/auth/token/config/no-parseable) en un 502
 * con mensaje claro en español, en vez de un 500 genérico. El detalle (sin PII) queda en el log.
 * Espejo de AgentCarsExceptionFilter / DespegarHotelsExceptionFilter.
 */
@Catch(LatamApiError)
export class LatamNdcExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('LatamNdc');

  catch(err: LatamApiError, host: ArgumentsHost): void {
    this.logger.warn(`${err.status} ${err.path}`);
    const res = host.switchToHttp().getResponse<Response>();
    // LATAM respondió y dijo que no (`LatamBusinessError`): es un 422 con su motivo, no un 502. Un
    // 502 se lee —y Cloudflare lo trata— como «el servidor está caído», y el vendedor veía «el
    // servidor no está respondiendo» en vez de «LATAM rechazó: IATA Validation Failed».
    const business = err.status === LATAM_BUSINESS_ERROR_STATUS;
    const status = business ? HttpStatus.UNPROCESSABLE_ENTITY : HttpStatus.BAD_GATEWAY;
    res.status(status).json({
      statusCode: status,
      error: business ? 'Unprocessable Entity' : 'Bad Gateway',
      message: outcomeUnknownMessage(err) ?? humanizeLatamError(err.status, err.body, err.path),
    });
  }
}
