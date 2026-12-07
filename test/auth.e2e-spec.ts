/**
 * requireAuth sobre HTTP sin base de datos: solo AuthCoreModule y un
 * controlador de prueba. Se corre con: pnpm test:e2e -- auth
 */
import { Controller, Get, INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import {
  AuthCoreModule,
  type AuthUser,
  CurrentUser,
  CurrentUserId,
  RequireAuth,
} from '../src/auth';

const SECRET = 'secreto-e2e-de-require-auth-con-mas-de-32-chars';

@Controller('privado')
@RequireAuth()
class PrivateController {
  @Get('yo')
  me(@CurrentUser() user: AuthUser): AuthUser {
    return user;
  }

  @Get('id')
  id(@CurrentUserId() id: string): { id: string; type: string } {
    return { id, type: typeof id };
  }
}

@Controller('mixto')
class MixedController {
  @Get('publico')
  open(): { ok: true } {
    return { ok: true };
  }

  @Get('privado')
  @RequireAuth()
  closed(@CurrentUserId() id: string): { id: string } {
    return { id };
  }
}

describe('@RequireAuth() sobre HTTP (sin BD)', () => {
  let app: INestApplication<App>;
  const savedEnv = { ...process.env };
  const signer = new JwtService({
    secret: SECRET,
    signOptions: { algorithm: 'HS256', expiresIn: 600 },
  });

  beforeAll(async () => {
    process.env.JWT_SECRET = SECRET;
    delete process.env.JWT_EXPIRES_IN;
    const moduleRef = await Test.createTestingModule({
      imports: [AuthCoreModule],
      controllers: [PrivateController, MixedController],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    process.env = savedEnv;
  });

  it('sin token: 401 UNAUTHENTICATED', async () => {
    const res = await request(app.getHttpServer())
      .get('/privado/yo')
      .expect(401);
    expect(res.body).toEqual({
      code: 'UNAUTHENTICATED',
      message: expect.any(String) as string,
    });
  });

  it('con token inválido: 401 UNAUTHENTICATED', async () => {
    const res = await request(app.getHttpServer())
      .get('/privado/yo')
      .set('Authorization', 'Bearer no-es-un-jwt')
      .expect(401);
    expect(res.body).toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('con token expirado: 401 UNAUTHENTICATED', async () => {
    const past = Math.floor(Date.now() / 1000) - 60;
    const token = await new JwtService({ secret: SECRET }).signAsync(
      { sub: '7', username: 'dave', iat: past - 600, exp: past },
      { algorithm: 'HS256' },
    );
    const res = await request(app.getHttpServer())
      .get('/privado/yo')
      .set('Authorization', `Bearer ${token}`)
      .expect(401);
    expect(res.body).toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('con token válido: 200 y @CurrentUser() devuelve { id, username }', async () => {
    const token = await signer.signAsync({ sub: '7', username: 'dave' });
    const res = await request(app.getHttpServer())
      .get('/privado/yo')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(res.body).toEqual({ id: '7', username: 'dave' });
  });

  it('@CurrentUserId() devuelve el id como string', async () => {
    const token = await signer.signAsync({ sub: '42', username: 'frank' });
    const res = await request(app.getHttpServer())
      .get('/privado/id')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(res.body).toEqual({ id: '42', type: 'string' });
  });

  it('@RequireAuth() en un método solo protege ese método', async () => {
    await request(app.getHttpServer()).get('/mixto/publico').expect(200);
    await request(app.getHttpServer()).get('/mixto/privado').expect(401);

    const token = await signer.signAsync({ sub: '9', username: 'gina' });
    const res = await request(app.getHttpServer())
      .get('/mixto/privado')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(res.body).toEqual({ id: '9' });
  });
});
