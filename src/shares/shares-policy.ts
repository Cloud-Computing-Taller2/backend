import { HttpException } from '@nestjs/common';
import { normalizeUsername } from '../auth/auth-policy';
import type { Access, ResourceType } from '../permissions/permission.types';
import { apiError, parseIdOrThrow } from '../uploads/upload-policy';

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

const RESOURCE_TYPES: readonly ResourceType[] = ['file', 'folder'];
// 'owner' no se puede compartir: solo read o edit.
const SHARE_PERMISSIONS: readonly Access[] = ['read', 'edit'];

function invalid(message: string): HttpException {
  return apiError(400, 'VALIDATION_ERROR', message);
}

function asObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalid('El cuerpo debe ser un objeto JSON');
  }
  return value as Record<string, unknown>;
}

function parseResourceType(value: unknown): ResourceType {
  const type = RESOURCE_TYPES.find((t) => t === value);
  if (!type) throw invalid('resourceType debe ser "file" o "folder"');
  return type;
}

/** Id como string; en el body JSON también se acepta un entero positivo. */
function parseResourceId(value: unknown): string {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    return String(value);
  }
  return parseIdOrThrow(value, 'resourceId');
}

/** Valida el body de POST /shares. */
export function validateCreateShare(body: unknown): CreateShareInput {
  const { resourceType, resourceId, username, permission } = asObject(body);

  const type = parseResourceType(resourceType);
  const id = parseResourceId(resourceId);

  const cleanUsername =
    typeof username === 'string' ? normalizeUsername(username) : '';
  if (cleanUsername === '') {
    throw invalid('El username del destinatario es obligatorio');
  }

  const level = SHARE_PERMISSIONS.find((p) => p === permission);
  if (!level) throw invalid('permission debe ser "read" o "edit"');

  return {
    resourceType: type,
    resourceId: id,
    username: cleanUsername,
    permission: level,
  };
}

/** Valida la query de GET /shares. */
export function validateShareQuery(query: unknown): ResourceRef {
  const { resourceType, resourceId } = asObject(query);
  return {
    resourceType: parseResourceType(resourceType),
    resourceId: parseIdOrThrow(resourceId, 'resourceId'),
  };
}
