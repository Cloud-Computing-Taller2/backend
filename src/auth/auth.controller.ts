import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { CurrentUserId, RequireAuth } from './auth.decorators';
import {
  AuthService,
  LoginResult,
  PublicUser,
  RegisteredUser,
} from './auth.service';

/**
 * POST /auth/register   { username, email, password }, responde 201
 *                       { id, username, email, createdAt }.
 * POST /auth/login      { username, password } (username acepta el email),
 *                       responde 200 { accessToken, tokenType, expiresIn, user }.
 * GET  /auth/me         con Authorization: Bearer <token>, responde 200
 *                       { id, username, email }; sin token válido, 401.
 */
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('register')
  @HttpCode(201)
  register(@Body() body: unknown): Promise<RegisteredUser> {
    return this.auth.register(body);
  }

  @Post('login')
  @HttpCode(200)
  login(@Body() body: unknown): Promise<LoginResult> {
    return this.auth.login(body);
  }

  @Get('me')
  @RequireAuth()
  me(@CurrentUserId() id: string): Promise<PublicUser> {
    return this.auth.me(id);
  }
}
