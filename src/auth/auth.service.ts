import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { UserEntity } from '../entities/user.entity';
import { AUTH_CONFIG, type AuthConfig } from './auth.config';
import {
  invalidCredentials,
  userConflictFrom,
  validateLogin,
  validateRegister,
} from './auth-policy';
import { unauthenticated } from './jwt-auth.guard';
import { PasswordHasher } from './password-hasher';

export interface RegisteredUser {
  id: string;
  username: string;
  email: string;
  createdAt: string;
}

export interface PublicUser {
  id: string;
  username: string;
  email: string;
}

export interface LoginResult {
  accessToken: string;
  tokenType: 'Bearer';
  /** Vigencia del token en segundos. */
  expiresIn: number;
  user: PublicUser;
}

/** Lo que va dentro del JWT de acceso. */
export interface AccessTokenPayload {
  sub: string;
  username: string;
}

/**
 * Hash bcrypt (costo 10) de un valor aleatorio que nadie conoce. Cuando el
 * usuario no existe se compara contra él para que la respuesta tarde lo mismo
 * que con una contraseña incorrecta.
 */
const DUMMY_PASSWORD_HASH =
  '$2b$10$w3o1KXtpOzmXYm9ZTkzXzeL7LAO2/chUWrDXrcZoLmQOwU1F8yZcK';

@Injectable()
export class AuthService {
  constructor(
    @InjectRepository(UserEntity)
    private readonly users: Repository<UserEntity>,
    private readonly hasher: PasswordHasher,
    private readonly jwt: JwtService,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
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

  /**
   * Valida las credenciales y emite un JWT HS256. No crea sesión ni cookie:
   * el cliente manda el token en la cabecera Authorization.
   */
  async login(body: unknown): Promise<LoginResult> {
    const { identifier, password } = validateLogin(body);
    // Los usernames no admiten "@", así que con "@" solo puede ser un email.
    const user = await this.users.findOneBy(
      identifier.includes('@')
        ? { email: identifier }
        : { username: identifier },
    );

    const matches = await this.hasher.compare(
      password,
      user?.passwordHash ?? DUMMY_PASSWORD_HASH,
    );
    if (!user || !matches) {
      throw invalidCredentials();
    }

    const payload: AccessTokenPayload = {
      sub: user.id,
      username: user.username,
    };
    return {
      accessToken: await this.jwt.signAsync(payload),
      tokenType: 'Bearer',
      expiresIn: this.config.expiresInSeconds,
      user: { id: user.id, username: user.username, email: user.email },
    };
  }

  /**
   * Usuario dueño de un token ya verificado. Si fue borrado después de
   * emitirse el token, responde 401 como si el token no sirviera.
   */
  async me(id: string): Promise<PublicUser> {
    const user = await this.users.findOneBy({ id });
    if (!user) throw unauthenticated();
    return { id: user.id, username: user.username, email: user.email };
  }
}
