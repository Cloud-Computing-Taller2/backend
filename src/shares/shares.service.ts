import { Injectable } from '@nestjs/common';
import type { Access, ResourceType } from '../permissions/permission.types';
import { PermissionsService } from '../permissions/permissions.service';
import { SharesRepository } from './shares.repository';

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

@Injectable()
export class SharesService {
  constructor(
    private readonly permissions: PermissionsService,
    private readonly shares: SharesRepository,
  ) {}

  create(_userId: string, _body: unknown): Promise<CreateShareResult> {
    throw new Error('Sin implementar');
  }

  list(_userId: string, _query: unknown): Promise<ShareView[]> {
    throw new Error('Sin implementar');
  }

  remove(_userId: string, _shareId: string): Promise<void> {
    throw new Error('Sin implementar');
  }
}
