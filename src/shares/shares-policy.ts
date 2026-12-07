import type { Access, ResourceType } from '../permissions/permission.types';

/** Body de POST /shares ya validado y normalizado. */
export interface CreateShareInput {
  resourceType: ResourceType;
  resourceId: string;
  /** Username del destinatario, normalizado. */
  username: string;
  permission: Access;
}

/** Recurso de GET /shares?resourceType=&resourceId=. */
export interface ResourceRef {
  resourceType: ResourceType;
  resourceId: string;
}

/** Valida el body de POST /shares. */
export function validateCreateShare(_body: unknown): CreateShareInput {
  throw new Error('Sin implementar');
}

/** Valida la query de GET /shares. */
export function validateShareQuery(_query: unknown): ResourceRef {
  throw new Error('Sin implementar');
}
