import type { JwtModuleOptions } from '@nestjs/jwt';

/** Configuración de los JWT de acceso, desde variables de entorno. */
export interface AuthConfig {
  jwtSecret: string;
  /** Vigencia del token en segundos. */
  expiresInSeconds: number;
}

export const AUTH_CONFIG = Symbol('AUTH_CONFIG');

const MIN_SECRET_LENGTH = 32;
const DEFAULT_EXPIRES_IN = '1h';
const UNIT_SECONDS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };

function parseExpiresIn(raw: string): number {
  const match = /^(\d+)([smhd]?)$/.exec(raw);
  const seconds = match
    ? Number(match[1]) * UNIT_SECONDS[match[2] || 's']
    : NaN;
  if (!Number.isSafeInteger(seconds) || seconds <= 0) {
    throw new Error(
      `JWT_EXPIRES_IN debe ser un entero positivo de segundos o terminar en s, m, h o d (por ejemplo "1h"), llegó "${raw}"`,
    );
  }
  return seconds;
}

export function loadAuthConfig(
  env: NodeJS.ProcessEnv = process.env,
): AuthConfig {
  const secret = env.JWT_SECRET;
  if (!secret) {
    throw new Error(
      'Falta la variable de entorno JWT_SECRET (genérala con: openssl rand -base64 48)',
    );
  }
  // El valor no va en el mensaje para no dejar el secreto en los logs.
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `JWT_SECRET debe tener al menos ${MIN_SECRET_LENGTH} caracteres, tiene ${secret.length} (genérala con: openssl rand -base64 48)`,
    );
  }
  return {
    jwtSecret: secret,
    expiresInSeconds: parseExpiresIn(env.JWT_EXPIRES_IN || DEFAULT_EXPIRES_IN),
  };
}

/** Opciones de JwtModule: HS256 al firmar y solo HS256 al verificar. */
export function jwtModuleOptions(config: AuthConfig): JwtModuleOptions {
  return {
    secret: config.jwtSecret,
    signOptions: { algorithm: 'HS256', expiresIn: config.expiresInSeconds },
    verifyOptions: { algorithms: ['HS256'] },
  };
}
