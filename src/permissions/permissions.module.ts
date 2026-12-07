import { Module } from '@nestjs/common';
import { AuthCoreModule } from '../auth/auth-core.module';
import { PermissionGuard } from './permission.guard';
import { PermissionsService } from './permissions.service';

/**
 * Permisos sobre archivos y carpetas. Importarlo basta para usar
 * @RequirePermission(): reexporta AuthCoreModule por JwtAuthGuard.
 */
@Module({
  imports: [AuthCoreModule],
  providers: [PermissionsService, PermissionGuard],
  exports: [AuthCoreModule, PermissionsService, PermissionGuard],
})
export class PermissionsModule {}
