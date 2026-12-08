import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { isUniqueViolation } from '../common';
import {
  FileDbRow,
  fileColumns,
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
  /** «Mi unidad»: la raíz del usuario, que no se renombra, borra ni comparte. */
  isRoot: boolean;
  createdAt: Date;
}

interface FolderDbRow {
  id: string;
  owner_id: string;
  parent_id: string | null;
  name: string;
  is_root: boolean;
  created_at: Date;
}

export type CreateFolderResult =
  FolderRow | 'duplicate' | 'parent-missing' | 'too-deep';

/** 'root' si la carpeta es «Mi unidad». */
export type RenameFolderResult = FolderRow | 'duplicate' | 'root' | null;

/** Carpeta o archivo de un listado, con el dueño y si está compartido. */
export interface ListedExtras {
  ownerUsername: string;
  /** Tiene al menos un share directo vigente. */
  shared: boolean;
}
export type FolderItemRow = FolderRow & ListedExtras;
export type FileItemRow = FileRow & ListedExtras;

export interface AncestorRow {
  id: string;
  name: string;
}

interface ExtrasDbRow {
  owner_username: string;
  shared: boolean;
}

function withExtras<T>(row: T, r: ExtrasDbRow): T & ListedExtras {
  return { ...row, ownerUsername: r.owner_username, shared: r.shared };
}

export interface DeletedTree {
  /** Claves del bucket de todos los archivos que había en el árbol. */
  keys: string[];
}

const FOLDER_COLUMNS = 'id, owner_id, parent_id, name, is_root, created_at';

function toFolderRow(r: FolderDbRow): FolderRow {
  return {
    id: r.id,
    ownerId: r.owner_id,
    parentId: r.parent_id,
    name: r.name,
    isRoot: r.is_root,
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
 * UNION ALL) termina aunque hubiera un ciclo en parent_id. La raíz del
 * usuario no se borra: en ese caso is_root viene en true y keys vacío.
 */
const DELETE_TREE_SQL = `
  WITH RECURSIVE target AS (
    SELECT id, is_root FROM folders WHERE id = $1
  ),
  tree AS (
    SELECT id FROM target WHERE NOT is_root
    UNION
    SELECT f.id FROM folders f JOIN tree t ON f.parent_id = t.id
  ),
  deleted AS (
    DELETE FROM folders WHERE id = $1 AND NOT is_root RETURNING id
  )
  SELECT EXISTS (SELECT 1 FROM deleted) AS deleted,
         COALESCE((SELECT is_root FROM target), false) AS is_root,
         ARRAY(
           SELECT s3_key FROM files
            WHERE folder_id IN (SELECT id FROM tree) AND s3_key IS NOT NULL
         ) AS keys`;

/** Columna shared: si la fila de alias tiene shares directos vigentes. */
function sharedSql(column: 'folder_id' | 'file_id', alias: string): string {
  return `EXISTS (
      SELECT 1 FROM shares s
       WHERE s.${column} = ${alias}.id
         AND (s.expires_at IS NULL OR s.expires_at > now())
    ) AS shared`;
}

/** Carpetas con el username del dueño y si están compartidas; se completa con WHERE. */
const FOLDER_ITEMS_SQL = `
  SELECT d.id, d.owner_id, d.parent_id, d.name, d.is_root, d.created_at,
         u.username AS owner_username,
         ${sharedSql('folder_id', 'd')}
    FROM folders d
    JOIN users u ON u.id = d.owner_id`;

/**
 * Carpetas visibles entre la raíz y $1 (sin incluirla), de la raíz hacia
 * abajo, para la ruta de navegación. Sube por parent_id y corta en la
 * carpeta más alta a la que $2 tiene acceso: la que es suya o la que le
 * compartieron. Por encima de esa no muestra nada, para no revelar nombres
 * de carpetas ajenas. $3 limita la subida por si hay ciclos.
 */
const ANCESTORS_SQL = `
  WITH RECURSIVE chain AS (
    SELECT id, parent_id, owner_id, name, 0 AS depth
      FROM folders WHERE id = $1
    UNION ALL
    SELECT p.id, p.parent_id, p.owner_id, p.name, c.depth + 1
      FROM folders p
      JOIN chain c ON p.id = c.parent_id
     WHERE c.depth < $3
  ),
  top AS (
    SELECT MAX(c.depth) AS depth
      FROM chain c
     WHERE c.owner_id = $2
        OR EXISTS (
             SELECT 1 FROM shares s
              WHERE s.folder_id = c.id AND s.grantee_id = $2
                AND (s.expires_at IS NULL OR s.expires_at > now())
           )
  )
  SELECT c.id, c.name
    FROM chain c, top t
   WHERE c.depth > 0 AND c.depth <= t.depth
   ORDER BY c.depth DESC`;

/**
 * Acceso a la tabla folders con SQL parametrizado.
 *
 * Cada usuario tiene una carpeta raíz, «Mi unidad» (is_root), que crea la
 * base al insertar el usuario (dev/db/004_root_folders.sql). Todas las
 * demás carpetas cuelgan de una raíz.
 *
 * Nombres únicos: el índice folders_unique_name_per_parent es por dueño, así
 * que se revisa además a mano bajo un lock de la carpeta padre
 * (FOR NO KEY UPDATE, que no bloquea las cargas de archivos en ella).
 */
@Injectable()
export class FoldersRepository {
  constructor(private readonly dataSource: DataSource) {}

  /** La carpeta con su dueño y si está compartida. */
  async findItemById(id: string): Promise<FolderItemRow | null> {
    const rows: (FolderDbRow & ExtrasDbRow)[] = await this.dataSource.query(
      `${FOLDER_ITEMS_SQL} WHERE d.id = $1`,
      [id],
    );
    return rows[0] ? withExtras(toFolderRow(rows[0]), rows[0]) : null;
  }

  /** Id de la carpeta raíz del usuario; null si no tiene. */
  async findRootId(ownerId: string): Promise<string | null> {
    const rows: { id: string }[] = await this.dataSource.query(
      'SELECT id FROM folders WHERE owner_id = $1 AND is_root',
      [ownerId],
    );
    return rows[0]?.id ?? null;
  }

  /** Carpetas dentro de la raíz del usuario, por nombre. */
  async listRootChildren(ownerId: string): Promise<FolderItemRow[]> {
    const rows: (FolderDbRow & ExtrasDbRow)[] = await this.dataSource.query(
      `${FOLDER_ITEMS_SQL}
        WHERE d.parent_id = (
                SELECT id FROM folders WHERE owner_id = $1 AND is_root
              )
        ORDER BY d.name, d.id`,
      [ownerId],
    );
    return rows.map((r) => withExtras(toFolderRow(r), r));
  }

  /** Subcarpetas directas, por nombre. */
  async listChildren(parentId: string): Promise<FolderItemRow[]> {
    const rows: (FolderDbRow & ExtrasDbRow)[] = await this.dataSource.query(
      `${FOLDER_ITEMS_SQL}
        WHERE d.parent_id = $1
        ORDER BY d.name, d.id`,
      [parentId],
    );
    return rows.map((r) => withExtras(toFolderRow(r), r));
  }

  /** Archivos de la carpeta, por nombre, sin las cargas canceladas. */
  async listFiles(folderId: string): Promise<FileItemRow[]> {
    const rows: (FileDbRow & ExtrasDbRow)[] = await this.dataSource.query(
      `SELECT ${fileColumns('f')},
              u.username AS owner_username,
              ${sharedSql('file_id', 'f')}
         FROM files f
         JOIN users u ON u.id = f.owner_id
        WHERE f.folder_id = $1 AND f.status <> 'cancelled'
        ORDER BY f.name, f.id`,
      [folderId],
    );
    return rows.map((r) => withExtras(toFileRow(r), r));
  }

  /** Ruta de navegación de folderId que userId puede ver; ver ANCESTORS_SQL. */
  async listVisibleAncestors(
    userId: string,
    folderId: string,
  ): Promise<AncestorRow[]> {
    const rows: AncestorRow[] = await this.dataSource.query(ANCESTORS_SQL, [
      folderId,
      userId,
      MAX_FOLDER_DEPTH,
    ]);
    return rows.map(({ id, name }) => ({ id, name }));
  }

  /**
   * Crea una carpeta dentro de parentId. Hereda el dueño de la carpeta padre,
   * para que todo el árbol sea de una sola persona y revocar un share quite
   * el acceso a todo lo de adentro.
   */
  async create(parentId: string, name: string): Promise<CreateFolderResult> {
    try {
      return await this.dataSource.transaction(async (m) => {
        const parent = await lockFolder(m, parentId);
        if (!parent) return 'parent-missing';

        const [{ depth }]: { depth: number }[] = await m.query(DEPTH_SQL, [
          parentId,
          MAX_FOLDER_DEPTH,
        ]);
        if (depth >= MAX_FOLDER_DEPTH) return 'too-deep';
        if (await siblingExists(m, parentId, name, null)) return 'duplicate';

        const rows: FolderDbRow[] = await m.query(
          `INSERT INTO folders (owner_id, parent_id, name)
           VALUES ($1, $2, $3)
           RETURNING ${FOLDER_COLUMNS}`,
          [parent.owner_id, parentId, name],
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
  async rename(id: string, name: string): Promise<RenameFolderResult> {
    try {
      return await this.dataSource.transaction(async (m) => {
        const rows: { parent_id: string | null; is_root: boolean }[] =
          await m.query(
            'SELECT parent_id, is_root FROM folders WHERE id = $1',
            [id],
          );
        if (!rows[0]) return null;
        // is_root no cambia nunca, así que no hace falta lock para esto.
        if (rows[0].is_root) return 'root';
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

  /**
   * Borra la carpeta con todo su contenido; null si no existía y 'root' si
   * es «Mi unidad», que no se borra.
   */
  async deleteTree(id: string): Promise<DeletedTree | 'root' | null> {
    const rows: { deleted: boolean; is_root: boolean; keys: string[] }[] =
      await this.dataSource.query(DELETE_TREE_SQL, [id]);
    const row = rows[0];
    if (row?.is_root) return 'root';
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
