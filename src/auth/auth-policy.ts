import { HttpException } from '@nestjs/common';
import { apiError } from '../uploads/upload-policy';

export interface RegisterInput {
  username: string;
  email: string;
  password: string;
}

const USERNAME_RE = /^[a-z0-9._-]{3,30}$/;
// Una sola @, sin espacios y con al menos un punto en el dominio.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_MAX_LENGTH = 254;
// bcrypt ignora lo que pasa de 72 bytes.
const PASSWORD_MIN_BYTES = 8;
const PASSWORD_MAX_BYTES = 72;

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

function invalid(message: string): HttpException {
  return apiError(400, 'VALIDATION_ERROR', message);
}

/** Valida el body de POST /auth/register y devuelve los datos limpios. */
export function validateRegister(body: unknown): RegisterInput {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw invalid('El cuerpo debe ser un objeto JSON');
  }
  const { username, email, password } = body as Record<string, unknown>;

  if (typeof username !== 'string') {
    throw invalid('El username es obligatorio');
  }
  const cleanUsername = normalizeUsername(username);
  if (!USERNAME_RE.test(cleanUsername)) {
    throw invalid(
      'El username debe tener entre 3 y 30 caracteres: letras, números, ".", "_" o "-"',
    );
  }

  if (typeof email !== 'string') {
    throw invalid('El email es obligatorio');
  }
  const cleanEmail = normalizeEmail(email);
  if (cleanEmail.length > EMAIL_MAX_LENGTH || !EMAIL_RE.test(cleanEmail)) {
    throw invalid('El email no es válido');
  }

  if (typeof password !== 'string') {
    throw invalid('La contraseña es obligatoria');
  }
  const bytes = Buffer.byteLength(password, 'utf8');
  if (bytes < PASSWORD_MIN_BYTES || bytes > PASSWORD_MAX_BYTES) {
    throw invalid('La contraseña debe tener entre 8 y 72 bytes');
  }
  if (!/\p{L}/u.test(password) || !/[0-9]/.test(password)) {
    throw invalid('La contraseña debe tener al menos una letra y un número');
  }

  return { username: cleanUsername, email: cleanEmail, password };
}

/** Código de error según el UNIQUE de users que se violó. */
const TAKEN_BY_CONSTRAINT: Record<string, { code: string; message: string }> = {
  users_username_key: {
    code: 'USERNAME_TAKEN',
    message: 'El username ya está en uso',
  },
  users_email_key: {
    code: 'EMAIL_TAKEN',
    message: 'El email ya está registrado',
  },
};

/**
 * Traduce una violación de UNIQUE (23505) en users a un 409.
 * Devuelve null si el error es de otro tipo o de otro constraint.
 */
export function userConflictFrom(err: unknown): HttpException | null {
  const e = err as {
    code?: string;
    constraint?: string;
    driverError?: { code?: string; constraint?: string };
  } | null;
  const code = e?.driverError?.code ?? e?.code;
  const constraint = e?.driverError?.constraint ?? e?.constraint;
  if (code !== '23505' || !constraint) return null;
  const taken = TAKEN_BY_CONSTRAINT[constraint];
  return taken ? apiError(409, taken.code, taken.message) : null;
}

export interface LoginInput {
  /** Username o email, ya normalizado. */
  identifier: string;
  password: string;
}

/**
 * Valida el body de POST /auth/login. El campo username acepta el username
 * o el email; ambos se normalizan igual que en el registro.
 */
export function validateLogin(body: unknown): LoginInput {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw invalid('El cuerpo debe ser un objeto JSON');
  }
  const { username, password } = body as Record<string, unknown>;

  if (typeof username !== 'string' || username.trim() === '') {
    throw invalid('El username o email es obligatorio');
  }
  if (typeof password !== 'string' || password === '') {
    throw invalid('La contraseña es obligatoria');
  }

  return { identifier: normalizeUsername(username), password };
}

/** Mismo error para usuario inexistente y contraseña incorrecta. */
export function invalidCredentials(): HttpException {
  return apiError(
    401,
    'INVALID_CREDENTIALS',
    'Usuario o contraseña incorrectos',
  );
}
