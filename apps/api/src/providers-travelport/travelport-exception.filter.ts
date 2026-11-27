import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import {
  TRAVELPORT_BUSINESS_ERROR_STATUS,
  TravelportApiError,
  TravelportOperationNotSupportedError,
} from '@sales-travel/travelport';
import type { Response } from 'express';
import { humanizeTravelportError } from './travelport-errors.js';

/**
 * Error LANZADO por Travelport → 422 (rechazo de negocio), 501 (operación no ofrecida) o 502
 * (caída, red, credenciales). Espejo de `LatamNdcExceptionFilter`.
 */
@Catch(TravelportApiError, TravelportOperationNotSupportedError)
export class TravelportExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('Travelport');

  catch(err: TravelportApiError | TravelportOperationNotSupportedError, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    let status: number;
    let error: string;
    if (err instanceof TravelportOperationNotSupportedError) {
      status = HttpStatus.NOT_IMPLEMENTED;
      error = 'Not Implemented';
      this.logger.warn(`operación no soportada: ${err.operation}`);
    } else {
      const business = err.status === TRAVELPORT_BUSINESS_ERROR_STATUS;
      status = business ? HttpStatus.UNPROCESSABLE_ENTITY : HttpStatus.BAD_GATEWAY;
      error = business ? 'Unprocessable Entity' : 'Bad Gateway';
      this.logger.warn(`${err.status} ${err.path}`);
    }
    res.status(status).json({ statusCode: status, error, message: humanizeTravelportError(err) });
  }
}
