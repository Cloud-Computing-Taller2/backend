/**
 * GET /users?q= sobre HTTP con el Postgres de desarrollo y tokens reales del
 * login. Necesita la base con las migraciones:
 *   docker compose -f dev/docker-compose.dev.yml up -d --wait postgres
 *   AUTH_E2E=1 pnpm test:e2e -- users.e2e
 *
 * Además del seed, crea usuarios c9q-00 … c9q-11, c9q_lit y c9qalit para
 * probar el límite, el orden y que _ y % no funcionen como comodines. Los
 * borra al terminar.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AuthModule } from '../src/auth/auth.module';
import { UserEntity } from '../src/entities/user.entity';
import { UsersModule } from '../src/users/users.module';

const enabled = process.env.AUTH_E2E === '1';
const DEFAULT_URL = 'postgres://drive:drive@localhost:5433/driveclone';
const SECRET = 'secreto-e2e-de-users-search-con-mas-de-32-caracteres';
const PASSWORD = 'Password123!';

// Ids de dev/db/002_seed.sql.
const ALICE = { id: '1', username: 'alice' };
const BOB = { id: '2', username: 'bob' };

const NUMBERED = Array.from(
  { length: 12 },
  (_, i) => `c9q-${String(i).padStart(2, '0')}`,
);
const FIXTURE_USERS = [...NUMBERED, 'c9q_lit', 'c9qalit'];

interface Summary {
  id: string;
  username: string;
}

(enabled ? describe : describe.skip)('/users?q= (e2e)', () => {
  let app: INestApplication<App>;
  let db: DataSource;
  const savedEnv = { ...process.env };
  const tokens: Record<string, string> = {};

  const http = () => request(app.getHttpServer());
  const search = (who: string, q: string) =>
    http()
      .get('/users')
      .query({ q })
      .set('Authorization', `Bearer ${tokens[who]}`);
  const found = async (who: string, q: string): Promise<Summary[]> => {
    const res = await search(who, q).expect(200);
    return res.body as Summary[];
  };
  const removeFixtures = () =>
    db.query('DELETE FROM users WHERE username = ANY($1)', [FIXTURE_USERS]);

  beforeAll(async () => {
    const dotenv = await readFile('.env', 'utf8').catch(() => '');
    const url =
      process.env.DATABASE_URL ?? parseEnv(dotenv).DATABASE_URL ?? DEFAULT_URL;
    process.env.JWT_SECRET = SECRET;
    process.env.JWT_EXPIRES_IN = '15m';

    const moduleRef = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRoot({
          type: 'postgres',
          url,
          entities: [UserEntity],
          synchronize: false,
        }),
        AuthModule,
        UsersModule,
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    db = app.get(DataSource);

    await removeFixtures();
    for (const username of FIXTURE_USERS) {
      await db.query(
        `INSERT INTO users (username, email, password_hash)
         VALUES ($1, $2, 'sin-login')`,
        [username, `${username}@e2e.test`],
      );
    }

    for (const who of ['alice', 'bob']) {
      const res = await http()
        .post('/auth/login')
        .send({ username: who, password: PASSWORD })
        .expect(200);
      tokens[who] = (res.body as { accessToken: string }).accessToken;
    }
  });

  afterAll(async () => {
    if (db?.isInitialized) await removeFixtures();
    await app?.close();
    process.env = savedEnv;
  });

  it('sin token: 401 UNAUTHENTICATED', async () => {
    const res = await http().get('/users').query({ q: 'bo' }).expect(401);
    expect(res.body).toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('token inválido: 401 UNAUTHENTICATED', async () => {
    const res = await http()
      .get('/users')
      .query({ q: 'bo' })
      .set('Authorization', 'Bearer a.b.c')
      .expect(401);
    expect(res.body).toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('alice busca "bo" y recibe [bob]', async () => {
    await expect(found('alice', 'bo')).resolves.toEqual([BOB]);
  });

  it('alice busca "al" y recibe []: se excluye a sí misma', async () => {
    await expect(found('alice', 'al')).resolves.toEqual([]);
  });

  it('bob busca "al" y recibe [alice]', async () => {
    await expect(found('bob', 'al')).resolves.toEqual([ALICE]);
  });

  it('q se normaliza: "  BO  " encuentra a bob', async () => {
    await expect(found('alice', '  BO  ')).resolves.toEqual([BOB]);
  });

  it('la respuesta trae solo id y username, nunca email ni hash', async () => {
    const res = await search('alice', 'c9q').expect(200);
    const list = res.body as Record<string, unknown>[];

    expect(list.length).toBeGreaterThan(0);
    for (const item of list) {
      expect(Object.keys(item).sort()).toEqual(['id', 'username']);
    }
    expect(res.text).not.toMatch(/@|email|password|hash|\$2[aby]\$/);
  });

  it('máximo 10 resultados, ordenados por username', async () => {
    const names = (await found('alice', 'c9q-')).map((u) => u.username);
    expect(names).toEqual(NUMBERED.slice(0, 10));
  });

  it('q="%" no devuelve a todos: 400 INVALID_QUERY', async () => {
    const res = await search('alice', '%').expect(400);
    expect(res.body).toMatchObject({ code: 'INVALID_QUERY' });
  });

  it('q="%%" y q="__" no funcionan como comodines', async () => {
    await expect(found('alice', '%%')).resolves.toEqual([]);
    await expect(found('alice', '__')).resolves.toEqual([]);
  });

  it('"c9q_" busca el _ literal: solo c9q_lit', async () => {
    const names = (await found('alice', 'c9q_')).map((u) => u.username);
    expect(names).toEqual(['c9q_lit']);
  });

  it('"c9q%" busca el % literal: ningún usuario', async () => {
    await expect(found('alice', 'c9q%')).resolves.toEqual([]);
  });

  it('"c9q\\" busca la \\ literal: ningún usuario', async () => {
    await expect(found('alice', 'c9q\\')).resolves.toEqual([]);
  });

  it('q de menos de 2 o más de 30 caracteres: 400 INVALID_QUERY', async () => {
    for (const q of ['', '   ', 'b', 'b'.repeat(31)]) {
      const res = await search('alice', q).expect(400);
      expect(res.body).toMatchObject({ code: 'INVALID_QUERY' });
    }
  });

  it('sin q o con q repetido: 400 INVALID_QUERY', async () => {
    const noQ = await http()
      .get('/users')
      .set('Authorization', `Bearer ${tokens.alice}`)
      .expect(400);
    expect(noQ.body).toMatchObject({ code: 'INVALID_QUERY' });

    const twice = await http()
      .get('/users?q=bo&q=al')
      .set('Authorization', `Bearer ${tokens.alice}`)
      .expect(400);
    expect(twice.body).toMatchObject({ code: 'INVALID_QUERY' });
  });

  it('una sola consulta a la base, parametrizada con q y el id del token', async () => {
    const spy = jest.spyOn(db, 'query');
    try {
      await found('alice', 'Bo');
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][1]).toEqual(['bo', ALICE.id]);
    } finally {
      spy.mockRestore();
    }
  });
});
