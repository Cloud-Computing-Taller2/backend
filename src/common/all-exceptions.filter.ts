import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  ExceptionFilter,
  HttpException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { type ApiErrorBody, isApiErrorBody } from './api-error';

/** Código y mensaje por defecto cuando el error no trae { code, message }. */
const DEFAULT_BY_STATUS: Record<number, ApiErrorBody> = {
  400: { code: 'BAD_REQUEST', message: 'La petición no es válida' },
  401: { code: 'UNAUTHENTICATED', message: 'Debes iniciar sesión' },
  403: { code: 'FORBIDDEN', message: 'No tienes permiso para esta acción' },
  404: { code: 'NOT_FOUND', message: 'El recurso no existe' },
  405: { code: 'METHOD_NOT_ALLOWED', message: 'Método no permitido' },
  409: { code: 'CONFLICT', message: 'La petición choca con el estado actual' },
  413: {
    code: 'PAYLOAD_TOO_LARGE',
    message: 'El cuerpo de la petición es demasiado grande',
  },
  415: {
    code: 'UNSUPPORTED_MEDIA_TYPE',
    message: 'El tipo de contenido no es compatible',
  },
  429: {
    code: 'TOO_MANY_REQUESTS',
    message: 'Demasiadas peticiones, intenta más tarde',
  },
  503: {
    code: 'SERVICE_UNAVAILABLE',
    message: 'El servicio no está disponible, intenta más tarde',
  },
};

const INTERNAL_ERROR: ApiErrorBody = {
  code: 'INTERNAL_ERROR',
  message: 'Error interno del servidor',
};

/** Errores de body-parser (paquete http-errors): traen status y type. */
interface BodyParserError {
  status: number;
  type: string;
}

function isBodyParserError(err: unknown): err is BodyParserError {
  const e = err as Partial<BodyParserError> | null;
  return (
    typeof e?.status === 'number' &&
    typeof e.type === 'string' &&
    e.type.startsWith('entity.')
  );
}

export interface ResolvedError {
  status: number;
  body: ApiErrorBody;
}

function defaultFor(status: number): ApiErrorBody {
  if (DEFAULT_BY_STATUS[status]) return DEFAULT_BY_STATUS[status];
  return status >= 500
    ? INTERNAL_ERROR
    : { code: 'REQUEST_ERROR', message: 'La petición no es válida' };
}

/** Mensaje de la respuesta de una HttpException de Nest, si es texto. */
function nestMessage(response: string | object): string | undefined {
  if (typeof response === 'string') return response;
  const message = (response as { message?: unknown }).message;
  return typeof message === 'string' ? message : undefined;
}

const INVALID_JSON: ApiErrorBody = {
  code: 'INVALID_JSON',
  message: 'El cuerpo no es un JSON válido',
};

/**
 * Traduce cualquier error al formato { code, message }:
 * - apiError(...) sale tal cual, con su status.
 * - Otras HttpException (de Nest o de librerías) reciben code y mensaje en
 *   español según el status; su mensaje original no se muestra porque puede
 *   traer detalles internos.
 * - JSON inválido: 400 INVALID_JSON. Cuerpo muy grande: 413.
 * - Cualquier otro error es un 500 INTERNAL_ERROR sin detalles internos.
 */
export function resolveError(err: unknown, req?: Request): ResolvedError {
  if (err instanceof HttpException) {
    const status = err.getStatus();
    const response = err.getResponse();
    if (isApiErrorBody(response)) {
      return {
        status,
        body: { code: response.code, message: response.message },
      };
    }
    const message = nestMessage(response) ?? '';
    // Ruta que no existe: Nest lanza NotFoundException("Cannot GET /x").
    if (err instanceof NotFoundException && message.startsWith('Cannot ')) {
      return {
        status,
        body: {
          code: 'ROUTE_NOT_FOUND',
          message: req
            ? `La ruta ${req.method} ${req.path} no existe`
            : 'La ruta no existe',
        },
      };
    }
    // Nest convierte el SyntaxError de body-parser en BadRequestException con
    // el mensaje de JSON.parse, que siempre menciona "JSON".
    if (err instanceof BadRequestException && message.includes('JSON')) {
      return { status, body: INVALID_JSON };
    }
    return { status, body: defaultFor(status) };
  }

  if (isBodyParserError(err)) {
    if (err.type === 'entity.parse.failed') {
      return { status: 400, body: INVALID_JSON };
    }
    if (err.status >= 400 && err.status < 500) {
      return { status: err.status, body: defaultFor(err.status) };
    }
  }

  return { status: 500, body: INTERNAL_ERROR };
}

/** Manejador de errores único de la API; se registra como APP_FILTER. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('HttpError');

  catch(err: unknown, host: ArgumentsHost): void {
    if (host.getType() !== 'http') throw err;
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request>();
    const res = ctx.getResponse<Response>();

    const { status, body } = resolveError(err, req);
    if (status >= 500) {
      const detail = err instanceof Error ? err.stack : String(err);
      this.logger.error(
        `${req.method} ${req.originalUrl}: ${body.code}`,
        detail,
      );
    }

    // Si ya se empezó a responder (por ejemplo, un stream), solo se corta.
    if (res.headersSent) {
      res.end();
      return;
    }
    res.status(status).json(body);
  }
}
