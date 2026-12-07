import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { AuthService, RegisteredUser } from './auth.service';

/**
 * POST /auth/register   { username, email, password }, responde 201
 *                       { id, username, email, createdAt }.
 */
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('register')
  @HttpCode(201)
  register(@Body() body: unknown): Promise<RegisteredUser> {
    return this.auth.register(body);
  }
}
