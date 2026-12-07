/**
 * GET /shared-with-me sobre HTTP con el Postgres de desarrollo y tokens reales
 * del login. Necesita la base con las migraciones:
 *   docker compose -f dev/docker-compose.dev.yml up -d --wait postgres
 *   AUTH_E2E=1 pnpm test:e2e -- shared-with-me.e2e
 *
 * Además del seed, crea una carpeta de alice con archivos compartidos con bob
 * que no deben aparecer (vencido, queued, uploading, error) y uno que sí
 * (reciente.txt). Al final borra la carpeta y, en cascada, archivos y shares.
 * La lista exacta de bob asume que ninguna otra prueba comparte con él al
 * mismo tiempo: si se corren todas las e2e juntas, usar --runInBand.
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
import { SharesModule } from '../src/shares/shares.module';

const enabled = process.env.AUTH_E2E === '1';
const DEFAULT_URL = 'postgres://drive:drive@localhost:5433/driveclone';
const SECRET = 'secreto-e2e-de-shared-with-me-con-mas-de-32-caracteres';
const PASSWORD = 'Password123!';

// Ids de dev/db/002_seed.sql.
const ALICE = { id: '1', username: 'alice' };
const BOB = { id: '2', username: 'bob' };
const CAROL = { id: '3', username: 'carol' };

interface Item {
  shareId: string;
  resourceType: 'file' | 'folder';
  permission: 'read' | 'edit';
  sharedAt: string;
  owner: { id: string; username: string };
  file?: {
    id: string;
    name: string;
    folderId: string;
    sizeBytes: number;
    contentType: string | null;
    status: string;
  };
  folder?: { id: string; name: string };
}

(enabled ? describe : describe.skip)('/shared-with-me (e2e)', () => {
  let app: INestApplication<App>;
  let db: DataSource;
  const savedEnv = { ...process.env };
  const tokens: Record<string, string> = {};
  /** Share del seed por token → { id, sharedAt }. */
  const seedShares: Record<string, { id: string; sharedAt: string }> = {};
  let fixtureFolder: string | undefined;
  let recent: { shareId: string; fileId: string; sharedAt: string };

  const http = () => request(app.getHttpServer());
  const listFor = async (who: string): Promise<Item[]> => {
    const res = await http()
      .get('/shared-with-me')
      .set('Authorization', `Bearer ${tokens[who]}`)
      .expect(200);
    return res.body as Item[];
  };

  async function newFile(
    name: string,
    status: string,
    size = 10,
  ): Promise<string> {
    const rows: { id: string }[] = await db.query(
      `INSERT INTO files (owner_id, folder_id, name, size_bytes, content_type, status)
       VALUES ($1, $2, $3, $4, 'text/plain', $5) RETURNING id`,
      [ALICE.id, fixtureFolder, name, size, status],
    );
    return rows[0].id;
  }

  async function shareWithBob(
    fileId: string,
    permission: 'read' | 'edit',
    expiresAt: string | null,
  ): Promise<{ id: string; created_at: Date }> {
    const rows: { id: string; created_at: Date }[] = await db.query(
      `INSERT INTO shares (owner_id, grantee_id, file_id, permission, expires_at)
       VALUES ($1, $2, $3, $4, now() + $5::interval)
       RETURNING id, created_at`,
      [ALICE.id, BOB.id, fileId, permission, expiresAt],
    );
    return rows[0];
  }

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

    const seed: { id: string; token: string; created_at: Date }[] =
      await db.query(
        'SELECT id, token, created_at FROM shares WHERE token LIKE $1',
        ['share-%'],
      );
    for (const s of seed) {
      seedShares[s.token] = { id: s.id, sharedAt: s.created_at.toISOString() };
    }

    const folders: { id: string }[] = await db.query(
      `INSERT INTO folders (owner_id, parent_id, name)
       VALUES ($1, NULL, $2) RETURNING id`,
      [ALICE.id, `swm-e2e-${Date.now()}`],
    );
    fixtureFolder = folders[0].id;

    // Compartidos con bob que no deben aparecer.
    await shareWithBob(await newFile('vencido.txt', 'ready'), 'read', '-1 day');
    await shareWithBob(await newFile('en-cola.bin', 'queued'), 'read', null);
    await shareWithBob(
      await newFile('subiendo.bin', 'uploading'),
      'read',
      null,
    );
    await shareWithBob(await newFile('con-error.bin', 'error'), 'read', null);

    // Compartido con bob, vigente y más nuevo que los del seed.
    const fileId = await newFile('reciente.txt', 'ready', 42);
    const share = await shareWithBob(fileId, 'edit', '1 day');
    recent = {
      shareId: share.id,
      fileId,
      sharedAt: share.created_at.toISOString(),
    };

    for (const who of ['alice', 'bob', 'carol']) {
      const res = await http()
        .post('/auth/login')
        .send({ username: who, password: PASSWORD })
        .expect(200);
      tokens[who] = (res.body as { accessToken: string }).accessToken;
    }
  });

  afterAll(async () => {
    if (db?.isInitialized && fixtureFolder) {
      await db.query('DELETE FROM folders WHERE id = $1', [fixtureFolder]);
    }
    await app?.close();
    process.env = savedEnv;
  });

  it('sin token: 401 UNAUTHENTICATED', async () => {
    const res = await http().get('/shared-with-me').expect(401);
    expect(res.body).toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('token inválido: 401 UNAUTHENTICATED', async () => {
    const res = await http()
      .get('/shared-with-me')
      .set('Authorization', 'Bearer a.b.c')
      .expect(401);
    expect(res.body).toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('bob ve reciente.txt, notas.txt (de carol) y contrato-2026.pdf (de alice), del más reciente al más antiguo', async () => {
    const list = await listFor('bob');

    // Los del seed tienen el mismo created_at: desempata el id más alto.
    expect(list).toEqual([
      {
        shareId: recent.shareId,
        resourceType: 'file',
        permission: 'edit',
        sharedAt: recent.sharedAt,
        owner: ALICE,
        file: {
          id: recent.fileId,
          name: 'reciente.txt',
          folderId: fixtureFolder,
          sizeBytes: 42,
          contentType: 'text/plain',
          status: 'ready',
        },
      },
      {
        shareId: seedShares['share-carol-notas'].id,
        resourceType: 'file',
        permission: 'read',
        sharedAt: seedShares['share-carol-notas'].sharedAt,
        owner: CAROL,
        file: {
          id: '5',
          name: 'notas.txt',
          folderId: '6',
          sizeBytes: 1024,
          contentType: 'text/plain',
          status: 'ready',
        },
      },
      {
        shareId: seedShares['share-alice-contrato'].id,
        resourceType: 'file',
        permission: 'read',
        sharedAt: seedShares['share-alice-contrato'].sharedAt,
        owner: ALICE,
        file: {
          id: '1',
          name: 'contrato-2026.pdf',
          folderId: '3',
          sizeBytes: 204800,
          contentType: 'application/pdf',
          status: 'ready',
        },
      },
    ]);
    for (const item of list) expect(item).not.toHaveProperty('folder');
  });

  it('bob no ve shares vencidos ni archivos queued, uploading o con error', async () => {
    const names = (await listFor('bob')).map((i) => i.file?.name);
    for (const hidden of [
      'vencido.txt',
      'en-cola.bin',
      'subiendo.bin',
      'con-error.bin',
    ]) {
      expect(names).not.toContain(hidden);
    }
  });

  it('carol ve la carpeta Fotos (edit, de alice) y no sus archivos', async () => {
    await expect(listFor('carol')).resolves.toEqual([
      {
        shareId: seedShares['share-alice-fotos'].id,
        resourceType: 'folder',
        permission: 'edit',
        sharedAt: seedShares['share-alice-fotos'].sharedAt,
        owner: ALICE,
        folder: { id: '2', name: 'Fotos' },
      },
    ]);
  });

  it('alice ve arquitectura.md (read, de bob) y nada de lo que ella compartió', async () => {
    await expect(listFor('alice')).resolves.toEqual([
      {
        shareId: seedShares['share-bob-arquitectura'].id,
        resourceType: 'file',
        permission: 'read',
        sharedAt: seedShares['share-bob-arquitectura'].sharedAt,
        owner: BOB,
        file: {
          id: '3',
          name: 'arquitectura.md',
          folderId: '5',
          sizeBytes: 8192,
          contentType: 'text/markdown',
          status: 'ready',
        },
      },
    ]);
  });

  it('una sola consulta a la base, parametrizada con el id del token', async () => {
    const spy = jest.spyOn(db, 'query');
    try {
      await listFor('bob');
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][1]).toEqual([BOB.id]);
    } finally {
      spy.mockRestore();
    }
  });
});
