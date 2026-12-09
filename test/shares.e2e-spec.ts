/**
 * POST, GET y DELETE /shares sobre HTTP con el Postgres de desarrollo y
 * tokens reales del login. Necesita la base con las migraciones:
 *   docker compose -f dev/docker-compose.dev.yml up -d --wait postgres
 *   AUTH_E2E=1 pnpm test:e2e -- shares.e2e
 *
 * Las pruebas van en orden y comparten el share alice→bob sobre playa.jpg.
 * Antes y después se borra cualquier share de bob sobre playa.jpg para que
 * la base quede como la dejó el seed.
 *
 * El segundo bloque revoca un share que quedó a nombre de otro dueño: un
 * archivo de carol en Fotos de alice, insertado como una fila de antes de
 * dev/db/005_files_uploaded_by.sql (hoy lo subido es del dueño de la carpeta),
 * y alice, dueña por la carpeta, lo comparte.
 * Borra al final el archivo (y en cascada sus shares) y al usuario dave.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { AuthModule } from '../src/auth/auth.module';
import { FileEntity } from '../src/entities/file.entity';
import { ShareEntity } from '../src/entities/share.entity';
import { UserEntity } from '../src/entities/user.entity';
import { PermissionsService } from '../src/permissions/permissions.service';
import { SharesModule } from '../src/shares/shares.module';
import { UploadQueue } from '../src/uploads/upload-queue';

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

(enabled ? describe : describe.skip)(
  'DELETE /shares/:id con dueño por carpeta superior (e2e)',
  () => {
    let app: INestApplication<App>;
    let db: DataSource;
    let tmpDir: string;
    const savedEnv = { ...process.env };
    const tokens: Record<string, string> = {};
    const dave = `e2e-dave-${randomUUID().slice(0, 8)}`;
    const FOTOS = '2'; // carpeta de alice; carol tiene edit (003_shares_grantee.sql)
    let fileId: string | undefined;

    const http = () => request(app.getHttpServer());
    const auth = (who: string) => `Bearer ${tokens[who]}`;

    const login = async (username: string) => {
      const res = await http()
        .post('/auth/login')
        .send({ username, password: PASSWORD })
        .expect(200);
      return (res.body as { accessToken: string }).accessToken;
    };

    /**
     * alice comparte el archivo de carol con bob y devuelve el id del share.
     * 201 si es nuevo, 200 si seguía ahí porque una prueba anterior falló.
     */
    const aliceSharesWithBob = async () => {
      const res = await http()
        .post('/shares')
        .set('Authorization', auth('alice'))
        .send({
          resourceType: 'file',
          resourceId: fileId,
          username: 'bob',
          permission: 'read',
        });
      expect([200, 201]).toContain(res.status);
      return (res.body as { id: string }).id;
    };

    const shareExists = async (id: string) => {
      const rows: unknown[] = await db.query(
        'SELECT 1 FROM shares WHERE id = $1',
        [id],
      );
      return rows.length > 0;
    };

    beforeAll(async () => {
      const dotenv = parseEnv(await readFile('.env', 'utf8').catch(() => ''));
      for (const [k, v] of Object.entries(dotenv)) process.env[k] ??= v;
      tmpDir = await mkdtemp(join(tmpdir(), 'drive-shares-e2e-'));
      process.env.UPLOAD_TMP_DIR = tmpDir;
      process.env.DATABASE_URL ??= DEFAULT_URL;
      process.env.S3_BUCKET_NAME ??= 'bucket-sin-uso';
      process.env.SQS_QUEUE_URL ??= 'http://localhost/cola-sin-uso';
      process.env.JWT_SECRET = SECRET;

      const moduleRef = await Test.createTestingModule({
        imports: [AppModule],
      })
        .overrideProvider(UploadQueue)
        .useValue({ publish: () => Promise.resolve() })
        .compile();
      app = moduleRef.createNestApplication({ logger: ['error'] });
      await app.init();
      db = app.get(DataSource);

      await http()
        .post('/auth/register')
        .send({
          username: dave,
          email: `${dave}@example.com`,
          password: PASSWORD,
        })
        .expect(201);
      for (const who of ['alice', 'bob', 'carol'])
        tokens[who] = await login(who);
      tokens.dave = await login(dave);
    });

    afterAll(async () => {
      if (db?.isInitialized) {
        if (fileId) {
          await db.query('DELETE FROM files WHERE id = $1', [fileId]);
        }
        await db.query('DELETE FROM users WHERE username = $1', [dave]);
      }
      await app?.close();
      if (tmpDir) await rm(tmpDir, { recursive: true, force: true });
      process.env = savedEnv;
    });

    it('archivo de carol en Fotos, como una fila de antes de la 005: queda a su nombre', async () => {
      const name = `revocar-${randomUUID()}.png`;
      const [inserted]: { id: string }[] = await db.query(
        `INSERT INTO files (owner_id, uploaded_by, folder_id, name, s3_key, size_bytes, content_type, status)
         VALUES ($1, $1, $2, $3, $4, 512, 'image/png', 'queued') RETURNING id`,
        [
          SEED.carol,
          FOTOS,
          name,
          `users/${SEED.carol}/folders/${FOTOS}/${name}`,
        ],
      );
      fileId = inserted.id;

      const [row]: { owner_id: string }[] = await db.query(
        'SELECT owner_id FROM files WHERE id = $1',
        [fileId],
      );
      expect(row.owner_id).toBe(SEED.carol);
    });

    it('alice lo comparte con bob y GET /shares se lo muestra', async () => {
      const shareId = await aliceSharesWithBob();
      const res = await http()
        .get('/shares')
        .query({ resourceType: 'file', resourceId: fileId })
        .set('Authorization', auth('alice'))
        .expect(200);
      expect(res.body).toEqual([
        expect.objectContaining({
          id: shareId,
          grantee: { id: SEED.bob, username: 'bob' },
        }),
      ]);
      // El share queda a nombre de la dueña del archivo, no de alice.
      const [row]: { owner_id: string }[] = await db.query(
        'SELECT owner_id FROM shares WHERE id = $1',
        [shareId],
      );
      expect(row.owner_id).toBe(SEED.carol);
    });

    it('dave, sin acceso al archivo, no lo puede borrar: 404 SHARE_NOT_FOUND', async () => {
      const [{ id }]: { id: string }[] = await db.query(
        'SELECT id FROM shares WHERE file_id = $1 AND grantee_id = $2',
        [fileId, SEED.bob],
      );
      const res = await http()
        .delete(`/shares/${id}`)
        .set('Authorization', auth('dave'))
        .expect(404);
      expect(res.body).toMatchObject({ code: 'SHARE_NOT_FOUND' });
      await expect(shareExists(id)).resolves.toBe(true);
    });

    it('alice, dueña por la carpeta Fotos, lo revoca: 204', async () => {
      const [{ id }]: { id: string }[] = await db.query(
        'SELECT id FROM shares WHERE file_id = $1 AND grantee_id = $2',
        [fileId, SEED.bob],
      );
      const res = await http()
        .delete(`/shares/${id}`)
        .set('Authorization', auth('alice'))
        .expect(204);
      expect(res.text).toBe('');
      await expect(shareExists(id)).resolves.toBe(false);
    });

    it('bob, el destinatario, se lo quita: 204', async () => {
      const shareId = await aliceSharesWithBob();
      await http()
        .delete(`/shares/${shareId}`)
        .set('Authorization', auth('bob'))
        .expect(204);
      await expect(shareExists(shareId)).resolves.toBe(false);
    });
  },
);
