import { HttpException } from '@nestjs/common';
import { normalizeUsername } from '../auth/auth-policy';
import { apiError } from '../uploads/upload-policy';

/** Largo permitido de q en GET /users?q=, ya normalizado. */
export const USER_QUERY_MIN_LENGTH = 2;
export const USER_QUERY_MAX_LENGTH = 30;
/** Máximo de resultados de GET /users?q=. */
export const USER_SEARCH_LIMIT = 10;

/** Resultado de GET /users?q=: nunca incluye email ni hash. */
export interface UserSummary {
  id: string;
  username: string;
}

function invalidQuery(): HttpException {
  return apiError(
    400,
    'INVALID_QUERY',
    `q debe tener entre ${USER_QUERY_MIN_LENGTH} y ${USER_QUERY_MAX_LENGTH} caracteres`,
  );
}

/**
 * Normaliza q (trim y minúsculas) y valida su largo.
 * Lanza 400 INVALID_QUERY si no es un string de 2 a 30 caracteres.
 */
export function normalizeUserQuery(raw: unknown): string {
  // ?q=a&q=b llega como arreglo y ?q[x]=a como objeto: ambos se rechazan.
  if (typeof raw !== 'string') throw invalidQuery();
  const q = normalizeUsername(raw);
  if (q.length < USER_QUERY_MIN_LENGTH || q.length > USER_QUERY_MAX_LENGTH) {
    throw invalidQuery();
  }
  return q;
}

/** Escapa %, _ y \ para usar el texto literal en un LIKE con ESCAPE '\'. */
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, '\\$&');
}
