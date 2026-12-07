import { applyDecorators, createParamDecorator } from '@nestjs/common';
import type { AuthUser } from './jwt-auth.guard';

export const RequireAuth = () => applyDecorators();

export const CurrentUser = createParamDecorator((): AuthUser => ({
  id: '',
  username: '',
}));

export const CurrentUserId = createParamDecorator((): string => '');
