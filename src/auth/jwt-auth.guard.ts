import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { apiError, isId } from '../uploads/upload-policy';

/** Usuario autenticado que el guard deja en req.user. */
export interface AuthUser {
  id: string;
  username: string;
}

export type AuthedRequest = Request & { user?: AuthUser };

// Esquema sin distinguir mayúsculas y un solo token con forma de JWS compacto.
const BEARER_RE = /^Bearer +([\w-]+\.[\w-]+\.[\w-]*)$/i;

export function unauthenticated(
  message = 'Debes iniciar sesión',
): ReturnType<typeof apiError> {
  return apiError(401, 'UNAUTHENTICATED', message);
}

/** Saca { id, username } del payload, o null si no tiene esa forma. */
function userFromPayload(payload: unknown): AuthUser | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const { sub, username } = payload as Record<string, unknown>;
  if (!isId(sub) || typeof username !== 'string' || username === '') {
    return null;
  }
  return { id: sub, username };
}

/**
 * Exige Authorization: Bearer <jwt>. Verifica firma (solo HS256, según
 * jwtModuleOptions) y vigencia, y deja req.user = { id, username }.
 * Cualquier falla responde 401 UNAUTHENTICATED.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly jwt: JwtService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const token = BEARER_RE.exec(req.headers.authorization ?? '')?.[1];
    if (!token) throw unauthenticated();

    let payload: unknown;
    try {
      payload = await this.jwt.verifyAsync<object>(token);
    } catch (err) {
      const expired = (err as { name?: string }).name === 'TokenExpiredError';
      throw unauthenticated(
        expired ? 'La sesión expiró' : 'El token de acceso no es válido',
      );
    }

    const user = userFromPayload(payload);
    if (!user) throw unauthenticated('El token de acceso no es válido');
    req.user = user;
    return true;
  }
}
