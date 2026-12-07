export { PermissionsModule } from './permissions.module';
export { PermissionsService } from './permissions.service';
export { PermissionGuard, type PermissionRequest } from './permission.guard';
export { RequirePermission } from './permission.decorators';
export {
  satisfies,
  type Access,
  type EffectivePermission,
  type GrantedPermission,
  type ResourceType,
} from './permission.types';
