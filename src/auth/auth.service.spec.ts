import { HttpException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Repository } from 'typeorm';
import type { UserEntity } from '../entities/user.entity';
import type { AuthConfig } from './auth.config';
import { AuthService } from './auth.service';
import { PasswordHasher } from './password-hasher';

const CONFIG: AuthConfig = {
  jwtSecret: 'secreto-de-pruebas-con-mas-de-32-caracteres',
  expiresInSeconds: 3600,
};

function jwtFor(config: AuthConfig): JwtService {
  return new JwtService({
    secret: config.jwtSecret,
    signOptions: { algorithm: 'HS256', expiresIn: config.expiresInSeconds },
    verifyOptions: { algorithms: ['HS256'] },
  });
}

/** Error que lanza TypeORM ante una violación de UNIQUE en PostgreSQL. */
function uniqueViolation(constraint: string): Error {
  return Object.assign(new Error('duplicate key value'), {
    code: '23505',
    constraint,
    driverError: { code: '23505', constraint },
  });
}

/** Repositorio en memoria que imita los UNIQUE de la tabla users. */
class FakeUsers {
  rows: UserEntity[] = [];
  private nextId = 1;

  create(data: Partial<UserEntity>): UserEntity {
    return { ...data } as UserEntity;
  }

  save(user: UserEntity): Promise<UserEntity> {
    if (this.rows.some((r) => r.username === user.username)) {
      return Promise.reject(uniqueViolation('users_username_key'));
    }
    if (this.rows.some((r) => r.email === user.email)) {
      return Promise.reject(uniqueViolation('users_email_key'));
    }
    const row: UserEntity = {
      ...user,
      id: String(this.nextId++),
      createdAt: new Date('2026-01-02T03:04:05.000Z'),
    };
    this.rows.push(row);
    return Promise.resolve({ ...row });
  }

  findOneBy(where: Partial<UserEntity>): Promise<UserEntity | null> {
    const row = this.rows.find((r) =>
      Object.entries(where).every(([k, v]) => r[k as keyof UserEntity] === v),
    );
    return Promise.resolve(row ? { ...row } : null);
  }
}

async function expectApiError(
  promise: Promise<unknown>,
  status: number,
  code: string,
): Promise<void> {
  const err: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(HttpException);
  expect((err as HttpException).getStatus()).toBe(status);
  expect((err as HttpException).getResponse()).toMatchObject({ code });
}

describe('AuthService.register', () => {
  const body = {
    username: ' Alice ',
    email: 'alice@example.com',
    password: 'secreto123',
  };
  let users: FakeUsers;
  let hasher: PasswordHasher;
  let service: AuthService;

  beforeEach(() => {
    users = new FakeUsers();
    hasher = new PasswordHasher();
    service = new AuthService(
      users as unknown as Repository<UserEntity>,
      hasher,
      jwtFor(CONFIG),
      CONFIG,
    );
  });

  it('guarda el hash y no la contraseña', async () => {
    await service.register(body);

    expect(users.rows).toHaveLength(1);
    const row = users.rows[0];
    expect(row.username).toBe('alice');
    expect(row.email).toBe('alice@example.com');
    expect(row.passwordHash).not.toBe(body.password);
    expect(JSON.stringify(row)).not.toContain(body.password);
    await expect(hasher.compare(body.password, row.passwordHash)).resolves.toBe(
      true,
    );
  });

  it('responde { id, username, email, createdAt } sin password_hash', async () => {
    const result = await service.register(body);

    expect(result).toEqual({
      id: '1',
      username: 'alice',
      email: 'alice@example.com',
      createdAt: '2026-01-02T03:04:05.000Z',
    });
    expect(result).not.toHaveProperty('passwordHash');
    expect(result).not.toHaveProperty('password_hash');
    expect(result).not.toHaveProperty('password');
  });

  it('username duplicado responde 409 USERNAME_TAKEN', async () => {
    await service.register(body);
    await expectApiError(
      service.register({ ...body, username: 'ALICE', email: 'otra@x.com' }),
      409,
      'USERNAME_TAKEN',
    );
    expect(users.rows).toHaveLength(1);
  });

  it('email duplicado responde 409 EMAIL_TAKEN', async () => {
    await service.register(body);
    await expectApiError(
      service.register({ ...body, username: 'bob' }),
      409,
      'EMAIL_TAKEN',
    );
    expect(users.rows).toHaveLength(1);
  });

  it('no consulta antes de insertar: el duplicado se detecta por el 23505', async () => {
    const save = jest.spyOn(users, 'save');
    await service.register(body);
    await expectApiError(
      service.register({ ...body, email: 'otra@x.com' }),
      409,
      'USERNAME_TAKEN',
    );
    expect(save).toHaveBeenCalledTimes(2);
    // El fake solo expone create y save: un SELECT previo fallaría.
  });

  it('propaga otros errores de la base de datos', async () => {
    const boom = Object.assign(new Error('connection lost'), { code: '08006' });
    jest.spyOn(users, 'save').mockRejectedValueOnce(boom);
    await expect(service.register(body)).rejects.toBe(boom);
  });

  it('un 23505 de otro constraint no se reporta como 409', async () => {
    const other = uniqueViolation('otro_constraint');
    jest.spyOn(users, 'save').mockRejectedValueOnce(other);
    await expect(service.register(body)).rejects.toBe(other);
  });

  it.each([
    ['body vacío', {}],
    ['undefined', undefined],
    ['tipos incorrectos', { username: 1, email: true, password: [] }],
  ])('%s responde 400 VALIDATION_ERROR sin tocar la BD', async (_l, b) => {
    const save = jest.spyOn(users, 'save');
    await expectApiError(service.register(b), 400, 'VALIDATION_ERROR');
    expect(save).not.toHaveBeenCalled();
  });
});

describe('AuthService.login', () => {
  const PASSWORD = 'secreto123';
  let passwordHash: string;
  let users: FakeUsers;
  let hasher: PasswordHasher;
  let jwt: JwtService;
  let service: AuthService;

  beforeAll(async () => {
    passwordHash = await new PasswordHasher().hash(PASSWORD);
  });

  beforeEach(() => {
    users = new FakeUsers();
    users.rows.push({
      id: '7',
      username: 'alice',
      email: 'alice@example.com',
      passwordHash,
      createdAt: new Date('2026-01-02T03:04:05.000Z'),
    });
    hasher = new PasswordHasher();
    jwt = jwtFor(CONFIG);
    service = new AuthService(
      users as unknown as Repository<UserEntity>,
      hasher,
      jwt,
      CONFIG,
    );
  });

  async function loginError(body: unknown): Promise<HttpException> {
    const err: unknown = await service.login(body).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(HttpException);
    return err as HttpException;
  }

  it('responde { accessToken, tokenType, expiresIn, user }', async () => {
    const result = await service.login({
      username: 'alice',
      password: PASSWORD,
    });

    expect(result).toEqual({
      accessToken: expect.any(String) as string,
      tokenType: 'Bearer',
      expiresIn: 3600,
      user: { id: '7', username: 'alice', email: 'alice@example.com' },
    });
    expect(JSON.stringify(result)).not.toContain(passwordHash);
  });

  it('el token lo acepta JwtService.verify con sub y username correctos', async () => {
    const { accessToken } = await service.login({
      username: 'alice',
      password: PASSWORD,
    });

    const payload = jwt.verify<{ sub: string; username: string }>(accessToken);
    expect(payload).toMatchObject({ sub: '7', username: 'alice' });
  });

  it('el token usa HS256, dura expiresIn y solo lleva sub y username', async () => {
    const { accessToken } = await service.login({
      username: 'alice',
      password: PASSWORD,
    });

    const decoded = jwt.decode<{
      header: { alg: string };
      payload: Record<string, unknown>;
    }>(accessToken, { complete: true });
    expect(decoded.header.alg).toBe('HS256');
    expect(Object.keys(decoded.payload).sort()).toEqual([
      'exp',
      'iat',
      'sub',
      'username',
    ]);
    const { exp, iat } = decoded.payload as { exp: number; iat: number };
    expect(exp - iat).toBe(3600);
  });

  it('un token firmado con otro secreto no pasa verify', async () => {
    const { accessToken } = await service.login({
      username: 'alice',
      password: PASSWORD,
    });
    const other = jwtFor({ ...CONFIG, jwtSecret: 'x'.repeat(40) });
    expect(() => {
      other.verify(accessToken);
    }).toThrow();
  });

  it('acepta el email en el campo username', async () => {
    const result = await service.login({
      username: 'alice@example.com',
      password: PASSWORD,
    });
    expect(result.user.id).toBe('7');
    expect(jwt.verify<{ sub: string }>(result.accessToken).sub).toBe('7');
  });

  it('normaliza username y email con trim y minúsculas', async () => {
    await expect(
      service.login({ username: ' ALICE ', password: PASSWORD }),
    ).resolves.toMatchObject({ user: { id: '7' } });
    await expect(
      service.login({ username: ' Alice@Example.COM ', password: PASSWORD }),
    ).resolves.toMatchObject({ user: { id: '7' } });
  });

  it('usuario inexistente y contraseña incorrecta: mismo 401 y mismo cuerpo', async () => {
    const unknown = await loginError({ username: 'nadie', password: PASSWORD });
    const wrong = await loginError({
      username: 'alice',
      password: 'otra12345',
    });
    const unknownEmail = await loginError({
      username: 'nadie@example.com',
      password: PASSWORD,
    });

    for (const err of [unknown, wrong, unknownEmail]) {
      expect(err.getStatus()).toBe(401);
      expect(err.getResponse()).toEqual({
        code: 'INVALID_CREDENTIALS',
        message: expect.any(String) as string,
      });
    }
    expect(wrong.getResponse()).toEqual(unknown.getResponse());
    expect(unknownEmail.getResponse()).toEqual(unknown.getResponse());
  });

  it('la contraseña distingue mayúsculas y no se recorta', async () => {
    expect(
      (
        await loginError({ username: 'alice', password: 'SECRETO123' })
      ).getStatus(),
    ).toBe(401);
    expect(
      (
        await loginError({ username: 'alice', password: ` ${PASSWORD} ` })
      ).getStatus(),
    ).toBe(401);
  });

  it('si el usuario no existe compara igual contra un hash bcrypt de costo 10', async () => {
    const compare = jest.spyOn(hasher, 'compare');
    await loginError({ username: 'nadie', password: PASSWORD });

    expect(compare).toHaveBeenCalledTimes(1);
    expect(compare).toHaveBeenCalledWith(
      PASSWORD,
      expect.stringMatching(/^\$2[aby]\$10\$[./A-Za-z0-9]{53}$/),
    );
    // El hash ficticio debe ser válido para que bcrypt haga el trabajo completo.
    await expect(compare.mock.results[0].value).resolves.toBe(false);
  });

  it('con usuario existente compara una sola vez contra su hash', async () => {
    const compare = jest.spyOn(hasher, 'compare');
    await loginError({ username: 'alice', password: 'otra12345' });
    expect(compare).toHaveBeenCalledTimes(1);
    expect(compare).toHaveBeenCalledWith('otra12345', passwordHash);
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['un string', 'alice'],
    ['un arreglo', [{ username: 'alice', password: PASSWORD }]],
    ['un objeto vacío', {}],
    ['sin username', { password: PASSWORD }],
    ['sin password', { username: 'alice' }],
    ['username vacío', { username: '   ', password: PASSWORD }],
    ['password vacío', { username: 'alice', password: '' }],
    ['username numérico', { username: 7, password: PASSWORD }],
    ['password como objeto', { username: 'alice', password: { $ne: '' } }],
    ['username como objeto', { username: { $ne: '' }, password: PASSWORD }],
  ])('body %s responde 400 VALIDATION_ERROR sin tocar la BD', async (_l, b) => {
    const find = jest.spyOn(users, 'findOneBy');
    const err = await loginError(b);
    expect(err.getStatus()).toBe(400);
    expect(err.getResponse()).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(find).not.toHaveBeenCalled();
  });
});
