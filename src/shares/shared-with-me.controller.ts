import { Controller, Get } from '@nestjs/common';
import { CurrentUserId, RequireAuth } from '../auth/auth.decorators';
import type { SharedWithMeItem } from './shared-with-me';
import { SharesService } from './shares.service';

/**
 * GET /shared-with-me   recursos compartidos directamente con el usuario,
 *                       vigentes, del más reciente al más antiguo.
 */
@Controller('shared-with-me')
@RequireAuth()
export class SharedWithMeController {
  constructor(private readonly shares: SharesService) {}

  @Get()
  list(@CurrentUserId() userId: string): Promise<SharedWithMeItem[]> {
    return this.shares.listSharedWithMe(userId);
  }
}
