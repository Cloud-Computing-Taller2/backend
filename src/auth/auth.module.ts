import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UserEntity } from '../entities/user.entity';
import {
  AUTH_CONFIG,
  AuthConfig,
  jwtModuleOptions,
  loadAuthConfig,
} from './auth.config';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { PasswordHasher } from './password-hasher';

const authConfigProvider = {
  provide: AUTH_CONFIG,
  useFactory: (): AuthConfig => loadAuthConfig(),
};

@Module({
  imports: [
    TypeOrmModule.forFeature([UserEntity]),
    JwtModule.registerAsync({
      extraProviders: [authConfigProvider],
      inject: [AUTH_CONFIG],
      useFactory: (config: AuthConfig) => jwtModuleOptions(config),
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, PasswordHasher, authConfigProvider],
  exports: [PasswordHasher, JwtModule, AUTH_CONFIG],
})
export class AuthModule {}
