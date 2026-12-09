import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { Access, ResourceType } from '../permissions/permission.types';
import type { SharedWithMeRow } from './shared-with-me';

export interface ShareUser {
  id: string;
  username: string;
}

/** Share con el username del destinatario. */
export interface ShareRow {
  id: string;
  ownerId: string;
  granteeId: string;
  granteeUsername: string;
  resourceType: ResourceType;
  resourceId: string;
  permission: Access;
  createdAt: Date;
}

/** Lo que hace falta de un share para decidir quién lo puede borrar. */
export interface ShareRef {
  id: string;
  granteeId: string;
  resourceType: ResourceType;
  resourceId: string;
}

export interface UpsertShareInput {
  ownerId: string;
  granteeId: string;
  resourceType: ResourceType;
  resourceId: string;
  permission: Access;
}

export interface UpsertShareResult {
  id: string;
  createdAt: Date;
  /** true si se insertó; false si ya existía y se actualizó el permiso. */
  created: boolean;
}

const OWNER_SQL: Record<ResourceType, string> = {
  file: 'SELECT owner_id FROM files WHERE id = $1',
  folder: 'SELECT owner_id FROM folders WHERE id = $1',
};

/**
 * Inserta o actualiza el share de un destinatario sobre un recurso. El
 * ON CONFLICT apunta al índice único parcial de cada columna, así que dos
 * peticiones simultáneas no crean dos filas. Volver a compartir deja el
 * share sin vencimiento. xmax = 0 solo en filas recién insertadas.
 */
const UPSERT_SQL: Record<ResourceType, string> = {
  file: `
    INSERT INTO shares (owner_id, grantee_id, file_id, permission)
    VALUES ($1, $2, $3, $4)
    ON CONFLICT (grantee_id, file_id) WHERE file_id IS NOT NULL
    DO UPDATE SET permission = EXCLUDED.permission,
                  owner_id = EXCLUDED.owner_id,
                  expires_at = NULL
    RETURNING id, created_at, (xmax = 0) AS created`,
  folder: `
    INSERT INTO shares (owner_id, grantee_id, folder_id, permission)
    VALUES ($1, $2, $3, $4)
    ON CONFLICT (grantee_id, folder_id) WHERE folder_id IS NOT NULL
    DO UPDATE SET permission = EXCLUDED.permission,
                  owner_id = EXCLUDED.owner_id,
                  expires_at = NULL
    RETURNING id, created_at, (xmax = 0) AS created`,
};

/** Shares vigentes de un recurso: quién tiene acceso directo a él. */
const LIST_SQL: Record<ResourceType, string> = {
  file: listSql('file_id'),
  folder: listSql('folder_id'),
};

function listSql(column: 'file_id' | 'folder_id'): string {
  return `
    SELECT s.id, s.owner_id, s.grantee_id, u.username AS grantee_username,
           s.${column} AS resource_id, s.permission, s.created_at
      FROM shares s
      JOIN users u ON u.id = s.grantee_id
     WHERE s.${column} = $1
       AND (s.expires_at IS NULL OR s.expires_at > now())
     ORDER BY s.id`;
}

/**
 * Lo compartido directamente con $1, en una sola consulta: el dueño y el
 * recurso vienen por JOIN. Deja fuera los shares vencidos y los archivos que
 * no están en 'ready' (cargas en curso, con error o canceladas). Los hijos de
 * una carpeta compartida no se listan: se ven al entrar a la carpeta. Los
 * shares creados en el mismo instante se ordenan por id, el más nuevo primero.
 */
const SHARED_WITH_SQL = `
  SELECT s.id AS share_id,
         CASE WHEN s.file_id IS NOT NULL THEN 'file' ELSE 'folder' END
           AS resource_type,
         s.permission,
         s.created_at AS shared_at,
         o.id AS owner_id,
         o.username AS owner_username,
         f.id AS file_id,
         f.name AS file_name,
         f.folder_id AS file_folder_id,
         f.size_bytes AS file_size_bytes,
         f.content_type AS file_content_type,
         f.status AS file_status,
         d.id AS folder_id,
         d.name AS folder_name
    FROM shares s
    JOIN users o ON o.id = s.owner_id
    LEFT JOIN files f ON f.id = s.file_id
    LEFT JOIN folders d ON d.id = s.folder_id
   WHERE s.grantee_id = $1
     AND (s.expires_at IS NULL OR s.expires_at > now())
     AND (f.status = 'ready' OR d.id IS NOT NULL)
   ORDER BY s.created_at DESC, s.id DESC`;

interface ShareDbRow {
  id: string;
  owner_id: string;
  grantee_id: string;
  grantee_username: string;
  resource_id: string;
  permission: Access;
  created_at: Date;
}

/** Acceso a la base para /shares, con SQL parametrizado. */
@Injectable()
export class SharesRepository {
  constructor(private readonly dataSource: DataSource) {}

  async findUserByUsername(username: string): Promise<ShareUser | null> {
    const rows: ShareUser[] = await this.dataSource.query(
      'SELECT id, username FROM users WHERE username = $1',
      [username],
    );
    return rows[0] ?? null;
  }

  async findResourceOwner(
    type: ResourceType,
    id: string,
  ): Promise<string | null> {
    const rows: { owner_id: string }[] = await this.dataSource.query(
      OWNER_SQL[type],
      [id],
    );
    return rows[0]?.owner_id ?? null;
  }

  /** Si la carpeta es «Mi unidad» de su dueño, que no se comparte. */
  async isRootFolder(id: string): Promise<boolean> {
    const rows: unknown[] = await this.dataSource.query(
      'SELECT 1 FROM folders WHERE id = $1 AND is_root',
      [id],
    );
    return rows.length > 0;
  }

  async upsert(input: UpsertShareInput): Promise<UpsertShareResult> {
    const rows: { id: string; created_at: Date; created: boolean }[] =
      await this.dataSource.query(UPSERT_SQL[input.resourceType], [
        input.ownerId,
        input.granteeId,
        input.resourceId,
        input.permission,
      ]);
    const row = rows[0];
    return { id: row.id, createdAt: row.created_at, created: row.created };
  }

  async listByResource(type: ResourceType, id: string): Promise<ShareRow[]> {
    const rows: ShareDbRow[] = await this.dataSource.query(LIST_SQL[type], [
      id,
    ]);
    return rows.map((r) => ({
      id: r.id,
      ownerId: r.owner_id,
      granteeId: r.grantee_id,
      granteeUsername: r.grantee_username,
      resourceType: type,
      resourceId: r.resource_id,
      permission: r.permission,
      createdAt: r.created_at,
    }));
  }

  /** El share con su destinatario y el recurso al que apunta. */
  async findById(id: string): Promise<ShareRef | null> {
    const rows: {
      id: string;
      grantee_id: string;
      file_id: string | null;
      folder_id: string | null;
    }[] = await this.dataSource.query(
      'SELECT id, grantee_id, file_id, folder_id FROM shares WHERE id = $1',
      [id],
    );
    const row = rows[0];
    if (!row) return null;
    // shares_exactly_one_target: uno de los dos viene siempre.
    return row.file_id !== null
      ? {
          id: row.id,
          granteeId: row.grantee_id,
          resourceType: 'file',
          resourceId: row.file_id,
        }
      : {
          id: row.id,
          granteeId: row.grantee_id,
          resourceType: 'folder',
          resourceId: row.folder_id!,
        };
  }

  async deleteById(id: string): Promise<void> {
    await this.dataSource.query('DELETE FROM shares WHERE id = $1', [id]);
  }

  /** Shares vigentes cuyo destinatario es granteeId, con dueño y recurso. */
  listSharedWith(granteeId: string): Promise<SharedWithMeRow[]> {
    return this.dataSource.query(SHARED_WITH_SQL, [granteeId]);
  }
}
