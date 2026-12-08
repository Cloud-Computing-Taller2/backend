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
import {
  FolderContents,
  FolderItem,
  FoldersService,
  FolderView,
} from './folders.service';

/**
 * GET    /folders                carpetas dentro de «Mi unidad», con owner y shared.
 * GET    /folders/root           contenido de «Mi unidad», igual que contents.
 * GET    /folders/:id/contents   { folder, ancestors, permission, folders, files }. Pide read.
 * POST   /folders                { name, parentId? }; 201. Sin parentId va a «Mi unidad».
 * PATCH  /folders/:id            { name }. Pide edit; «Mi unidad» no se renombra.
 * DELETE /folders/:id            borra el árbol y sus objetos del bucket; 204. Pide edit.
 */
@Controller('folders')
export class FoldersController {
  constructor(private readonly folders: FoldersService) {}

  @Get()
  @RequireAuth()
  listRoots(@CurrentUserId() userId: string): Promise<FolderItem[]> {
    return this.folders.listRoots(userId);
  }

  @Get('root')
  @RequireAuth()
  rootContents(@CurrentUserId() userId: string): Promise<FolderContents> {
    return this.folders.rootContents(userId);
  }

  @Get(':id/contents')
  @RequirePermission('folder', 'read')
  contents(
    @CurrentUserId() userId: string,
    @Param('id') id: string,
    @Req() req: PermissionRequest,
  ): Promise<FolderContents> {
    // PermissionGuard deja el nivel en req.permission antes del handler.
    return this.folders.contents(userId, id, req.permission!.level);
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
