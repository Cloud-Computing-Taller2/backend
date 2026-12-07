import { Module } from '@nestjs/common';
import { PermissionsModule } from '../permissions';
import { FileStorage } from './file-storage';
import { FilesController } from './files.controller';
import { FilesRepository } from './files.repository';
import { FilesService } from './files.service';

/** Archivos ya subidos: renombrar, eliminar y descargar. */
@Module({
  imports: [PermissionsModule],
  controllers: [FilesController],
  providers: [FilesService, FilesRepository, FileStorage],
  exports: [FilesService, FileStorage],
})
export class FilesModule {}
