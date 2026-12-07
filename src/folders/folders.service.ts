import { Injectable } from '@nestjs/common';
import {
  apiError,
  bodyObject,
  parseIdOrThrow,
  validateResourceName,
} from '../common';
import { FilesService, FileView, toFileView } from '../files/files.service';
import {
  type EffectivePermission,
  PermissionsService,
  satisfies,
} from '../permissions';
import { MAX_FOLDER_DEPTH } from '../permissions/permissions.service';
import { FolderRow, FoldersRepository } from './folders.repository';

export interface FolderView {
  id: string;
  name: string;
  /** null en las carpetas raíz. */
  parentId: string | null;
  ownerId: string;
  createdAt: string;
}

/** Respuesta de GET /folders/:id/contents. */
export interface FolderContents {
  folder: FolderView;
  /** Lo que el usuario puede hacer aquí: owner, edit o read. */
  permission: Exclude<EffectivePermission, null>;
  folders: FolderView[];
  files: FileView[];
}

export function toFolderView(row: FolderRow): FolderView {
  return {
    id: row.id,
    name: row.name,
    parentId: row.parentId,
    ownerId: row.ownerId,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

function folderNotFound() {
  return apiError(404, 'FOLDER_NOT_FOUND', 'La carpeta no existe');
}

function duplicateFolderName(name: string) {
  return apiError(
    409,
    'DUPLICATE_NAME',
    `Ya existe una carpeta llamada "${name}" en esta ubicación`,
  );
}

/** parentId del body: ausente o null es la raíz; acepta string o entero. */
function parseParentId(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    return String(value);
  }
  return parseIdOrThrow(value, 'parentId');
}

/**
 * Carpetas: listar, crear, renombrar y eliminar. Las rutas con :id ya pasaron
 * por @RequirePermission; crear revisa aquí el permiso sobre la carpeta padre
 * porque su id viene en el body.
 */
@Injectable()
export class FoldersService {
  constructor(
    private readonly repo: FoldersRepository,
    private readonly permissions: PermissionsService,
    private readonly files: FilesService,
  ) {}

  /** GET /folders: carpetas raíz del usuario. */
  async listRoots(userId: string): Promise<FolderView[]> {
    const rows = await this.repo.listOwnedRoots(userId);
    return rows.map(toFolderView);
  }

  /** GET /folders/:id/contents: subcarpetas y archivos, por nombre. */
  async contents(
    folderId: string,
    permission: Exclude<EffectivePermission, null>,
  ): Promise<FolderContents> {
    const folder = await this.repo.findById(folderId);
    if (!folder) throw folderNotFound();
    const [folders, files] = await Promise.all([
      this.repo.listChildren(folderId),
      this.repo.listFiles(folderId),
    ]);
    return {
      folder: toFolderView(folder),
      permission,
      folders: folders.map(toFolderView),
      files: files.map(toFileView),
    };
  }

  /**
   * POST /folders { name, parentId? }. Sin parentId crea en la raíz del
   * usuario; con parentId pide edit sobre esa carpeta.
   */
  async create(userId: string, body: unknown): Promise<FolderView> {
    const input = bodyObject(body);
    const name = validateResourceName(input.name);
    const parentId = parseParentId(input.parentId);

    if (parentId !== null) {
      const level = await this.permissions.getEffectivePermission(
        userId,
        'folder',
        parentId,
      );
      // 404 también sin permiso, para no revelar que la carpeta existe.
      if (level === null) throw folderNotFound();
      if (!satisfies(level, 'edit')) {
        throw apiError(
          403,
          'FORBIDDEN',
          'No tienes permiso para crear carpetas aquí',
        );
      }
    }

    const result = await this.repo.create(userId, parentId, name);
    switch (result) {
      case 'duplicate':
        throw duplicateFolderName(name);
      case 'parent-missing':
        throw folderNotFound();
      case 'too-deep':
        throw apiError(
          400,
          'FOLDER_TOO_DEEP',
          `No se pueden anidar más de ${MAX_FOLDER_DEPTH} carpetas`,
        );
      default:
        return toFolderView(result);
    }
  }

  /** PATCH /folders/:id { name }. */
  async rename(folderId: string, body: unknown): Promise<FolderView> {
    const name = validateResourceName(bodyObject(body).name);
    const result = await this.repo.rename(folderId, name);
    if (result === 'duplicate') throw duplicateFolderName(name);
    if (!result) throw folderNotFound();
    return toFolderView(result);
  }

  /**
   * DELETE /folders/:id. Borra la carpeta con sus subcarpetas, archivos y
   * shares, y después los objetos del bucket de esos archivos. Las cargas
   * que seguían en curso las limpia el worker al ver que su fila no existe.
   */
  async remove(folderId: string): Promise<void> {
    const deleted = await this.repo.deleteTree(folderId);
    if (!deleted) throw folderNotFound();
    await this.files.deleteObjectsQuietly(deleted.keys);
  }
}
