import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { UserSummary } from './users-policy';

/** Acceso a la base para /users, con SQL parametrizado. */
@Injectable()
export class UsersRepository {
  constructor(private readonly dataSource: DataSource) {}

  /**
   * Usuarios cuyo username empieza literalmente con prefix, sin excludeId,
   * ordenados por username y con un máximo de USER_SEARCH_LIMIT.
   */
  searchByPrefix(_prefix: string, _excludeId: string): Promise<UserSummary[]> {
    return Promise.reject(new Error('No implementado'));
  }
}
