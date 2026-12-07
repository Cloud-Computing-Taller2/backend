import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { isUniqueViolation } from '../common';
import {
  FILE_COLUMNS,
  FileDbRow,
  FileRow,
  toFileRow,
} from '../files/files.repository';
import { MAX_FOLDER_DEPTH } from '../permissions/permissions.service';

/** Fila de folders; pg devuelve BIGINT como string. */
export interface FolderRow {
  id: string;
  ownerId: string;
  parentId: string | null;
  name: string;
  createdAt: Date;
}

interface FolderDbRow {
  id: string;
  owner_id: string;
  parent_id: string | null;
  name: string;
  created_at: Date;
}

export type CreateFolderResult =
  FolderRow | 'duplicate' | 'parent-missing' | 'too-deep';

export interface DeletedTree {
  /** Claves del bucket de todos los archivos que había en el árbol. */
  keys: string[];
}

const FOLDER_COLUMNS = 'id, owner_id, parent_id, name, created_at';

function toFolderRow(r: FolderDbRow): FolderRow {
  return {
    id: r.id,
    ownerId: r.owner_id,
    parentId: r.parent_id,
    name: r.name,
    createdAt: r.created_at,
  };
}

/** Niveles desde la raíz hasta $1, inclusive; corta en $2 por si hay ciclos. */
const DEPTH_SQL = `
  WITH RECURSIVE up AS (
    SELECT id, parent_id, 1 AS depth FROM folders WHERE id = $1
    UNION ALL
    SELECT f.id, f.parent_id, u.depth + 1
      FROM folders f
      JOIN up u ON f.id = u.parent_id
     WHERE u.depth <= $2
  )
  SELECT MAX(depth)::int AS depth FROM up`;

/** Otra carpeta con ese nombre en la misma carpeta padre ($3: id a ignorar). */
const SIBLING_EXISTS_SQL = `
  SELECT 1 FROM folders
   WHERE parent_id = $1 AND name = $2
     AND ($3::bigint IS NULL OR id <> $3)
   LIMIT 1`;

/**
 * Borra una carpeta y devuelve las claves del bucket de los archivos que
 * había en ella y en todas sus subcarpetas. Es una sola sentencia: las
 * claves se leen de la misma foto de la base que ve el DELETE, y el
 * ON DELETE CASCADE borra subcarpetas, archivos y shares. UNION (no
 * UNION ALL) termina aunque hubiera un ciclo en parent_id.
 */
const DELETE_TREE_SQL = `
  WITH RECURSIVE tree AS (
    SELECT id FROM folders WHERE id = $1
    UNION
    SELECT f.id FROM folders f JOIN tree t ON f.parent_id = t.id
  ),
  deleted AS (
    DELETE FROM folders WHERE id = $1 RETURNING id
  )
  SELECT EXISTS (SELECT 1 FROM deleted) AS deleted,
         ARRAY(
           SELECT s3_key FROM files
            WHERE folder_id IN (SELECT id FROM tree) AND s3_key IS NOT NULL
         ) AS keys`;

/**
 * Acceso a la tabla folders con SQL parametrizado.
 *
 * Nombres únicos: el índice folders_unique_name_per_parent es por dueño, así
 * que para subcarpetas se revisa además a mano bajo un lock de la carpeta
 * padre (FOR NO KEY UPDATE, que no bloquea las cargas de archivos en ella).
 * En la raíz alcanza el índice, porque cada usuario tiene su propia raíz.
 */
@Injectable()
export class FoldersRepository {
  constructor(private readonly dataSource: DataSource) {}

  async findById(id: string): Promise<FolderRow | null> {
    const rows: FolderDbRow[] = await this.dataSource.query(
      `SELECT ${FOLDER_COLUMNS} FROM folders WHERE id = $1`,
      [id],
    );
    return rows[0] ? toFolderRow(rows[0]) : null;
  }

  /** Carpetas raíz del usuario, por nombre. */
  async listOwnedRoots(ownerId: string): Promise<FolderRow[]> {
    const rows: FolderDbRow[] = await this.dataSource.query(
      `SELECT ${FOLDER_COLUMNS} FROM folders
        WHERE owner_id = $1 AND parent_id IS NULL
        ORDER BY name, id`,
      [ownerId],
    );
    return rows.map(toFolderRow);
  }

  /** Subcarpetas directas, por nombre. */
  async listChildren(parentId: string): Promise<FolderRow[]> {
    const rows: FolderDbRow[] = await this.dataSource.query(
      `SELECT ${FOLDER_COLUMNS} FROM folders
        WHERE parent_id = $1
        ORDER BY name, id`,
      [parentId],
    );
    return rows.map(toFolderRow);
  }

  /** Archivos de la carpeta, por nombre, sin las cargas canceladas. */
  async listFiles(folderId: string): Promise<FileRow[]> {
    const rows: FileDbRow[] = await this.dataSource.query(
      `SELECT ${FILE_COLUMNS} FROM files
        WHERE folder_id = $1 AND status <> 'cancelled'
        ORDER BY name, id`,
      [folderId],
    );
    return rows.map(toFileRow);
  }

  /**
   * Crea una carpeta. En la raíz su dueño es userId; dentro de otra carpeta
   * hereda el dueño de la carpeta padre, para que todo el árbol sea de una
   * sola persona y revocar un share quite el acceso a todo lo de adentro.
   */
  async create(
    userId: string,
    parentId: string | null,
    name: string,
  ): Promise<CreateFolderResult> {
    try {
      return await this.dataSource.transaction(async (m) => {
        let ownerId = userId;
        if (parentId !== null) {
          const parent = await lockFolder(m, parentId);
          if (!parent) return 'parent-missing';
          ownerId = parent.owner_id;

          const [{ depth }]: { depth: number }[] = await m.query(DEPTH_SQL, [
            parentId,
            MAX_FOLDER_DEPTH,
          ]);
          if (depth >= MAX_FOLDER_DEPTH) return 'too-deep';
          if (await siblingExists(m, parentId, name, null)) return 'duplicate';
        }
        const rows: FolderDbRow[] = await m.query(
          `INSERT INTO folders (owner_id, parent_id, name)
           VALUES ($1, $2, $3)
           RETURNING ${FOLDER_COLUMNS}`,
          [ownerId, parentId, name],
        );
        return toFolderRow(rows[0]);
      });
    } catch (err) {
      if (isUniqueViolation(err)) return 'duplicate';
      throw err;
    }
  }

  /**
   * Cambia el nombre. Bloquea primero la carpeta padre y después actualiza la
   * fila: el mismo orden que sigue el borrado en cascada, así no hay deadlock.
   */
  async rename(
    id: string,
    name: string,
  ): Promise<FolderRow | 'duplicate' | null> {
    try {
      return await this.dataSource.transaction(async (m) => {
        const rows: { parent_id: string | null }[] = await m.query(
          'SELECT parent_id FROM folders WHERE id = $1',
          [id],
        );
        if (!rows[0]) return null;
        const parentId = rows[0].parent_id;
        if (parentId !== null) {
          await lockFolder(m, parentId);
          if (await siblingExists(m, parentId, name, id)) return 'duplicate';
        }
        const [updated]: [FolderDbRow[], number] = await m.query(
          `UPDATE folders SET name = $2 WHERE id = $1
           RETURNING ${FOLDER_COLUMNS}`,
          [id, name],
        );
        return updated[0] ? toFolderRow(updated[0]) : null;
      });
    } catch (err) {
      if (isUniqueViolation(err)) return 'duplicate';
      throw err;
    }
  }

  /** Borra la carpeta con todo su contenido; null si no existía. */
  async deleteTree(id: string): Promise<DeletedTree | null> {
    const rows: { deleted: boolean; keys: string[] }[] =
      await this.dataSource.query(DELETE_TREE_SQL, [id]);
    const row = rows[0];
    return row?.deleted ? { keys: row.keys } : null;
  }
}

function lockFolder(
  m: EntityManager,
  id: string,
): Promise<{ owner_id: string } | undefined> {
  return m
    .query('SELECT owner_id FROM folders WHERE id = $1 FOR NO KEY UPDATE', [id])
    .then((rows: { owner_id: string }[]) => rows[0]);
}

async function siblingExists(
  m: EntityManager,
  parentId: string,
  name: string,
  exceptId: string | null,
): Promise<boolean> {
  const rows: unknown[] = await m.query(SIBLING_EXISTS_SQL, [
    parentId,
    name,
    exceptId,
  ]);
  return rows.length > 0;
}
