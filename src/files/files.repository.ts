import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { isUniqueViolation } from '../common';
import type { FileStatus } from '../uploads/upload-policy';

/** Fila de files, con BIGINT como string salvo el tamaño. */
export interface FileRow {
  id: string;
  ownerId: string;
  folderId: string;
  name: string;
  s3Key: string | null;
  sizeBytes: number;
  contentType: string | null;
  status: FileStatus;
  createdAt: Date;
}

export interface FileDbRow {
  id: string;
  owner_id: string;
  folder_id: string;
  name: string;
  s3_key: string | null;
  size_bytes: string;
  content_type: string | null;
  status: FileStatus;
  created_at: Date;
}

/** Columnas de files; con alias (por ejemplo 'f') para consultas con JOIN. */
export function fileColumns(alias?: string): string {
  const prefix = alias ? `${alias}.` : '';
  return [
    'id',
    'owner_id',
    'folder_id',
    'name',
    's3_key',
    'size_bytes',
    'content_type',
    'status',
    'created_at',
  ]
    .map((c) => prefix + c)
    .join(', ');
}

const FILE_COLUMNS = fileColumns();

export function toFileRow(r: FileDbRow): FileRow {
  return {
    id: r.id,
    ownerId: r.owner_id,
    folderId: r.folder_id,
    name: r.name,
    s3Key: r.s3_key,
    // BIGINT llega como string; el tamaño cabe sin problema en un number.
    sizeBytes: Number(r.size_bytes),
    contentType: r.content_type,
    status: r.status,
    createdAt: r.created_at,
  };
}

/** Acceso a la tabla files para renombrar, eliminar y descargar. */
@Injectable()
export class FilesRepository {
  constructor(private readonly dataSource: DataSource) {}

  async findById(id: string): Promise<FileRow | null> {
    const rows: FileDbRow[] = await this.dataSource.query(
      `SELECT ${FILE_COLUMNS} FROM files WHERE id = $1`,
      [id],
    );
    return rows[0] ? toFileRow(rows[0]) : null;
  }

  /**
   * Cambia solo el nombre; s3_key no se toca. El UNIQUE (folder_id, name) de
   * la tabla detecta el duplicado aunque dos peticiones lleguen a la vez.
   */
  async rename(
    id: string,
    name: string,
  ): Promise<FileRow | 'duplicate' | null> {
    try {
      // dataSource.query devuelve [filas, cantidad] en UPDATE ... RETURNING.
      const [rows]: [FileDbRow[], number] = await this.dataSource.query(
        `UPDATE files SET name = $2 WHERE id = $1 RETURNING ${FILE_COLUMNS}`,
        [id, name],
      );
      return rows[0] ? toFileRow(rows[0]) : null;
    } catch (err) {
      if (isUniqueViolation(err)) return 'duplicate';
      throw err;
    }
  }

  /** Borra la fila y devuelve lo que había, o null si ya no existía. */
  async delete(id: string): Promise<FileRow | null> {
    const [rows]: [FileDbRow[], number] = await this.dataSource.query(
      `DELETE FROM files WHERE id = $1 RETURNING ${FILE_COLUMNS}`,
      [id],
    );
    return rows[0] ? toFileRow(rows[0]) : null;
  }
}
