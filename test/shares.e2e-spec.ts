/**
 * POST, GET y DELETE /shares sobre HTTP con el Postgres de desarrollo y
 * tokens reales del login. Necesita la base con las migraciones:
 *   docker compose -f dev/docker-compose.dev.yml up -d --wait postgres
 *   AUTH_E2E=1 pnpm test:e2e -- shares.e2e
 *
 * Las pruebas van en orden y comparten el share alice→bob sobre playa.jpg.
 * Antes y después se borra cualquier share de bob sobre playa.jpg para que
 * la base quede como la dejó el seed.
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
import { FileEntity } from '../src/entities/file.entity';
import { ShareEntity } from '../src/entities/share.entity';
import { UserEntity } from '../src/entities/user.entity';
import { PermissionsService } from '../src/permissions/permissions.service';
import { SharesModule } from '../src/shares/shares.module';

const enabled = process.env.AUTH_E2E === '1';
const DEFAULT_URL = 'postgres://drive:drive@localhost:5433/driveclone';
const SECRET = 'secreto-e2e-de-shares-con-mas-de-32-caracteres';
const PASSWORD = 'Password123!';

// Ids de dev/db/002_seed.sql.
const SEED = {
  bob: '2',
  carol: '3',
  playa: '2', // playa.jpg, de alice
  contrato: '1', // contrato-2026.pdf, de alice; bob tiene read
};

(enabled ? describe : describe.skip)('/shares (e2e)', () => {
  let app: INestApplication<App>;
  let db: DataSource;
  let permissions: PermissionsService;
  const savedEnv = { ...process.env };
  const tokens: Record<string, string> = {};
  let shareId: string;

  const http = () => request(app.getHttpServer());
  const auth = (who: string) => `Bearer ${tokens[who]}`;

  const removeBobOnPlaya = () =>
    db.query('DELETE FROM shares WHERE grantee_id = $1 AND file_id = $2', [
      SEED.bob,
      SEED.playa,
    ]);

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
          entities: [FileEntity, UserEntity, ShareEntity],
          synchronize: false,
        }),
        AuthModule,
        SharesModule,
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    db = app.get(DataSource);
    permissions = app.get(PermissionsService, { strict: false });
    await removeBobOnPlaya();

    for (const who of ['alice', 'bob', 'carol']) {
      const res = await http()
        .post('/auth/login')
        .send({ username: who, password: PASSWORD })
        .expect(200);
      tokens[who] = (res.body as { accessToken: string }).accessToken;
    }
  });

  afterAll(async () => {
    if (db?.isInitialized) await removeBobOnPlaya();
    await app?.close();
    process.env = savedEnv;
  });

  it('sin token: 401 UNAUTHENTICATED', async () => {
    const res = await http()
      .post('/shares')
      .send({
        resourceType: 'file',
        resourceId: SEED.playa,
        username: 'bob',
        permission: 'read',
      })
      .expect(401);
    expect(res.body).toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('«Mi unidad» no se comparte: 403 ROOT_FOLDER_LOCKED', async () => {
    const [root]: { id: string }[] = await db.query(
      'SELECT id FROM folders WHERE owner_id = 1 AND is_root',
    );
    const res = await http()
      .post('/shares')
      .set('Authorization', auth('alice'))
      .send({
        resourceType: 'folder',
        resourceId: root.id,
        username: 'bob',
        permission: 'read',
      })
      .expect(403);
    expect(res.body).toMatchObject({ code: 'ROOT_FOLDER_LOCKED' });
    const left: unknown[] = await db.query(
      'SELECT 1 FROM shares WHERE folder_id = $1',
      [root.id],
    );
    expect(left).toEqual([]);
  });

  it('alice comparte playa.jpg con bob en read: 201', async () => {
    await expect(
      permissions.getEffectivePermission(SEED.bob, 'file', SEED.playa),
    ).resolves.toBeNull();

    const res = await http()
      .post('/shares')
      .set('Authorization', auth('alice'))
      .send({
        resourceType: 'file',
        resourceId: SEED.playa,
        username: 'Bob',
        permission: 'read',
      })
      .expect(201);

    expect(res.body).toEqual({
      id: expect.stringMatching(/^[1-9]\d*$/) as string,
      resourceType: 'file',
      resourceId: SEED.playa,
      permission: 'read',
      grantee: { id: SEED.bob, username: 'bob' },
      createdAt: expect.any(String) as string,
    });
    const body = res.body as { id: string; createdAt: string };
    expect(new Date(body.createdAt).toISOString()).toBe(body.createdAt);
    shareId = body.id;

    await expect(
      permissions.getEffectivePermission(SEED.bob, 'file', SEED.playa),
    ).resolves.toBe('read');
  });

  it('alice lo repite con edit: 200 y queda en edit', async () => {
    const res = await http()
      .post('/shares')
      .set('Authorization', auth('alice'))
      .send({
        resourceType: 'file',
        resourceId: SEED.playa,
        username: 'bob',
        permission: 'edit',
      })
      .expect(200);
    expect(res.body).toMatchObject({
      id: shareId,
      permission: 'edit',
      grantee: { id: SEED.bob, username: 'bob' },
    });

    const rows: { n: number; permission: string }[] = await db.query(
      `SELECT count(*)::int AS n, max(permission) AS permission
         FROM shares WHERE grantee_id = $1 AND file_id = $2`,
      [SEED.bob, SEED.playa],
    );
    expect(rows[0]).toEqual({ n: 1, permission: 'edit' });
    await expect(
      permissions.getEffectivePermission(SEED.bob, 'file', SEED.playa),
    ).resolves.toBe('edit');
  });

  it('GET /shares: alice ve a bob con edit en playa.jpg', async () => {
    const res = await http()
      .get('/shares')
      .query({ resourceType: 'file', resourceId: SEED.playa })
      .set('Authorization', auth('alice'))
      .expect(200);
    expect(res.body).toEqual([
      expect.objectContaining({
        id: shareId,
        permission: 'edit',
        grantee: { id: SEED.bob, username: 'bob' },
      }),
    ]);
  });

  it('GET /shares: bob, con edit pero sin ser dueño, recibe 403', async () => {
    const res = await http()
      .get('/shares')
      .query({ resourceType: 'file', resourceId: SEED.playa })
      .set('Authorization', auth('bob'))
      .expect(403);
    expect(res.body).toMatchObject({ code: 'FORBIDDEN' });
  });

  it('bob intenta compartir un archivo de alice: 403', async () => {
    const res = await http()
      .post('/shares')
      .set('Authorization', auth('bob'))
      .send({
        resourceType: 'file',
        resourceId: SEED.contrato,
        username: 'carol',
        permission: 'read',
      })
      .expect(403);
    expect(res.body).toEqual({
      code: 'FORBIDDEN',
      message: expect.any(String) as string,
    });
    await expect(
      permissions.getEffectivePermission(SEED.carol, 'file', SEED.contrato),
    ).resolves.toBeNull();
  });

  it('carol intenta borrar el share alice→bob: 404', async () => {
    const res = await http()
      .delete(`/shares/${shareId}`)
      .set('Authorization', auth('carol'))
      .expect(404);
    expect(res.body).toMatchObject({ code: 'SHARE_NOT_FOUND' });
    await expect(
      permissions.getEffectivePermission(SEED.bob, 'file', SEED.playa),
    ).resolves.toBe('edit');
  });

  it('alice lo revoca: 204 y bob vuelve a null sobre playa.jpg', async () => {
    const res = await http()
      .delete(`/shares/${shareId}`)
      .set('Authorization', auth('alice'))
      .expect(204);
    expect(res.text).toBe('');
    await expect(
      permissions.getEffectivePermission(SEED.bob, 'file', SEED.playa),
    ).resolves.toBeNull();
  });
});
