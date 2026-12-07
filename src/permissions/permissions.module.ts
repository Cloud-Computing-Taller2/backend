import { Module } from '@nestjs/common';
import { AuthCoreModule } from '../auth/auth-core.module';
import { PermissionGuard } from './permission.guard';
import { PermissionsService } from './permissions.service';

@Module({
  imports: [AuthCoreModule],
  providers: [PermissionsService, PermissionGuard],
  exports: [AuthCoreModule, PermissionsService, PermissionGuard],
})
export class PermissionsModule {}
