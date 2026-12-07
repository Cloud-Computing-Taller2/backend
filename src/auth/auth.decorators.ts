import {
  applyDecorators,
  createParamDecorator,
  ExecutionContext,
  UseGuards,
} from '@nestjs/common';
import {
  type AuthedRequest,
  type AuthUser,
  JwtAuthGuard,
  unauthenticated,
} from './jwt-auth.guard';

/** Protege un controlador o un método con JwtAuthGuard. */
export const RequireAuth = () => applyDecorators(UseGuards(JwtAuthGuard));

// Si se usa sin @RequireAuth() no hay req.user: se responde 401 en vez de
// entregar undefined al handler.
function currentUser(ctx: ExecutionContext): AuthUser {
  const user = ctx.switchToHttp().getRequest<AuthedRequest>().user;
  if (!user) throw unauthenticated();
  return user;
}

/** Usuario actual: { id, username }. Requiere @RequireAuth(). */
export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthUser => {
    const { id, username } = currentUser(ctx);
    return { id, username };
  },
);

/** Id del usuario actual, como string. Requiere @RequireAuth(). */
export const CurrentUserId = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string => currentUser(ctx).id,
);
