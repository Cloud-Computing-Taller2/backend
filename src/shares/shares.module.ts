import { Module } from '@nestjs/common';
import { PermissionsModule } from '../permissions/permissions.module';
import { SharedWithMeController } from './shared-with-me.controller';
import { SharesController } from './shares.controller';
import { SharesRepository } from './shares.repository';
import { SharesService } from './shares.service';

@Module({
  imports: [PermissionsModule],
  controllers: [SharesController, SharedWithMeController],
  providers: [SharesService, SharesRepository],
})
export class SharesModule {}
