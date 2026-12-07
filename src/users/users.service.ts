import { Injectable } from '@nestjs/common';
import { normalizeUserQuery, type UserSummary } from './users-policy';
import { UsersRepository } from './users.repository';

@Injectable()
export class UsersService {
  constructor(private readonly repo: UsersRepository) {}

  /** Busca por prefijo de username, sin incluir a quien consulta. */
  async search(userId: string, rawQuery: unknown): Promise<UserSummary[]> {
    const prefix = normalizeUserQuery(rawQuery);
    return this.repo.searchByPrefix(prefix, userId);
  }
}
