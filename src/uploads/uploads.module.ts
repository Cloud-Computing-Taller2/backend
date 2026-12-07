import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { FileEntity } from '../entities/file.entity';
import { PermissionsModule } from '../permissions';
import { UploadsController } from './uploads.controller';
import { UploadsService } from './uploads.service';
import { UploadsRepository } from './uploads.repository';
import { UploadQueue } from './upload-queue';
import { UploadStorage } from './upload-storage';

@Module({
  imports: [TypeOrmModule.forFeature([FileEntity]), PermissionsModule],
  controllers: [UploadsController],
  providers: [UploadsService, UploadsRepository, UploadQueue, UploadStorage],
  exports: [UploadsRepository, UploadQueue, UploadStorage],
})
export class UploadsModule {}
