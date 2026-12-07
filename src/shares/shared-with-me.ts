import type { Access, ResourceType } from '../permissions/permission.types';
import type { FileStatus } from '../uploads/upload-policy';

/**
 * Fila de la consulta de GET /shared-with-me: el share con su dueño y el
 * archivo o la carpeta. Las columnas del recurso que no aplica vienen en null.
 * pg devuelve BIGINT como string.
 */
export interface SharedWithMeRow {
  share_id: string;
  resource_type: ResourceType;
  permission: Access;
  shared_at: Date;
  owner_id: string;
  owner_username: string;
  file_id: string | null;
  file_name: string | null;
  file_folder_id: string | null;
  file_size_bytes: string | null;
  file_content_type: string | null;
  file_status: FileStatus | null;
  folder_id: string | null;
  folder_name: string | null;
}

export interface SharedFileView {
  id: string;
  name: string;
  folderId: string;
  sizeBytes: number;
  contentType: string | null;
  status: FileStatus;
}

export interface SharedFolderView {
  id: string;
  name: string;
}

/** Cada elemento de GET /shared-with-me. Trae file o folder, nunca ambos. */
export interface SharedWithMeItem {
  shareId: string;
  resourceType: ResourceType;
  permission: Access;
  sharedAt: string;
  owner: { id: string; username: string };
  file?: SharedFileView;
  folder?: SharedFolderView;
}

/** Columna que la consulta garantiza para el tipo de recurso del share. */
function required<T>(value: T | null, column: string): T {
  if (value === null) {
    throw new Error(`shared-with-me: ${column} viene en null`);
  }
  return value;
}

/** Convierte una fila de la consulta en la respuesta de la API. */
export function toSharedWithMeItem(row: SharedWithMeRow): SharedWithMeItem {
  const item: SharedWithMeItem = {
    shareId: row.share_id,
    resourceType: row.resource_type,
    permission: row.permission,
    sharedAt: row.shared_at.toISOString(),
    owner: { id: row.owner_id, username: row.owner_username },
  };

  if (row.resource_type === 'file') {
    item.file = {
      id: required(row.file_id, 'file_id'),
      name: required(row.file_name, 'file_name'),
      folderId: required(row.file_folder_id, 'file_folder_id'),
      // BIGINT llega como string; el tamaño cabe sin problema en un number.
      sizeBytes: Number(required(row.file_size_bytes, 'file_size_bytes')),
      contentType: row.file_content_type,
      status: required(row.file_status, 'file_status'),
    };
  } else {
    item.folder = {
      id: required(row.folder_id, 'folder_id'),
      name: required(row.folder_name, 'folder_name'),
    };
  }
  return item;
}
