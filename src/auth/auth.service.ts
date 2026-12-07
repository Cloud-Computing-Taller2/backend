import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { UserEntity } from '../entities/user.entity';
import { PasswordHasher } from './password-hasher';

export interface RegisteredUser {
  id: string;
  username: string;
  email: string;
  createdAt: string;
}

@Injectable()
export class AuthService {
  constructor(
    @InjectRepository(UserEntity)
    private readonly users: Repository<UserEntity>,
    private readonly hasher: PasswordHasher,
  ) {}

  register(_body: unknown): Promise<RegisteredUser> {
    throw new Error('No implementado');
  }
}
