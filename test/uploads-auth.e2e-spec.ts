/**
 * POST /files con requireAuth y el permiso efectivo sobre la carpeta destino.
 * Usa el Postgres de desarrollo con las migraciones; la cola SQS se reemplaza
 * por un doble, así que no necesita LocalStack:
 *   docker compose -f dev/docker-compose.dev.yml up -d --wait postgres
 *   AUTH_E2E=1 pnpm test:e2e -- uploads-auth
 *
 * Las filas que crean las pruebas se borran al final.
 */
import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { InfraModule } from '../src/infra/infra.module';
import { UploadQueue } from '../src/uploads/upload-queue';
import { UploadsModule } from '../src/uploads/uploads.module';
import type { UploadView } from '../src/uploads/uploads.service';

const enabled = process.env.AUTH_E2E === '1';
const DEFAULT_URL = 'postgres://drive:drive@localhost:5433/driveclone';
const SECRET = 'secreto-e2e-de-uploads-auth-con-mas-de-32-caracteres';

// Ids de dev/db/002_seed.sql. 003_shares_grantee.sql da a carol edit sobre Fotos.
const USERS = { alice: '1', bob: '2', carol: '3' };
const FOTOS = '2'; // carpeta de alice

(enabled ? describe : describe.skip)(
  'POST /files con requireAuth (e2e)',
  () => {
    let app: INestApplication<App>;
    let db: DataSource;
    let tmpDir: string;
    const savedEnv = { ...process.env };
    const tokens: Record<string, string> = {};
    const created: string[] = [];
    const publish = jest.fn<Promise<void>, [{ fileId: string }]>();

    const http = () => request(app.getHttpServer());

    const upload = (folderId: string, token?: string) => {
      const req = http().post(`/files?folderId=${folderId}`);
      if (token) req.set('Authorization', `Bearer ${token}`);
      return req.attach('file', randomBytes(1024), `auth-${randomUUID()}.png`);
    };

    beforeAll(async () => {
      const dotenv = await readFile('.env', 'utf8').catch(() => '');
      for (const [k, v] of Object.entries(parseEnv(dotenv))) {
        process.env[k] ??= v;
      }
      tmpDir = await mkdtemp(join(tmpdir(), 'drive-uploads-auth-e2e-'));
      process.env.UPLOAD_TMP_DIR = tmpDir;
      process.env.DATABASE_URL ??= DEFAULT_URL;
      process.env.S3_BUCKET_NAME ??= 'bucket-sin-uso';
      process.env.SQS_QUEUE_URL ??= 'http://localhost/cola-sin-uso';
      process.env.JWT_SECRET ||= SECRET;

      const moduleRef = await Test.createTestingModule({
        imports: [InfraModule, UploadsModule],
      })
        .overrideProvider(UploadQueue)
        .useValue({ publish })
        .compile();
      app = moduleRef.createNestApplication();
      await app.init();
      db = moduleRef.get(DataSource);

      const jwt = moduleRef.get(JwtService);
      for (const [username, sub] of Object.entries(USERS)) {
        tokens[username] = await jwt.signAsync({ sub, username });
      }
    });

    beforeEach(() => {
      publish.mockReset().mockResolvedValue(undefined);
    });

    afterAll(async () => {
      if (db?.isInitialized && created.length > 0) {
        await db.query('DELETE FROM files WHERE id = ANY($1::bigint[])', [
          created,
        ]);
      }
      await app?.close();
      if (tmpDir) await rm(tmpDir, { recursive: true, force: true });
      process.env = savedEnv;
    });

    it('sin token: 401 UNAUTHENTICATED', async () => {
      const res = await upload(FOTOS).expect(401);
      expect(res.body).toMatchObject({ code: 'UNAUTHENTICATED' });
      expect(publish).not.toHaveBeenCalled();
    });

    it('alice sube a su carpeta Fotos: 202 queued', async () => {
      const res = await upload(FOTOS, tokens.alice).expect(202);
      const file = res.body as UploadView;
      created.push(file.id);
      expect(file).toMatchObject({ status: 'queued', folderId: FOTOS });
      expect(publish).toHaveBeenCalledWith({ fileId: file.id });
    });

    it('carol, con edit sobre Fotos, sube a Fotos: 202 queued', async () => {
      const res = await upload(FOTOS, tokens.carol).expect(202);
      const file = res.body as UploadView;
      created.push(file.id);
      expect(file).toMatchObject({ status: 'queued', folderId: FOTOS });
      expect(publish).toHaveBeenCalledWith({ fileId: file.id });
    });

    it('bob, sin acceso a Fotos: 404 FOLDER_NOT_FOUND', async () => {
      const res = await upload(FOTOS, tokens.bob).expect(404);
      expect(res.body).toMatchObject({ code: 'FOLDER_NOT_FOUND' });
      expect(publish).not.toHaveBeenCalled();
    });
  },
);
