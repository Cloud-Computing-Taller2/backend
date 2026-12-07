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

export function toSharedWithMeItem(_row: SharedWithMeRow): SharedWithMeItem {
  throw new Error('Sin implementar');
}
