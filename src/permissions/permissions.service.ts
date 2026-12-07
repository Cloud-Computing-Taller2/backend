import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { isId } from '../uploads/upload-policy';
import type { EffectivePermission, ResourceType } from './permission.types';

// Una consulta fija por tipo: el nombre de la tabla nunca sale de la petición.
const OWNER_QUERY: Record<ResourceType, string> = {
  file: 'SELECT 1 FROM files WHERE id = $1 AND owner_id = $2 LIMIT 1',
  folder: 'SELECT 1 FROM folders WHERE id = $1 AND owner_id = $2 LIMIT 1',
};

/**
 * Calcula el permiso efectivo de un usuario sobre un archivo o carpeta.
 * Por ahora solo reconoce al dueño; la herencia por shares llega en C6 sin
 * cambiar esta firma.
 */
@Injectable()
export class PermissionsService {
  constructor(private readonly dataSource: DataSource) {}

  async getEffectivePermission(
    userId: string,
    type: ResourceType,
    id: string,
  ): Promise<EffectivePermission> {
    if (!Object.hasOwn(OWNER_QUERY, type)) {
      throw new Error(`Tipo de recurso desconocido: ${String(type)}`);
    }
    if (!isId(userId) || !isId(id)) return null;

    const rows: unknown[] = await this.dataSource.query(OWNER_QUERY[type], [
      id,
      userId,
    ]);
    return rows.length > 0 ? 'owner' : null;
  }
}
