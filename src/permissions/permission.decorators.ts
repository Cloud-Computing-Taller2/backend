import { applyDecorators } from '@nestjs/common';
import type { Access, ResourceType } from './permission.types';

export const RequirePermission = (
  _type: ResourceType,
  _access: Access,
  _param = 'id',
) => applyDecorators();
