import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { Access, ResourceType } from '../permissions/permission.types';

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

/** Acceso a la base para /shares. */
@Injectable()
export class SharesRepository {
  constructor(private readonly dataSource: DataSource) {}

  findUserByUsername(_username: string): Promise<ShareUser | null> {
    throw new Error('Sin implementar');
  }

  findResourceOwner(_type: ResourceType, _id: string): Promise<string | null> {
    throw new Error('Sin implementar');
  }

  upsert(_input: UpsertShareInput): Promise<UpsertShareResult> {
    throw new Error('Sin implementar');
  }

  listByResource(_type: ResourceType, _id: string): Promise<ShareRow[]> {
    throw new Error('Sin implementar');
  }

  findById(
    _id: string,
  ): Promise<{ id: string; ownerId: string; granteeId: string } | null> {
    throw new Error('Sin implementar');
  }

  deleteById(_id: string): Promise<void> {
    throw new Error('Sin implementar');
  }
}
