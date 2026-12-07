import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { EffectivePermission, ResourceType } from './permission.types';

@Injectable()
export class PermissionsService {
  constructor(private readonly dataSource: DataSource) {}

  getEffectivePermission(
    _userId: string,
    _type: ResourceType,
    _id: string,
  ): Promise<EffectivePermission> {
    throw new Error('No implementado');
  }
}
