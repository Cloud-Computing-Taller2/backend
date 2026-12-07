import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
} from '@nestjs/common';
import { RequirePermission } from '../permissions';
import { DownloadView, FilesService, FileView } from './files.service';

/**
 * PATCH  /files/:id            { name }; renombra sin tocar la s3_key. Pide edit.
 * DELETE /files/:id            borra la fila y el objeto del bucket; 204. Pide edit.
 * GET    /files/:id/download   { url, expiresIn, expiresAt }. Pide read.
 *
 * POST /files, GET /files/:id/status y DELETE /files/:id/upload están en
 * UploadsController.
 */
@Controller('files')
export class FilesController {
  constructor(private readonly files: FilesService) {}

  @Patch(':id')
  @RequirePermission('file', 'edit')
  rename(@Param('id') id: string, @Body() body: unknown): Promise<FileView> {
    return this.files.rename(id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('file', 'edit')
  remove(@Param('id') id: string): Promise<void> {
    return this.files.remove(id);
  }

  @Get(':id/download')
  @RequirePermission('file', 'read')
  download(@Param('id') id: string): Promise<DownloadView> {
    return this.files.download(id);
  }
}
