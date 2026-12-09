/**
 * Dueño de lo que se sube a una carpeta ajena: el archivo queda a nombre del
 * dueño de la carpeta destino y files.uploaded_by guarda quién lo subió.
 * App completa (AppModule) sobre el Postgres de desarrollo con la migración
 * dev/db/005_files_uploaded_by.sql; la cola SQS es un doble, así que las
 * cargas se quedan en queued:
 *   docker compose -f dev/docker-compose.dev.yml up -d --wait postgres
 *   AUTH_E2E=1 pnpm test:e2e uploads-owner
 *
 * Preparación: alice crea una carpeta en su «Mi unidad» y la comparte con
 * carol en edit, como Fotos en el seed. No se usa Fotos porque una prueba
 * revoca el share y otras suites cuentan con el del seed. dave es un usuario
 * nuevo, sin nada compartido.
 *
 * Al final se borra la carpeta (en cascada, archivos y shares) y dave.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { UploadQueue } from '../src/uploads/upload-queue';
import type { UploadView } from '../src/uploads/uploads.service';

const enabled = process.env.AUTH_E2E === '1';
const PASSWORD = 'Password123!';
const SECRET = 'secreto-e2e-de-uploads-owner-con-mas-de-32-caracteres';

// Valores del compose de desarrollo, si no vienen en el entorno ni en .env.
const DEV_ENV: Record<string, string> = {
  DATABASE_URL: 'postgres://drive:drive@localhost:5433/driveclone',
  AWS_REGION: 'us-east-1',
  AWS_ACCESS_KEY_ID: 'test',
  AWS_SECRET_ACCESS_KEY: 'test',
  AWS_ENDPOINT_URL: 'http://localhost:4566',
  S3_BUCKET_NAME: 'driveclone-storage',
  SQS_QUEUE_URL: 'http://localhost:4566/000000000000/driveclone-jobs',
};

// Ids de dev/db/002_seed.sql.
const ALICE = '1';
const CAROL = '3';

type Who = 'alice' | 'carol' | 'dave';

interface FileRow {
  owner_id: string;
  uploaded_by?: string | null;
  s3_key: string;
  name: string;
  status: string;
}

const run = randomUUID().slice(0, 8);
const daveName = `e2e-dave-${run}`;
const folderName = `e2e-subidas-${run}`;

/** Ids que crea la preparación y las pruebas; las siguientes los leen. */
const ids = {
  folder: '',
  share: '',
  dave: '',
  /** De carol, se queda hasta la prueba de revocación. */
  carolKeep: '',
  /** De alice, en su carpeta. */
  alice: '',
};

(enabled ? describe : describe.skip)(
  'Dueño de lo que se sube a una carpeta ajena (e2e)',
  () => {
    let app: INestApplication<App>;
    let db: DataSource;
    let tmpDir: string;
    const savedEnv = { ...process.env };
    const tokens = {} as Record<Who, string>;
    const publish = jest.fn<Promise<void>, [{ fileId: string }]>();

    const http = () => request(app.getHttpServer());

    const send = (
      who: Who,
      method: 'get' | 'post' | 'patch' | 'delete',
      path: string,
      body?: object,
    ) => {
      const req = http()
        [method](path)
        .set('Authorization', `Bearer ${tokens[who]}`);
      return body ? req.send(body) : req;
    };

    const upload = async (who: Who) => {
      const res = await http()
        .post(`/files?folderId=${ids.folder}`)
        .set('Authorization', `Bearer ${tokens[who]}`)
        .attach('file', randomBytes(1024), `owner-${randomUUID()}.png`)
        .expect(202);
      return (res.body as UploadView).id;
    };

    /**
     * La fila completa, con las columnas que tenga la tabla. to_jsonb deja los
     * BIGINT como números; aquí vuelven a string, como los entrega pg.
     */
    const fileRows = async (ids: string[]): Promise<FileRow[]> => {
      const rows: { row: Record<string, unknown> }[] = await db.query(
        'SELECT to_jsonb(f) AS row FROM files f WHERE id = ANY($1::bigint[]) ORDER BY id',
        [ids],
      );
      return rows.map(({ row }) => {
        for (const key of ['owner_id', 'uploaded_by']) {
          if (typeof row[key] === 'number') row[key] = String(row[key]);
        }
        return row as unknown as FileRow;
      });
    };
    const fileRow = async (id: string) => (await fileRows([id]))[0];

    const login = async (username: string) => {
      const res = await http()
        .post('/auth/login')
        .send({ username, password: PASSWORD })
        .expect(200);
      return (res.body as { accessToken: string }).accessToken;
    };

    beforeAll(async () => {
      const dotenv = parseEnv(await readFile('.env', 'utf8').catch(() => ''));
      for (const [k, v] of Object.entries({ ...DEV_ENV, ...dotenv })) {
        process.env[k] ??= v;
      }
      process.env.JWT_SECRET = SECRET;
      tmpDir = await mkdtemp(join(tmpdir(), 'drive-uploads-owner-e2e-'));
      process.env.UPLOAD_TMP_DIR = tmpDir;

      const moduleRef = await Test.createTestingModule({
        imports: [AppModule],
      })
        .overrideProvider(UploadQueue)
        .useValue({ publish })
        .compile();
      app = moduleRef.createNestApplication({ logger: ['error'] });
      await app.init();
      db = app.get(DataSource);

      const registered = await http()
        .post('/auth/register')
        .send({
          username: daveName,
          email: `${daveName}@example.com`,
          password: PASSWORD,
        })
        .expect(201);
      ids.dave = (registered.body as { id: string }).id;

      tokens.alice = await login('alice');
      tokens.carol = await login('carol');
      tokens.dave = await login(daveName);

      const folder = await send('alice', 'post', '/folders', {
        name: folderName,
      }).expect(201);
      ids.folder = (folder.body as { id: string }).id;

      const share = await send('alice', 'post', '/shares', {
        resourceType: 'folder',
        resourceId: ids.folder,
        username: 'carol',
        permission: 'edit',
      }).expect(201);
      ids.share = (share.body as { id: string }).id;
    });

    beforeEach(() => {
      publish.mockReset().mockResolvedValue(undefined);
    });

    afterAll(async () => {
      if (db?.isInitialized) {
        if (ids.folder) {
          await db.query('DELETE FROM folders WHERE id = $1', [ids.folder]);
        }
        await db.query('DELETE FROM users WHERE username = $1', [daveName]);
      }
      await app?.close();
      if (tmpDir) await rm(tmpDir, { recursive: true, force: true });
      process.env = savedEnv;
    });

    describe('migración 005', () => {
      it('files.uploaded_by: BIGINT nullable, FK a users con ON DELETE SET NULL e índice', async () => {
        const columns: { data_type: string; is_nullable: string }[] =
          await db.query(
            `SELECT data_type, is_nullable FROM information_schema.columns
              WHERE table_name = 'files' AND column_name = 'uploaded_by'`,
          );
        expect(columns).toEqual([{ data_type: 'bigint', is_nullable: 'YES' }]);

        const fks: { ref_table: string; delete_rule: string }[] =
          await db.query(
            `SELECT ccu.table_name AS ref_table, rc.delete_rule
               FROM information_schema.key_column_usage kcu
               JOIN information_schema.referential_constraints rc
                 ON rc.constraint_name = kcu.constraint_name
               JOIN information_schema.constraint_column_usage ccu
                 ON ccu.constraint_name = kcu.constraint_name
              WHERE kcu.table_name = 'files' AND kcu.column_name = 'uploaded_by'`,
          );
        expect(fks).toEqual([{ ref_table: 'users', delete_rule: 'SET NULL' }]);

        const indexes: { indexdef: string }[] = await db.query(
          `SELECT indexdef FROM pg_indexes
            WHERE tablename = 'files' AND indexdef LIKE '%(uploaded_by)%'`,
        );
        expect(indexes).toHaveLength(1);
      });

      it('backfill: los archivos del seed quedan con uploaded_by = owner_id', async () => {
        const rows = await fileRows(['1', '2', '3', '4', '5']);
        expect(rows.length).toBeGreaterThan(0);
        for (const row of rows) {
          expect(row.uploaded_by).toBe(row.owner_id);
        }
      });
    });

    describe('POST /files', () => {
      it('alice sube a su carpeta: owner_id = uploaded_by = alice', async () => {
        ids.alice = await upload('alice');
        const row = await fileRow(ids.alice);
        expect(row).toMatchObject({ owner_id: ALICE, uploaded_by: ALICE });
        expect(row?.s3_key).toMatch(
          new RegExp(`^users/${ALICE}/folders/${ids.folder}/`),
        );
      });

      it('carol (edit) sube a la carpeta de alice: owner_id = alice, uploaded_by = carol, clave bajo users/1/', async () => {
        ids.carolKeep = await upload('carol');
        expect(publish).toHaveBeenCalledWith({ fileId: ids.carolKeep });
        const row = await fileRow(ids.carolKeep);
        expect(row).toMatchObject({ owner_id: ALICE, uploaded_by: CAROL });
        expect(row?.s3_key).toMatch(
          new RegExp(`^users/${ALICE}/folders/${ids.folder}/`),
        );
      });
    });

    describe('GET /files/:id/status', () => {
      it.each(['carol', 'alice'] as const)(
        '%s ve el estado de la carga de carol',
        async (who) => {
          const res = await send(
            who,
            'get',
            `/files/${ids.carolKeep}/status`,
          ).expect(200);
          expect(res.body).toMatchObject({
            id: ids.carolKeep,
            folderId: ids.folder,
            status: 'queued',
          });
        },
      );

      it('alice ve el estado de su propia carga', async () => {
        await send('alice', 'get', `/files/${ids.alice}/status`).expect(200);
      });
    });

    describe('DELETE /files/:id/upload', () => {
      it('carol cancela su carga', async () => {
        const id = await upload('carol');
        const res = await send('carol', 'delete', `/files/${id}/upload`);
        expect({ status: res.status, body: res.body as unknown }).toEqual({
          status: 200,
          body: { id, status: 'cancelled' },
        });
        expect(await fileRow(id)).toBeUndefined();
      });

      it('alice cancela una carga de carol en su carpeta', async () => {
        const id = await upload('carol');
        const res = await send('alice', 'delete', `/files/${id}/upload`);
        expect({ status: res.status, body: res.body as unknown }).toEqual({
          status: 200,
          body: { id, status: 'cancelled' },
        });
        expect(await fileRow(id)).toBeUndefined();
      });
    });

    describe('dave, sin acceso', () => {
      it.each([
        ['ver el estado de', 'carolKeep', 'get', 'status'],
        ['ver el estado de', 'alice', 'get', 'status'],
        ['cancelar', 'carolKeep', 'delete', 'upload'],
        ['cancelar', 'alice', 'delete', 'upload'],
      ] as const)(
        'no puede %s la carga %s: 404',
        async (_, key, method, suffix) => {
          const res = await send(
            'dave',
            method,
            `/files/${ids[key]}/${suffix}`,
          );
          expect({
            status: res.status,
            body: res.body as unknown,
          }).toMatchObject({ status: 404, body: { code: 'FILE_NOT_FOUND' } });
        },
      );

      it('las cargas siguen en queued', async () => {
        expect(await fileRow(ids.carolKeep)).toMatchObject({
          status: 'queued',
        });
        expect(await fileRow(ids.alice)).toMatchObject({ status: 'queued' });
      });
    });

    describe('alice le quita a carol el share de la carpeta', () => {
      let name = '';

      beforeAll(async () => {
        await send('alice', 'delete', `/shares/${ids.share}`).expect(204);
        // Como lo dejaría el worker al terminar.
        await db.query("UPDATE files SET status = 'ready' WHERE id = $1", [
          ids.carolKeep,
        ]);
        name = (await fileRow(ids.carolKeep)).name;
      });

      const actions: {
        action: string;
        method: 'get' | 'post' | 'patch' | 'delete';
        path: () => string;
        body?: () => object;
      }[] = [
        {
          action: 'compartirlo',
          method: 'post',
          path: () => '/shares',
          body: () => ({
            resourceType: 'file',
            resourceId: ids.carolKeep,
            username: 'bob',
            permission: 'read',
          }),
        },
        {
          action: 'descargarlo',
          method: 'get',
          path: () => `/files/${ids.carolKeep}/download`,
        },
        {
          action: 'renombrarlo',
          method: 'patch',
          path: () => `/files/${ids.carolKeep}`,
          body: () => ({ name: 'renombrado-por-carol.png' }),
        },
        {
          action: 'borrarlo',
          method: 'delete',
          path: () => `/files/${ids.carolKeep}`,
        },
      ];

      it.each(actions)(
        'carol no puede $action: 404',
        async ({ method, path, body }) => {
          const res = await send('carol', method, path(), body?.());
          expect({
            status: res.status,
            body: res.body as unknown,
          }).toMatchObject({
            status: 404,
            body: { code: 'RESOURCE_NOT_FOUND' },
          });
        },
      );

      it('el archivo sigue igual y sin shares', async () => {
        expect(await fileRow(ids.carolKeep)).toMatchObject({
          owner_id: ALICE,
          name,
          status: 'ready',
        });
        const shares: unknown[] = await db.query(
          'SELECT 1 FROM shares WHERE file_id = $1',
          [ids.carolKeep],
        );
        expect(shares).toEqual([]);
      });
    });
  },
);
