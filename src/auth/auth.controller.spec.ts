import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import { App } from 'supertest/types';
import { UserEntity } from '../entities/user.entity';
import { AuthModule } from './auth.module';
import { PasswordHasher } from './password-hasher';

const SECRET = 'secreto-http-de-pruebas-con-mas-de-32-caracteres';
const PASSWORD = 'secreto123';

/** Repositorio mínimo: solo lo que usa el login. */
class FakeUsers {
  constructor(private readonly rows: UserEntity[]) {}

  findOneBy(where: Partial<UserEntity>): Promise<UserEntity | null> {
    const row = this.rows.find((r) =>
      Object.entries(where).every(([k, v]) => r[k as keyof UserEntity] === v),
    );
    return Promise.resolve(row ? { ...row } : null);
  }
}

describe('POST /auth/login (HTTP)', () => {
  let app: INestApplication<App>;
  const savedEnv = { ...process.env };

  beforeAll(async () => {
    process.env.JWT_SECRET = SECRET;
    process.env.JWT_EXPIRES_IN = '15m';
    const users = new FakeUsers([
      {
        id: '3',
        username: 'carol',
        email: 'carol@example.com',
        passwordHash: await new PasswordHasher().hash(PASSWORD),
        createdAt: new Date('2026-01-02T03:04:05.000Z'),
      },
    ]);

    const moduleRef = await Test.createTestingModule({ imports: [AuthModule] })
      .overrideProvider(getRepositoryToken(UserEntity))
      .useValue(users)
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    process.env = savedEnv;
  });

  it('credenciales correctas: 200 con un token HS256 firmado con JWT_SECRET', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ username: 'carol', password: PASSWORD })
      .expect(200);

    expect(res.body).toEqual({
      accessToken: expect.any(String) as string,
      tokenType: 'Bearer',
      expiresIn: 900,
      user: { id: '3', username: 'carol', email: 'carol@example.com' },
    });

    const { accessToken } = res.body as { accessToken: string };
    const verifier = new JwtService({
      secret: SECRET,
      verifyOptions: { algorithms: ['HS256'] },
    });
    expect(verifier.verify(accessToken)).toMatchObject({
      sub: '3',
      username: 'carol',
    });
    expect(app.get(JwtService).verify(accessToken)).toMatchObject({
      sub: '3',
    });
  });

  it('login por email también responde 200', async () => {
    await request(app.getHttpServer())
      .post('/auth/login')
      .send({ username: 'carol@example.com', password: PASSWORD })
      .expect(200);
  });

  it('es stateless: no envía cookies', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ username: 'carol', password: PASSWORD })
      .expect(200);
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('usuario inexistente y contraseña incorrecta: mismo 401 y mismo cuerpo', async () => {
    const unknown = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ username: 'nadie', password: PASSWORD })
      .expect(401);
    const wrong = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ username: 'carol', password: 'otra12345' })
      .expect(401);

    expect(unknown.body).toEqual({
      code: 'INVALID_CREDENTIALS',
      message: expect.any(String) as string,
    });
    expect(wrong.body).toEqual(unknown.body);
    expect(unknown.headers['set-cookie']).toBeUndefined();
  });

  it.each([
    ['body vacío', {}],
    ['sin password', { username: 'carol' }],
    ['password como objeto', { username: 'carol', password: { $ne: '' } }],
  ])('%s responde 400 VALIDATION_ERROR', async (_l, body) => {
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send(body)
      .expect(400);
    expect(res.body).toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});
