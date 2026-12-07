import { apiError } from './api-error';

// Ids BIGSERIAL de PostgreSQL.
const ID_RE = /^[1-9][0-9]{0,17}$/;

export function isId(value: unknown): value is string {
  return typeof value === 'string' && ID_RE.test(value);
}

/** Devuelve el id como string o lanza 400 INVALID_ID. */
export function parseIdOrThrow(value: unknown, what = 'id'): string {
  if (!isId(value)) {
    throw apiError(
      400,
      'INVALID_ID',
      `El ${what} no es un identificador válido`,
    );
  }
  return value;
}
