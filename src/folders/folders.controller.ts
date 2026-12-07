import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { CurrentUserId, RequireAuth } from '../auth';
import { type PermissionRequest, RequirePermission } from '../permissions';
import { FolderContents, FoldersService, FolderView } from './folders.service';

/**
 * GET    /folders                carpetas raíz del usuario.
 * GET    /folders/:id/contents   { folder, permission, folders, files }. Pide read.
 * POST   /folders                { name, parentId? }; 201. Pide edit sobre parentId.
 * PATCH  /folders/:id            { name }. Pide edit.
 * DELETE /folders/:id            borra el árbol y sus objetos del bucket; 204. Pide edit.
 */
@Controller('folders')
export class FoldersController {
  constructor(private readonly folders: FoldersService) {}

  @Get()
  @RequireAuth()
  listRoots(@CurrentUserId() userId: string): Promise<FolderView[]> {
    return this.folders.listRoots(userId);
  }

  @Get(':id/contents')
  @RequirePermission('folder', 'read')
  contents(
    @Param('id') id: string,
    @Req() req: PermissionRequest,
  ): Promise<FolderContents> {
    // PermissionGuard deja el nivel en req.permission antes del handler.
    return this.folders.contents(id, req.permission!.level);
  }

  @Post()
  @HttpCode(201)
  @RequireAuth()
  create(
    @CurrentUserId() userId: string,
    @Body() body: unknown,
  ): Promise<FolderView> {
    return this.folders.create(userId, body);
  }

  @Patch(':id')
  @RequirePermission('folder', 'edit')
  rename(@Param('id') id: string, @Body() body: unknown): Promise<FolderView> {
    return this.folders.rename(id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('folder', 'edit')
  remove(@Param('id') id: string): Promise<void> {
    return this.folders.remove(id);
  }
}
