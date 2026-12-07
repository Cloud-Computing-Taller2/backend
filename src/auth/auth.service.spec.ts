import { HttpException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import type { UserEntity } from '../entities/user.entity';
import { AuthService } from './auth.service';
import { PasswordHasher } from './password-hasher';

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
