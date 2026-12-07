import { Injectable } from '@nestjs/common';
import type { UserSummary } from './users-policy';
import { UsersRepository } from './users.repository';

@Injectable()
export class UsersService {
  constructor(private readonly repo: UsersRepository) {}

  /** Busca por prefijo de username, sin incluir a quien consulta. */
  search(_userId: string, _rawQuery: unknown): Promise<UserSummary[]> {
    return Promise.reject(new Error('No implementado'));
  }
}
