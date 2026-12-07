import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';

/** Usuario autenticado que el guard deja en req.user. */
export interface AuthUser {
  id: string;
  username: string;
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly jwt: JwtService) {}

  canActivate(_ctx: ExecutionContext): Promise<boolean> {
    return Promise.reject(new Error('Sin implementar'));
  }
}
