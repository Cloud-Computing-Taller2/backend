import { HttpException, Injectable } from '@nestjs/common';
import type { Access, ResourceType } from '../permissions/permission.types';
import { PermissionsService } from '../permissions/permissions.service';
import { apiError, parseIdOrThrow } from '../common';
import { SharedWithMeItem, toSharedWithMeItem } from './shared-with-me';
import { validateCreateShare, validateShareQuery } from './shares-policy';
import { ShareRow, SharesRepository } from './shares.repository';

/** Respuesta de POST /shares y cada elemento de GET /shares. */
export interface ShareView {
  id: string;
  resourceType: ResourceType;
  resourceId: string;
  permission: Access;
  grantee: { id: string; username: string };
  createdAt: string;
}

export interface CreateShareResult {
  share: ShareView;
  /** true → 201; false → 200 (ya existía y se actualizó el permiso). */
  created: boolean;
}

function resourceNotFound(): HttpException {
  return apiError(404, 'RESOURCE_NOT_FOUND', 'El recurso no existe');
}

function shareNotFound(): HttpException {
  return apiError(404, 'SHARE_NOT_FOUND', 'El share no existe');
}

function toView(row: ShareRow): ShareView {
  return {
    id: row.id,
    resourceType: row.resourceType,
    resourceId: row.resourceId,
    permission: row.permission,
    grantee: { id: row.granteeId, username: row.granteeUsername },
    createdAt: row.createdAt.toISOString(),
  };
}

/** Compartir archivos y carpetas con otros usuarios. */
@Injectable()
export class SharesService {
  constructor(
    private readonly permissions: PermissionsService,
    private readonly shares: SharesRepository,
  ) {}

  /**
   * Comparte un recurso del que el usuario es owner. El permiso se revisa
   * antes de buscar al destinatario para no revelar qué usernames existen.
   * Si el destinatario ya tenía un share sobre el recurso, cambia su permiso.
   */
  async create(userId: string, body: unknown): Promise<CreateShareResult> {
    const input = validateCreateShare(body);
    const { resourceType, resourceId, permission } = input;
    await this.requireOwner(
      userId,
      resourceType,
      resourceId,
      'Solo el dueño puede compartir este recurso',
    );
    if (
      resourceType === 'folder' &&
      (await this.shares.isRootFolder(resourceId))
    ) {
      throw apiError(
        403,
        'ROOT_FOLDER_LOCKED',
        '«Mi unidad» no se puede compartir',
      );
    }

    const grantee = await this.shares.findUserByUsername(input.username);
    if (!grantee) {
      throw apiError(404, 'USER_NOT_FOUND', 'El usuario no existe');
    }
    if (grantee.id === userId) {
      throw apiError(
        400,
        'CANNOT_SHARE_WITH_SELF',
        'No puedes compartir contigo mismo',
      );
    }

    // Quien comparte puede ser owner por una carpeta ancestro; el share queda
    // a nombre del dueño del recurso.
    const ownerId = await this.shares.findResourceOwner(
      resourceType,
      resourceId,
    );
    if (ownerId === null) throw resourceNotFound();
    if (grantee.id === ownerId) {
      throw apiError(
        400,
        'CANNOT_SHARE_WITH_OWNER',
        'Ese usuario es el dueño del recurso',
      );
    }

    const saved = await this.shares.upsert({
      ownerId,
      granteeId: grantee.id,
      resourceType,
      resourceId,
      permission,
    });
    return {
      created: saved.created,
      share: {
        id: saved.id,
        resourceType,
        resourceId,
        permission,
        grantee: { id: grantee.id, username: grantee.username },
        createdAt: saved.createdAt.toISOString(),
      },
    };
  }

  /** Quién tiene acceso directo a un recurso. Solo para su owner. */
  async list(userId: string, query: unknown): Promise<ShareView[]> {
    const { resourceType, resourceId } = validateShareQuery(query);
    await this.requireOwner(
      userId,
      resourceType,
      resourceId,
      'Solo el dueño puede ver con quién se comparte este recurso',
    );
    const rows = await this.shares.listByResource(resourceType, resourceId);
    return rows.map(toView);
  }

  /**
   * Borra un share. Pueden hacerlo su destinatario y cualquiera con permiso
   * efectivo owner sobre el recurso: su dueño y también quien es dueño de una
   * carpeta superior, aunque el share haya quedado a nombre de otro (ver
   * create). Para cualquier otro responde 404, igual que si no existiera.
   */
  async remove(userId: string, shareId: string): Promise<void> {
    const id = parseIdOrThrow(shareId);
    const share = await this.shares.findById(id);
    if (!share) throw shareNotFound();
    if (share.granteeId !== userId) {
      const level = await this.permissions.getEffectivePermission(
        userId,
        share.resourceType,
        share.resourceId,
      );
      if (level !== 'owner') throw shareNotFound();
    }
    await this.shares.deleteById(id);
  }

  /**
   * GET /shared-with-me: lo compartido directamente con el usuario, del más
   * reciente al más antiguo. No revisa permisos: el filtro es el grantee.
   */
  async listSharedWithMe(userId: string): Promise<SharedWithMeItem[]> {
    const rows = await this.shares.listSharedWith(userId);
    return rows.map(toSharedWithMeItem);
  }

  /** 404 sin ningún permiso (no revela si existe); 403 si no es owner. */
  private async requireOwner(
    userId: string,
    type: ResourceType,
    id: string,
    forbiddenMessage: string,
  ): Promise<void> {
    const level = await this.permissions.getEffectivePermission(
      userId,
      type,
      id,
    );
    if (level === null) throw resourceNotFound();
    if (level !== 'owner') throw apiError(403, 'FORBIDDEN', forbiddenMessage);
  }
}
