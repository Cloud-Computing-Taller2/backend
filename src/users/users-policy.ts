import { HttpException } from '@nestjs/common';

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

/**
 * Normaliza q (trim y minúsculas) y valida su largo.
 * Lanza 400 INVALID_QUERY si no es un string de 2 a 30 caracteres.
 */
export function normalizeUserQuery(_raw: unknown): string {
  throw new HttpException('No implementado', 501);
}

/** Escapa %, _ y \ para usar el texto literal en un LIKE con ESCAPE '\'. */
export function escapeLike(_text: string): string {
  throw new Error('No implementado');
}
