import { Controller, Get, Query } from '@nestjs/common';
import { CurrentUserId, RequireAuth } from '../auth/auth.decorators';
import type { UserSummary } from './users-policy';
import { UsersService } from './users.service';

/**
 * GET /users?q=   buscador del diálogo "Compartir": hasta 10 usuarios cuyo
 *                 username empieza con q, sin incluir a quien consulta.
 */
@Controller('users')
@RequireAuth()
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  search(
    @CurrentUserId() userId: string,
    @Query('q') q: unknown,
  ): Promise<UserSummary[]> {
    return this.users.search(userId, q);
  }
}
