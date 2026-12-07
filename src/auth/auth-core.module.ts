import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import {
  AUTH_CONFIG,
  AuthConfig,
  jwtModuleOptions,
  loadAuthConfig,
} from './auth.config';
import { JwtAuthGuard } from './jwt-auth.guard';

const authConfigProvider = {
  provide: AUTH_CONFIG,
  useFactory: (): AuthConfig => loadAuthConfig(),
};

/**
 * JWT y requireAuth sin base de datos: JwtModule, AUTH_CONFIG y JwtAuthGuard.
 * Basta importarlo para usar @RequireAuth(), @CurrentUser() y @CurrentUserId().
 */
@Module({
  imports: [
    JwtModule.registerAsync({
      extraProviders: [authConfigProvider],
      inject: [AUTH_CONFIG],
      useFactory: (config: AuthConfig) => jwtModuleOptions(config),
    }),
  ],
  providers: [authConfigProvider, JwtAuthGuard],
  exports: [JwtModule, AUTH_CONFIG, JwtAuthGuard],
})
export class AuthCoreModule {}
