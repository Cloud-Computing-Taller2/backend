export interface AuthConfig {
  jwtSecret: string;
  /** Vigencia del token en segundos. */
  expiresInSeconds: number;
}

export const AUTH_CONFIG = Symbol('AUTH_CONFIG');

export function loadAuthConfig(
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  env: NodeJS.ProcessEnv = process.env,
): AuthConfig {
  throw new Error('Sin implementar');
}
