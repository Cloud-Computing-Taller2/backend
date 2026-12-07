import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { UserEntity } from '../entities/user.entity';
import { userConflictFrom, validateRegister } from './auth-policy';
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

  /**
   * Crea el usuario. Los duplicados se detectan por el UNIQUE de la tabla
   * (sin SELECT previo) para que dos registros simultáneos no pasen ambos.
   */
  async register(body: unknown): Promise<RegisteredUser> {
    const input = validateRegister(body);
    const passwordHash = await this.hasher.hash(input.password);

    let user: UserEntity;
    try {
      user = await this.users.save(
        this.users.create({
          username: input.username,
          email: input.email,
          passwordHash,
        }),
      );
    } catch (err) {
      throw userConflictFrom(err) ?? err;
    }

    return {
      id: user.id,
      username: user.username,
      email: user.email,
      createdAt: user.createdAt.toISOString(),
    };
  }
}
