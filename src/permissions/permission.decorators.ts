import { applyDecorators, SetMetadata, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import {
  PERMISSION_REQUIREMENT,
  PermissionGuard,
  type PermissionRequirement,
} from './permission.guard';
import type { Access, ResourceType } from './permission.types';

/**
 * Exige sesión y permiso sobre el recurso cuyo id viene en req.params[param].
 * Aplica primero JwtAuthGuard (401) y después PermissionGuard (400 INVALID_ID,
 * 404 RESOURCE_NOT_FOUND o 403 FORBIDDEN). Si pasa, el handler recibe
 * req.permission = { type, id, level }. El módulo del controlador debe
 * importar PermissionsModule.
 *
 * @example
 * ```ts
 * @Patch(':id')
 * @RequirePermission('file', 'edit')
 * rename(@Param('id') id: string, @Body() body: unknown) { ... }
 *
 * @Get(':folderId/items')
 * @RequirePermission('folder', 'read', 'folderId')
 * list(@Param('folderId') folderId: string) { ... }
 * ```
 */
export const RequirePermission = (
  type: ResourceType,
  access: Access,
  param = 'id',
) =>
  applyDecorators(
    SetMetadata(PERMISSION_REQUIREMENT, {
      type,
      access,
      param,
    } satisfies PermissionRequirement),
    UseGuards(JwtAuthGuard, PermissionGuard),
  );
