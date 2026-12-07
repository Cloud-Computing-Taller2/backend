/** Recursos con permisos. */
export type ResourceType = 'file' | 'folder';

/** Acceso que pide una ruta. */
export type Access = 'read' | 'edit';

/** Permiso que tiene un usuario sobre un recurso; null si no tiene ninguno. */
export type EffectivePermission = 'owner' | 'edit' | 'read' | null;

/** Lo que PermissionGuard deja en req.permission. */
export interface GrantedPermission {
  type: ResourceType;
  id: string;
  level: Exclude<EffectivePermission, null>;
}

export function satisfies(
  _effective: EffectivePermission,
  _required: Access,
): boolean {
  throw new Error('No implementado');
}
