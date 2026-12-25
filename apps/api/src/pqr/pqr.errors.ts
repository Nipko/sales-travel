import { ConflictException, HttpException, HttpStatus, NotFoundException } from '@nestjs/common';

/**
 * No hay una PQR con ese radicado y ese correo. 404. Un solo mensaje para «no existe» y «el correo es
 * otro»: distinguirlos diría qué radicados existen.
 */
export class PqrNotFoundError extends NotFoundException {
  readonly reason = 'PQR_NOT_FOUND';

  constructor() {
    super('No encontramos una solicitud con ese radicado y ese correo. Revisa los dos datos.');
    this.name = 'PqrNotFoundError';
  }
}

/** Ese correo ya radicó 10 en 24 horas (file_pqr, 0115). 429. */
export class PqrTooManyError extends HttpException {
  readonly reason = 'PQR_TOO_MANY';

  constructor() {
    super(
      'Ya registramos varias solicitudes con este correo en las últimas 24 horas. Inténtalo de nuevo mañana o escríbenos por correo.',
      HttpStatus.TOO_MANY_REQUESTS,
    );
    this.name = 'PqrTooManyError';
  }
}

/** Sólo una recién radicada se pone en trámite. 409. */
export class PqrAlreadyStartedError extends ConflictException {
  readonly reason = 'PQR_ALREADY_STARTED';

  constructor() {
    super('Esa solicitud ya está en trámite o respondida. Recarga la página.');
    this.name = 'PqrAlreadyStartedError';
  }
}
