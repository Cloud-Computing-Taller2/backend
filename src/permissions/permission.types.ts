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

/** Accesos que concede cada permiso. */
const ACCESS_BY_PERMISSION: Record<
  Exclude<EffectivePermission, null>,
  readonly Access[]
> = {
  owner: ['read', 'edit'],
  edit: ['read', 'edit'],
  read: ['read'],
};

/**
 * Indica si el permiso efectivo alcanza para el acceso pedido: owner y edit
 * satisfacen edit; owner, edit y read satisfacen read; null no satisface nada.
 */
export function satisfies(
  effective: EffectivePermission,
  required: Access,
): boolean {
  if (typeof effective !== 'string') return false;
  if (!Object.hasOwn(ACCESS_BY_PERMISSION, effective)) return false;
  return ACCESS_BY_PERMISSION[effective].includes(required);
}
