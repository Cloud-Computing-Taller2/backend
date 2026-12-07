import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { AuthService, LoginResult, RegisteredUser } from './auth.service';

/**
 * POST /auth/register   { username, email, password }, responde 201
 *                       { id, username, email, createdAt }.
 * POST /auth/login      { username, password } (username acepta el email),
 *                       responde 200 { accessToken, tokenType, expiresIn, user }.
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
}
