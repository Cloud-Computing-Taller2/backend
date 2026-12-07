import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import { App } from 'supertest/types';
import { UserEntity } from '../entities/user.entity';
import { AuthModule } from './auth.module';
import { JwtAuthGuard } from './jwt-auth.guard';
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

async function carol(): Promise<UserEntity> {
  return {
    id: '3',
    username: 'carol',
    email: 'carol@example.com',
    passwordHash: await new PasswordHasher().hash(PASSWORD),
    createdAt: new Date('2026-01-02T03:04:05.000Z'),
  };
}

/** AuthModule completo con el repositorio de usuarios en memoria. */
async function createApp(users: FakeUsers): Promise<INestApplication<App>> {
  const moduleRef = await Test.createTestingModule({ imports: [AuthModule] })
    .overrideProvider(getRepositoryToken(UserEntity))
    .useValue(users)
    .compile();
  const app = moduleRef.createNestApplication<INestApplication<App>>();
  await app.init();
  return app;
}

describe('POST /auth/login (HTTP)', () => {
  let app: INestApplication<App>;
  const savedEnv = { ...process.env };

  beforeAll(async () => {
    process.env.JWT_SECRET = SECRET;
    process.env.JWT_EXPIRES_IN = '15m';
    app = await createApp(new FakeUsers([await carol()]));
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

describe('GET /auth/me (HTTP)', () => {
  let app: INestApplication<App>;
  const savedEnv = { ...process.env };

  beforeAll(async () => {
    process.env.JWT_SECRET = SECRET;
    process.env.JWT_EXPIRES_IN = '15m';
    app = await createApp(new FakeUsers([await carol()]));
  });

  afterAll(async () => {
    await app?.close();
    process.env = savedEnv;
  });

  async function loginToken(): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ username: 'carol', password: PASSWORD })
      .expect(200);
    return (res.body as { accessToken: string }).accessToken;
  }

  it('con el token del login: 200 con el usuario actual, sin el hash', async () => {
    const token = await loginToken();
    const res = await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(res.body).toEqual({
      id: '3',
      username: 'carol',
      email: 'carol@example.com',
    });
  });

  it('sin token: 401 UNAUTHENTICATED', async () => {
    const res = await request(app.getHttpServer()).get('/auth/me').expect(401);
    expect(res.body).toEqual({
      code: 'UNAUTHENTICATED',
      message: expect.any(String) as string,
    });
  });

  it('token firmado con otro secreto: 401 UNAUTHENTICATED', async () => {
    const token = await new JwtService({
      secret: 'otro-secreto-que-tambien-tiene-mas-de-32-chars',
    }).signAsync({ sub: '3', username: 'carol' }, { algorithm: 'HS256' });
    const res = await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .expect(401);
    expect(res.body).toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('token válido de un usuario que ya no existe: 401 UNAUTHENTICATED', async () => {
    const token = await new JwtService({ secret: SECRET }).signAsync(
      { sub: '999', username: 'fantasma' },
      { algorithm: 'HS256' },
    );
    const res = await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .expect(401);
    expect(res.body).toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('AuthModule reexporta AuthCoreModule (JwtAuthGuard disponible)', () => {
    expect(app.get(JwtAuthGuard)).toBeInstanceOf(JwtAuthGuard);
  });
});
