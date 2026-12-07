import { Injectable } from '@nestjs/common';

@Injectable()
export class PasswordHasher {
  hash(_password: string): Promise<string> {
    throw new Error('No implementado');
  }

  compare(_password: string, _hash: string): Promise<boolean> {
    throw new Error('No implementado');
  }
}
