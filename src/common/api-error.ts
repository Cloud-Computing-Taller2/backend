import { HttpException } from '@nestjs/common';

/** Cuerpo de toda respuesta de error de la API. */
export interface ApiErrorBody {
  code: string;
  message: string;
}

/**
 * Error HTTP con el formato { code, message } acordado. Lanzarlo desde
 * cualquier capa: el filtro global lo responde tal cual.
 */
export function apiError(
  status: number,
  code: string,
  message: string,
): HttpException {
  return new HttpException({ code, message } satisfies ApiErrorBody, status);
}

/** Indica si value ya tiene la forma { code, message }. */
export function isApiErrorBody(value: unknown): value is ApiErrorBody {
  if (typeof value !== 'object' || value === null) return false;
  const { code, message } = value as Record<string, unknown>;
  return typeof code === 'string' && typeof message === 'string';
}
