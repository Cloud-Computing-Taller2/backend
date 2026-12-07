import { apiError } from './api-error';

/** Largo máximo del nombre de una carpeta o un archivo. */
export const MAX_NAME_LENGTH = 255;

/**
 * Valida el nombre de una carpeta o un archivo y lo devuelve sin espacios
 * en los extremos y en Unicode NFC. Rechaza (400 INVALID_NAME) en vez de
 * corregir: el usuario ve exactamente el nombre que escribió.
 */
export function validateResourceName(value: unknown): string {
  if (typeof value !== 'string') {
    throw apiError(400, 'INVALID_NAME', 'El nombre es obligatorio');
  }
  const name = value.trim().normalize('NFC');
  if (name === '') {
    throw apiError(400, 'INVALID_NAME', 'El nombre no puede estar vacío');
  }
  if (name.length > MAX_NAME_LENGTH) {
    throw apiError(
      400,
      'INVALID_NAME',
      `El nombre no puede tener más de ${MAX_NAME_LENGTH} caracteres`,
    );
  }
  if (/[/\\]/.test(name)) {
    throw apiError(400, 'INVALID_NAME', 'El nombre no puede contener / ni \\');
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(name)) {
    throw apiError(
      400,
      'INVALID_NAME',
      'El nombre no puede contener caracteres de control',
    );
  }
  if (name === '.' || name === '..') {
    throw apiError(400, 'INVALID_NAME', 'El nombre no es válido');
  }
  return name;
}

/** Valida que el cuerpo sea un objeto JSON y lo devuelve. */
export function bodyObject(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw apiError(
      400,
      'VALIDATION_ERROR',
      'El cuerpo debe ser un objeto JSON',
    );
  }
  return body as Record<string, unknown>;
}
