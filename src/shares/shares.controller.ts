import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUserId, RequireAuth } from '../auth/auth.decorators';
import { ShareView, SharesService } from './shares.service';

/**
 * POST   /shares        { resourceType, resourceId, username, permission };
 *                       201 si es nuevo, 200 si actualizó el permiso.
 * GET    /shares?resourceType=&resourceId=   quién tiene acceso (solo el dueño).
 * DELETE /shares/:id    lo borra su destinatario o quien sea owner del recurso
 *                       (directo o por una carpeta superior); 204.
 */
@Controller('shares')
@RequireAuth()
export class SharesController {
  constructor(private readonly shares: SharesService) {}

  @Post()
  async create(
    @CurrentUserId() userId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ShareView> {
    const { share, created } = await this.shares.create(userId, body);
    res.status(created ? 201 : 200);
    return share;
  }

  @Get()
  list(
    @CurrentUserId() userId: string,
    @Query() query: unknown,
  ): Promise<ShareView[]> {
    return this.shares.list(userId, query);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(
    @CurrentUserId() userId: string,
    @Param('id') id: string,
  ): Promise<void> {
    return this.shares.remove(userId, id);
  }
}
