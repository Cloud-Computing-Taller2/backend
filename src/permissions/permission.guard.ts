import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { type AuthedRequest, unauthenticated } from '../auth/jwt-auth.guard';
import { apiError, parseIdOrThrow } from '../uploads/upload-policy';
import {
  type Access,
  type GrantedPermission,
  type ResourceType,
  satisfies,
} from './permission.types';
import { PermissionsService } from './permissions.service';

/** Lo que @RequirePermission guarda como metadata de la ruta. */
export interface PermissionRequirement {
  type: ResourceType;
  access: Access;
  /** Nombre del parámetro de ruta que trae el id. */
  param: string;
}

const FORBIDDEN_MESSAGE: Record<Access, string> = {
  read: 'No tienes permiso para ver este recurso',
  edit: 'No tienes permiso para modificar este recurso',
};

export const PERMISSION_REQUIREMENT = Symbol('PERMISSION_REQUIREMENT');

export type PermissionRequest = AuthedRequest & {
  permission?: GrantedPermission;
};

/**
 * Corre después de JwtAuthGuard. Valida el id de la ruta (400 INVALID_ID),
 * pide el permiso efectivo y responde 404 RESOURCE_NOT_FOUND si no hay
 * ninguno (para no revelar que el recurso existe) o 403 FORBIDDEN si no
 * alcanza. Si alcanza, deja req.permission = { type, id, level }.
 */
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly permissions: PermissionsService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const requirement = this.reflector.getAllAndOverride<
      PermissionRequirement | undefined
    >(PERMISSION_REQUIREMENT, [ctx.getHandler(), ctx.getClass()]);
    // Usar el guard sin @RequirePermission es un error de programación:
    // mejor un 500 que dejar pasar la petición.
    if (!requirement) {
      throw new Error('PermissionGuard requiere @RequirePermission()');
    }

    const req = ctx.switchToHttp().getRequest<PermissionRequest>();
    if (!req.user) throw unauthenticated();

    const { type, access, param } = requirement;
    const params = req.params as Record<string, unknown> | undefined;
    const id = parseIdOrThrow(params?.[param]);

    const level = await this.permissions.getEffectivePermission(
      req.user.id,
      type,
      id,
    );
    if (level === null) {
      throw apiError(404, 'RESOURCE_NOT_FOUND', 'El recurso no existe');
    }
    if (!satisfies(level, access)) {
      throw apiError(403, 'FORBIDDEN', FORBIDDEN_MESSAGE[access]);
    }

    req.permission = { type, id, level };
    return true;
  }
}
