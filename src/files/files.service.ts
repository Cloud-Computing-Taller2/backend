import { Inject, Injectable, Logger } from '@nestjs/common';
import { rm } from 'node:fs/promises';
import { apiError, bodyObject, validateResourceName } from '../common';
import { APP_CONFIG } from '../infra/infra.module';
import type { AppConfig } from '../infra/config';
import type { FileStatus } from '../uploads/upload-policy';
import { mimeTypeFor, tmpPaths } from '../uploads/upload-policy';
import { DeleteObjectsError, FileStorage } from './file-storage';
import { FileRow, FilesRepository } from './files.repository';

/** Archivo en las respuestas de la API; mismos campos que GET /files/:id/status. */
export interface FileView {
  id: string;
  name: string;
  folderId: string;
  contentType: string | null;
  sizeBytes: number;
  status: FileStatus;
  createdAt: string;
}

/** Respuesta de GET /files/:id/download. */
export interface DownloadView {
  url: string;
  /** Segundos de vigencia de la URL. */
  expiresIn: number;
  expiresAt: string;
}

export function toFileView(row: FileRow): FileView {
  return {
    id: row.id,
    name: row.name,
    folderId: row.folderId,
    contentType: row.contentType,
    sizeBytes: row.sizeBytes,
    status: row.status,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

export function fileNotFound() {
  return apiError(404, 'FILE_NOT_FOUND', 'El archivo no existe');
}

export function duplicateFileName(name: string) {
  return apiError(
    409,
    'DUPLICATE_NAME',
    `Ya existe un archivo llamado "${name}" en esta carpeta`,
  );
}

/**
 * Renombrar, eliminar y descargar archivos. Los permisos (edit o read) ya
 * los revisó @RequirePermission en el controlador.
 */
@Injectable()
export class FilesService {
  private readonly logger = new Logger(FilesService.name);

  constructor(
    private readonly repo: FilesRepository,
    private readonly storage: FileStorage,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * PATCH /files/:id { name }. Cambia el nombre visible sin tocar s3_key. La
   * extensión debe seguir siendo del mismo tipo: el tipo se validó al subir
   * y es el que se usa al descargar.
   */
  async rename(fileId: string, body: unknown): Promise<FileView> {
    const name = validateResourceName(bodyObject(body).name);
    const current = await this.repo.findById(fileId);
    if (!current || current.status === 'cancelled') throw fileNotFound();
    if (name === current.name) return toFileView(current);

    const currentType = current.contentType ?? mimeTypeFor(current.name);
    if (mimeTypeFor(name) !== currentType) {
      throw apiError(
        400,
        'EXTENSION_CHANGE_NOT_ALLOWED',
        'El nuevo nombre debe mantener la extensión del archivo',
      );
    }

    const renamed = await this.repo.rename(fileId, name);
    if (renamed === 'duplicate') throw duplicateFileName(name);
    if (!renamed) throw fileNotFound();
    return toFileView(renamed);
  }

  /**
   * DELETE /files/:id. Borra primero la fila y después el objeto del bucket:
   * si S3 falla queda un objeto huérfano, nunca una fila que apunta a un
   * objeto borrado. Si la carga seguía en curso, el worker ve que la fila ya
   * no existe y limpia lo que haya subido.
   */
  async remove(fileId: string): Promise<void> {
    const row = await this.repo.delete(fileId);
    if (!row) throw fileNotFound();

    await rm(tmpPaths(this.config.uploads.tmpDir, row.id).complete, {
      force: true,
    }).catch(() => undefined);
    if (row.s3Key) await this.deleteObjectsQuietly([row.s3Key]);
  }

  /** GET /files/:id/download: URL firmada que vence en pocos minutos. */
  async download(fileId: string): Promise<DownloadView> {
    const row = await this.repo.findById(fileId);
    if (!row || row.status === 'cancelled') throw fileNotFound();
    if (row.status !== 'ready' || !row.s3Key) {
      throw apiError(
        409,
        'FILE_NOT_READY',
        'El archivo todavía no termina de subirse',
      );
    }
    const { url, expiresIn } = await this.storage.downloadUrl(
      row.s3Key,
      row.name,
      row.contentType,
    );
    return {
      url,
      expiresIn,
      expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
    };
  }

  /**
   * Borra objetos del bucket sin fallar la petición: la base ya se actualizó
   * y el usuario no puede hacer nada con el error. Queda en el log.
   */
  async deleteObjectsQuietly(keys: readonly string[]): Promise<void> {
    if (keys.length === 0) return;
    try {
      await this.storage.deleteObjects(keys);
    } catch (err) {
      const failed =
        err instanceof DeleteObjectsError ? err.failedKeys : [...keys];
      this.logger.error(
        `Quedaron ${failed.length} objetos huérfanos en el bucket: ${failed.slice(0, 20).join(', ')}`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }
}
