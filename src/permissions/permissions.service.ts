import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { isId } from '../uploads/upload-policy';
import type { EffectivePermission, ResourceType } from './permission.types';

/** Niveles de carpeta que sube la consulta; corta ciclos en parent_id. */
export const MAX_FOLDER_DEPTH = 64;

/**
 * Permiso efectivo de un usuario sobre un archivo o carpeta, en una sola
 * consulta. Parámetros: $1 = id del usuario, $2 = 'file' | 'folder',
 * $3 = id del recurso. Devuelve una fila { permission } con 'owner', 'edit',
 * 'read' o NULL, o ninguna fila si el recurso no existe.
 */
export const EFFECTIVE_PERMISSION_SQL = `
WITH RECURSIVE
  -- El archivo pedido (vacío si se pide una carpeta o si no existe).
  target_file AS (
    SELECT f.owner_id, f.folder_id
      FROM files f
     WHERE $2::text = 'file' AND f.id = $3
  ),
  -- Dónde empieza la subida: la carpeta pedida o la que contiene el archivo.
  start AS (
    SELECT $3::bigint AS folder_id WHERE $2::text = 'folder'
    UNION ALL
    SELECT folder_id FROM target_file
  ),
  -- Esa carpeta y todos sus ancestros por parent_id, hasta ${MAX_FOLDER_DEPTH} niveles.
  chain AS (
    SELECT d.id, d.owner_id, d.parent_id, 0 AS depth
      FROM folders d
      JOIN start s ON d.id = s.folder_id
    UNION ALL
    SELECT p.id, p.owner_id, p.parent_id, c.depth + 1
      FROM chain c
      JOIN folders p ON p.id = c.parent_id
     WHERE c.depth < ${MAX_FOLDER_DEPTH}
  ),
  -- Shares vigentes hacia el usuario: directo al archivo o a cualquier
  -- carpeta de la cadena.
  grants AS (
    SELECT s.permission
      FROM shares s
     WHERE $2::text = 'file' AND s.file_id = $3
       AND s.grantee_id = $1
       AND (s.expires_at IS NULL OR s.expires_at > now())
    UNION ALL
    SELECT s.permission
      FROM shares s
      JOIN chain c ON s.folder_id = c.id
     WHERE s.grantee_id = $1
       AND (s.expires_at IS NULL OR s.expires_at > now())
  )
SELECT CASE
         -- Reglas 1 y 2: dueño del archivo o de alguna carpeta de la cadena.
         WHEN EXISTS (SELECT 1 FROM target_file WHERE owner_id = $1)
           OR EXISTS (SELECT 1 FROM chain WHERE owner_id = $1) THEN 'owner'
         -- Regla 3: el mayor de los shares; edit le gana a read.
         WHEN EXISTS (SELECT 1 FROM grants WHERE permission = 'edit') THEN 'edit'
         WHEN EXISTS (SELECT 1 FROM grants) THEN 'read'
       END AS permission
 -- Regla 4: si el recurso no existe la cadena queda vacía y no hay fila.
 WHERE EXISTS (SELECT 1 FROM chain)
`;

const RESOURCE_TYPES: readonly ResourceType[] = ['file', 'folder'];
const LEVELS: readonly EffectivePermission[] = ['owner', 'edit', 'read'];

/**
 * Calcula el permiso efectivo de un usuario sobre un archivo o carpeta:
 * dueño del recurso o de una carpeta ancestro → 'owner'; si no, el mayor de
 * los shares vigentes sobre el recurso o sus ancestros; si no, null.
 */
@Injectable()
export class PermissionsService {
  constructor(private readonly dataSource: DataSource) {}

  async getEffectivePermission(
    userId: string,
    type: ResourceType,
    id: string,
  ): Promise<EffectivePermission> {
    if (!RESOURCE_TYPES.includes(type)) {
      throw new Error(`Tipo de recurso desconocido: ${String(type)}`);
    }
    if (!isId(userId) || !isId(id)) return null;

    const rows: { permission: unknown }[] = await this.dataSource.query(
      EFFECTIVE_PERMISSION_SQL,
      [userId, type, id],
    );
    const level = rows[0]?.permission;
    return LEVELS.find((l) => l === level) ?? null;
  }
}
