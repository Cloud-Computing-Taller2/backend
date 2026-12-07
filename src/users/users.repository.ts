import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  escapeLike,
  USER_SEARCH_LIMIT,
  type UserSummary,
} from './users-policy';

/**
 * Prefijo de username: $1 llega escapado, así que %, _ y \ del usuario son
 * literales. Los username se guardan en minúsculas, por eso basta LIKE.
 * Solo se leen id y username: nunca email ni hash.
 */
const SEARCH_SQL = `
  SELECT id, username
    FROM users
   WHERE username LIKE $1 || '%' ESCAPE '\\'
     AND id <> $2
   ORDER BY username
   LIMIT ${USER_SEARCH_LIMIT}`;

/** Acceso a la base para /users, con SQL parametrizado. */
@Injectable()
export class UsersRepository {
  constructor(private readonly dataSource: DataSource) {}

  /**
   * Usuarios cuyo username empieza literalmente con prefix, sin excludeId,
   * ordenados por username y con un máximo de USER_SEARCH_LIMIT.
   */
  async searchByPrefix(
    prefix: string,
    excludeId: string,
  ): Promise<UserSummary[]> {
    const rows: UserSummary[] = await this.dataSource.query(SEARCH_SQL, [
      escapeLike(prefix),
      excludeId,
    ]);
    return rows.map(({ id, username }) => ({ id, username }));
  }
}
