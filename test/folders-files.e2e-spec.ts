/**
 * Carpetas y archivos sobre HTTP con el Postgres y el LocalStack de
 * desarrollo, tokens reales del login y permisos heredados por carpetas:
 *   docker compose -f dev/docker-compose.dev.yml up -d --wait
 *   FILES_E2E=1 pnpm test:e2e -- folders-files
 *
 * Las pruebas van en orden y trabajan dentro de una carpeta de alice creada
 * para la corrida en su «Mi unidad», compartida con bob (read) y carol
 * (edit). Al final se borra esa carpeta con todo lo de adentro y sus objetos
 * del bucket, y el usuario registrado para probar la raíz.
 */
import { INestApplication } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  DeleteObjectsCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AuthModule } from '../src/auth/auth.module';
import { AllExceptionsFilter } from '../src/common';
import { FilesModule } from '../src/files/files.module';
import type { DownloadView, FileView } from '../src/files/files.service';
import { FoldersModule } from '../src/folders/folders.module';
import type {
  FolderContents,
  FolderItem,
  FolderView,
} from '../src/folders/folders.service';
import { InfraModule, S3_CLIENT } from '../src/infra/infra.module';

const enabled = process.env.FILES_E2E === '1';
const PASSWORD = 'Password123!';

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

// Ids de dev/db/002_seed.sql. 004_root_folders.sql mueve las carpetas que
// estaban en la raíz a «Mi unidad» de su dueño.
const SEED = {
  alice: '1',
  bob: '2',
  carol: '3',
  documentos: '1', // en «Mi unidad» de alice
  contratos: '3', // dentro de Documentos
  compartidosDeCarol: '6',
  proyectos: '4', // en «Mi unidad» de bob
  driveClone: '5', // dentro de Proyectos; arquitectura.md está compartido con alice
};
const ROOT_NAME = 'Mi unidad';

(enabled ? describe : describe.skip)('/folders y /files (e2e)', () => {
  let app: INestApplication<App>;
  let db: DataSource;
  let s3: S3Client;
  const savedEnv = { ...process.env };
  const tokens: Record<string, string> = {};
  const run = randomUUID().slice(0, 8);
  const runName = `e2e-b-${run}`;
  const newUsername = `e2e-root-${run}`;
  const keys: string[] = [];
  const ids: Record<string, string> = {};
  /** «Mi unidad» de cada usuario del seed. */
  const roots: Record<string, string> = {};

  const http = () => request(app.getHttpServer());
  const as = (who: string) => `Bearer ${tokens[who]}`;
  const bucket = () => process.env.S3_BUCKET_NAME!;

  const objectExists = async (key: string) => {
    try {
      await s3.send(new HeadObjectCommand({ Bucket: bucket(), Key: key }));
      return true;
    } catch {
      return false;
    }
  };

  /** Inserta un archivo como lo dejaría el worker y, si está listo, su objeto. */
  const insertFile = async (
    folderId: string,
    name: string,
    status: string,
    body = `contenido de ${name}`,
  ) => {
    const key = `users/${SEED.alice}/folders/${folderId}/${run}-${name}`;
    const rows: { id: string }[] = await db.query(
      `INSERT INTO files (owner_id, folder_id, name, s3_key, size_bytes, content_type, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [
        SEED.alice,
        folderId,
        name,
        key,
        Buffer.byteLength(body),
        name.endsWith('.pdf') ? 'application/pdf' : 'image/jpeg',
        status,
      ],
    );
    keys.push(key);
    if (status === 'ready') {
      await s3.send(
        new PutObjectCommand({ Bucket: bucket(), Key: key, Body: body }),
      );
    }
    return { id: rows[0].id, key };
  };

  const fileRow = async (id: string) => {
    const rows: { name: string; s3_key: string }[] = await db.query(
      'SELECT name, s3_key FROM files WHERE id = $1',
      [id],
    );
    return rows[0];
  };

  beforeAll(async () => {
    const dotenv = parseEnv(await readFile('.env', 'utf8').catch(() => ''));
    for (const [k, v] of Object.entries({ ...DEV_ENV, ...dotenv })) {
      process.env[k] ??= v;
    }
    process.env.JWT_SECRET = 'secreto-e2e-de-carpetas-con-mas-de-32-caracteres';

    const moduleRef = await Test.createTestingModule({
      imports: [InfraModule, AuthModule, FoldersModule, FilesModule],
      providers: [{ provide: APP_FILTER, useClass: AllExceptionsFilter }],
    }).compile();
    app = moduleRef.createNestApplication({ logger: ['error'] });
    await app.init();
    db = app.get(DataSource);
    s3 = app.get(S3_CLIENT);

    for (const who of ['alice', 'bob', 'carol']) {
      const res = await http()
        .post('/auth/login')
        .send({ username: who, password: PASSWORD })
        .expect(200);
      tokens[who] = (res.body as { accessToken: string }).accessToken;
    }

    const rows: { owner_id: string; id: string }[] = await db.query(
      'SELECT owner_id, id FROM folders WHERE is_root AND owner_id = ANY($1::bigint[])',
      [[SEED.alice, SEED.bob, SEED.carol]],
    );
    for (const r of rows) roots[r.owner_id] = r.id;
  });

  /** Share temporal de DriveClone (de bob) con carol, para la ruta cortada. */
  const removeCarolOnDriveClone = () =>
    db.query('DELETE FROM shares WHERE grantee_id = $1 AND folder_id = $2', [
      SEED.carol,
      SEED.driveClone,
    ]);

  afterAll(async () => {
    if (db?.isInitialized) {
      await removeCarolOnDriveClone();
      await db.query(
        'DELETE FROM folders WHERE owner_id = $1 AND name = $2 AND NOT is_root',
        [SEED.alice, runName],
      );
      await db.query('DELETE FROM users WHERE username = $1', [newUsername]);
    }
    if (s3 && keys.length > 0) {
      await s3.send(
        new DeleteObjectsCommand({
          Bucket: bucket(),
          Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true },
        }),
      );
    }
    await app?.close();
    process.env = savedEnv;
  });

  describe('carpetas', () => {
    it('sin token: 401 UNAUTHENTICATED', async () => {
      const res = await http().get('/folders').expect(401);
      expect(res.body).toEqual({
        code: 'UNAUTHENTICATED',
        message: 'Debes iniciar sesión',
      });
    });

    it('cada usuario del seed tiene su «Mi unidad»', () => {
      expect(Object.keys(roots).sort()).toEqual([
        SEED.alice,
        SEED.bob,
        SEED.carol,
      ]);
    });

    it('GET /folders/root: el contenido de «Mi unidad» de alice', async () => {
      const res = await http()
        .get('/folders/root')
        .set('Authorization', as('alice'))
        .expect(200);
      const body = res.body as FolderContents;
      expect(body.folder).toEqual({
        id: roots[SEED.alice],
        name: ROOT_NAME,
        parentId: null,
        ownerId: SEED.alice,
        isRoot: true,
        owner: { id: SEED.alice, username: 'alice' },
        shared: false,
        createdAt: expect.any(String) as string,
      });
      expect(body.ancestors).toEqual([]);
      expect(body.permission).toBe('owner');
      // Las carpetas que el seed dejó en la raíz quedaron dentro.
      expect(body.folders.map((f) => f.name)).toEqual(
        expect.arrayContaining(['Documentos', 'Fotos']),
      );
      expect(body.folders.map((f) => f.name)).not.toContain('Proyectos');
      expect(body.folders.every((f) => !f.isRoot)).toBe(true);
    });

    it('un usuario recién registrado tiene su «Mi unidad» vacía', async () => {
      await http()
        .post('/auth/register')
        .send({
          username: newUsername,
          email: `${newUsername}@e2e.test`,
          password: PASSWORD,
        })
        .expect(201);
      const login = await http()
        .post('/auth/login')
        .send({ username: newUsername, password: PASSWORD })
        .expect(200);
      const token = (login.body as { accessToken: string }).accessToken;

      const res = await http()
        .get('/folders/root')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      const body = res.body as FolderContents;
      expect(body.folder).toMatchObject({
        name: ROOT_NAME,
        isRoot: true,
        owner: { username: newUsername },
      });
      expect(body.folders).toEqual([]);
      expect(body.files).toEqual([]);
    });

    it('«Mi unidad» no se puede renombrar ni eliminar: 403 ROOT_FOLDER_LOCKED', async () => {
      const rename = await http()
        .patch(`/folders/${roots[SEED.alice]}`)
        .set('Authorization', as('alice'))
        .send({ name: 'Otra cosa' })
        .expect(403);
      expect(rename.body).toEqual({
        code: 'ROOT_FOLDER_LOCKED',
        message: '«Mi unidad» no se puede renombrar',
      });
      const remove = await http()
        .delete(`/folders/${roots[SEED.alice]}`)
        .set('Authorization', as('alice'))
        .expect(403);
      expect(remove.body).toMatchObject({ code: 'ROOT_FOLDER_LOCKED' });

      // La de otro usuario ni se ve.
      await http()
        .get(`/folders/${roots[SEED.alice]}/contents`)
        .set('Authorization', as('bob'))
        .expect(404);
      await http()
        .delete(`/folders/${roots[SEED.alice]}`)
        .set('Authorization', as('bob'))
        .expect(404);
    });

    it('ancestors parte desde «Mi unidad»', async () => {
      const res = await http()
        .get(`/folders/${SEED.contratos}/contents`)
        .set('Authorization', as('alice'))
        .expect(200);
      expect((res.body as FolderContents).ancestors).toEqual([
        { id: roots[SEED.alice], name: ROOT_NAME },
        { id: SEED.documentos, name: 'Documentos' },
      ]);
    });

    it('alice crea una carpeta sin parentId: 201 en su «Mi unidad»', async () => {
      const res = await http()
        .post('/folders')
        .set('Authorization', as('alice'))
        .send({ name: `  ${runName} ` })
        .expect(201);
      const folder = res.body as FolderView;
      expect(folder).toEqual({
        id: expect.stringMatching(/^[1-9]\d*$/) as string,
        name: runName,
        parentId: roots[SEED.alice],
        ownerId: SEED.alice,
        isRoot: false,
        createdAt: expect.any(String) as string,
      });
      ids.run = folder.id;

      // Compartida con bob (read) y carol (edit) para probar la herencia.
      await db.query(
        `INSERT INTO shares (owner_id, grantee_id, folder_id, permission)
         VALUES ($1, $2, $4, 'read'), ($1, $3, $4, 'edit')`,
        [SEED.alice, SEED.bob, SEED.carol, ids.run],
      );
    });

    it('GET /folders: lo que hay en «Mi unidad» de alice, por nombre', async () => {
      const res = await http()
        .get('/folders')
        .set('Authorization', as('alice'))
        .expect(200);
      const names = (res.body as FolderView[]).map((f) => f.name);
      expect(names).toEqual(expect.arrayContaining(['Documentos', 'Fotos']));
      expect(names).toContain(runName);
      expect(names).not.toContain('Proyectos');
      expect(names).not.toContain(ROOT_NAME);
      expect(names).toEqual([...names].sort());

      // Fotos está compartida con carol en el seed; Documentos no.
      const byName = new Map(
        (res.body as FolderItem[]).map((f) => [f.name, f]),
      );
      expect(byName.get('Fotos')).toMatchObject({
        owner: { id: SEED.alice, username: 'alice' },
        shared: true,
      });
      expect(byName.get('Documentos')).toMatchObject({ shared: false });
      expect(byName.get(runName)).toMatchObject({ shared: true });
    });

    it('en «Mi unidad» con el mismo nombre: 409 DUPLICATE_NAME', async () => {
      const res = await http()
        .post('/folders')
        .set('Authorization', as('alice'))
        .send({ name: runName })
        .expect(409);
      expect(res.body).toMatchObject({ code: 'DUPLICATE_NAME' });
    });

    it('subcarpetas: alice crea "Sub" y "Otra"', async () => {
      for (const name of ['Sub', 'Otra']) {
        const res = await http()
          .post('/folders')
          .set('Authorization', as('alice'))
          .send({ name, parentId: ids.run })
          .expect(201);
        expect(res.body).toMatchObject({ name, parentId: ids.run });
        ids[name] = (res.body as FolderView).id;
      }
    });

    it('carol (edit heredado) crea dentro de Sub; la carpeta queda de alice', async () => {
      const res = await http()
        .post('/folders')
        .set('Authorization', as('carol'))
        .send({ name: 'DeCarol', parentId: Number(ids.Sub) })
        .expect(201);
      expect(res.body).toMatchObject({
        name: 'DeCarol',
        parentId: ids.Sub,
        ownerId: SEED.alice,
      });
      ids.deCarol = (res.body as FolderView).id;
    });

    it('nombre repetido en la misma carpeta: 409', async () => {
      const res = await http()
        .post('/folders')
        .set('Authorization', as('alice'))
        .send({ name: 'DeCarol', parentId: ids.Sub })
        .expect(409);
      expect(res.body).toEqual({
        code: 'DUPLICATE_NAME',
        message: 'Ya existe una carpeta llamada "DeCarol" en esta ubicación',
      });
    });

    it('creaciones simultáneas con el mismo nombre: solo una gana', async () => {
      const statuses = await Promise.all(
        ['alice', 'carol', 'alice', 'carol', 'alice'].map((who) =>
          http()
            .post('/folders')
            .set('Authorization', as(who))
            .send({ name: 'Carrera', parentId: ids.Otra })
            .then((res) => res.status),
        ),
      );
      expect(statuses.sort()).toEqual([201, 409, 409, 409, 409]);
    });

    it('bob (read) no puede crear: 403; en una carpeta ajena: 404', async () => {
      const forbidden = await http()
        .post('/folders')
        .set('Authorization', as('bob'))
        .send({ name: 'X', parentId: ids.run })
        .expect(403);
      expect(forbidden.body).toMatchObject({ code: 'FORBIDDEN' });

      const hidden = await http()
        .post('/folders')
        .set('Authorization', as('bob'))
        .send({ name: 'X', parentId: SEED.compartidosDeCarol })
        .expect(404);
      expect(hidden.body).toMatchObject({ code: 'FOLDER_NOT_FOUND' });
    });

    it('bob (read) ve el contenido con permission read', async () => {
      const res = await http()
        .get(`/folders/${ids.run}/contents`)
        .set('Authorization', as('bob'))
        .expect(200);
      const body = res.body as FolderContents;
      // Bob no tiene acceso a «Mi unidad» de alice: ni la ruta ni el padre.
      expect(body.folder).toMatchObject({
        id: ids.run,
        name: runName,
        parentId: null,
        owner: { id: SEED.alice, username: 'alice' },
        shared: true,
      });
      expect(body.ancestors).toEqual([]);
      expect(body.permission).toBe('read');
      expect(body.folders.map((f) => [f.name, f.shared])).toEqual([
        ['Otra', false],
        ['Sub', false],
      ]);
      expect(body.files).toEqual([]);
    });

    it('ancestors: la ruta desde lo compartido hasta la carpeta padre', async () => {
      const res = await http()
        .get(`/folders/${ids.deCarol}/contents`)
        .set('Authorization', as('bob'))
        .expect(200);
      const body = res.body as FolderContents;
      expect(body.ancestors).toEqual([
        { id: ids.run, name: runName },
        { id: ids.Sub, name: 'Sub' },
      ]);
      expect(body.folder).toMatchObject({
        parentId: ids.Sub,
        // Carol la creó, pero queda a nombre de alice, dueña del árbol.
        owner: { id: SEED.alice, username: 'alice' },
      });
    });

    it('ancestors no muestra carpetas por encima de lo compartido', async () => {
      await removeCarolOnDriveClone();
      await db.query(
        `INSERT INTO shares (owner_id, grantee_id, folder_id, permission)
         VALUES ($1, $2, $3, 'read')`,
        [SEED.bob, SEED.carol, SEED.driveClone],
      );
      try {
        const carol = await http()
          .get(`/folders/${SEED.driveClone}/contents`)
          .set('Authorization', as('carol'))
          .expect(200);
        const body = carol.body as FolderContents;
        // Carol no tiene acceso a Proyectos: ni su nombre ni su id.
        expect(body.ancestors).toEqual([]);
        expect(body.folder).toMatchObject({
          name: 'DriveClone',
          parentId: null,
          shared: true,
        });
        expect(JSON.stringify(body)).not.toContain('Proyectos');
        expect(
          body.files.map((f) => [f.name, f.owner.username, f.shared]),
        ).toEqual([
          ['arquitectura.md', 'bob', true],
          ['presupuesto.xlsx', 'bob', false],
        ]);

        // Bob es el dueño: ve la ruta completa.
        const bob = await http()
          .get(`/folders/${SEED.driveClone}/contents`)
          .set('Authorization', as('bob'))
          .expect(200);
        expect((bob.body as FolderContents).ancestors).toEqual([
          { id: roots[SEED.bob], name: ROOT_NAME },
          { id: SEED.proyectos, name: 'Proyectos' },
        ]);
        expect((bob.body as FolderContents).folder.parentId).toBe(
          SEED.proyectos,
        );
      } finally {
        await removeCarolOnDriveClone();
      }
    });

    it('contenido de una carpeta ajena: 404; id inválido: 400', async () => {
      await http()
        .get(`/folders/${SEED.compartidosDeCarol}/contents`)
        .set('Authorization', as('bob'))
        .expect(404);
      const res = await http()
        .get('/folders/abc/contents')
        .set('Authorization', as('bob'))
        .expect(400);
      expect(res.body).toMatchObject({ code: 'INVALID_ID' });
    });

    it('renombrar: bob 403, carol 200, nombre de un hermano 409', async () => {
      await http()
        .patch(`/folders/${ids.Sub}`)
        .set('Authorization', as('bob'))
        .send({ name: 'Nada' })
        .expect(403);

      const res = await http()
        .patch(`/folders/${ids.Sub}`)
        .set('Authorization', as('carol'))
        .send({ name: 'Sub renombrada' })
        .expect(200);
      expect(res.body).toMatchObject({ id: ids.Sub, name: 'Sub renombrada' });

      await http()
        .patch(`/folders/${ids.Sub}`)
        .set('Authorization', as('alice'))
        .send({ name: 'Otra' })
        .expect(409);
    });

    it('nombre inválido: 400 INVALID_NAME', async () => {
      const res = await http()
        .patch(`/folders/${ids.Sub}`)
        .set('Authorization', as('alice'))
        .send({ name: 'a/b' })
        .expect(400);
      expect(res.body).toMatchObject({ code: 'INVALID_NAME' });
    });
  });

  describe('archivos', () => {
    beforeAll(async () => {
      ids.foto = (await insertFile(ids.Sub, 'foto.jpg', 'ready', 'hola')).id;
      ids.cola = (await insertFile(ids.Sub, 'cola.pdf', 'queued')).id;
      ids.otra = (await insertFile(ids.deCarol, 'otra.jpg', 'ready')).id;
      await insertFile(ids.Sub, 'cancelada.jpg', 'cancelled');
    });

    it('el contenido lista los archivos por nombre, sin los cancelados', async () => {
      const res = await http()
        .get(`/folders/${ids.Sub}/contents`)
        .set('Authorization', as('alice'))
        .expect(200);
      const body = res.body as FolderContents;
      expect(body.permission).toBe('owner');
      expect(body.folders.map((f) => f.name)).toEqual(['DeCarol']);
      expect(body.files.map((f) => [f.name, f.status])).toEqual([
        ['cola.pdf', 'queued'],
        ['foto.jpg', 'ready'],
      ]);
      expect(body.files[1]).not.toHaveProperty('s3Key');
    });

    it('bob (read heredado) descarga con una URL firmada que funciona', async () => {
      const res = await http()
        .get(`/files/${ids.foto}/download`)
        .set('Authorization', as('bob'))
        .expect(200);
      const { url, expiresIn, expiresAt } = res.body as DownloadView;
      expect(expiresIn).toBeGreaterThan(0);
      expect(Date.parse(expiresAt)).toBeGreaterThan(Date.now());

      const download = await fetch(url);
      expect(download.status).toBe(200);
      expect(await download.text()).toBe('hola');
      expect(download.headers.get('content-disposition')).toContain(
        "filename*=UTF-8''foto.jpg",
      );
    });

    it('un tercero no puede ver, descargar, renombrar ni eliminar: 404', async () => {
      // presupuesto.xlsx (archivo 4) es de bob y no está compartido con alice.
      const presupuesto = '4';
      for (const req of [
        http().get(`/files/${presupuesto}/download`),
        http().patch(`/files/${presupuesto}`).send({ name: 'x.xlsx' }),
        http().delete(`/files/${presupuesto}`),
      ]) {
        const res = await req.set('Authorization', as('alice')).expect(404);
        expect(res.body).toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
      }
    });

    it('carga sin terminar: 409 FILE_NOT_READY', async () => {
      const res = await http()
        .get(`/files/${ids.cola}/download`)
        .set('Authorization', as('alice'))
        .expect(409);
      expect(res.body).toMatchObject({ code: 'FILE_NOT_READY' });
    });

    it('renombrar: bob 403; carol 200 sin tocar la s3_key', async () => {
      await http()
        .patch(`/files/${ids.foto}`)
        .set('Authorization', as('bob'))
        .send({ name: 'nada.jpg' })
        .expect(403);

      const before = await fileRow(ids.foto);
      const res = await http()
        .patch(`/files/${ids.foto}`)
        .set('Authorization', as('carol'))
        .send({ name: 'foto final.jpg' })
        .expect(200);
      expect(res.body as FileView).toMatchObject({
        id: ids.foto,
        name: 'foto final.jpg',
        status: 'ready',
      });
      expect(await fileRow(ids.foto)).toEqual({
        name: 'foto final.jpg',
        s3_key: before.s3_key,
      });
    });

    it('renombrar a un nombre usado: 409; cambiando el tipo: 400', async () => {
      await insertFile(ids.Sub, 'usada.jpg', 'queued');
      const dup = await http()
        .patch(`/files/${ids.foto}`)
        .set('Authorization', as('alice'))
        .send({ name: 'usada.jpg' })
        .expect(409);
      expect(dup.body).toMatchObject({ code: 'DUPLICATE_NAME' });

      const ext = await http()
        .patch(`/files/${ids.foto}`)
        .set('Authorization', as('alice'))
        .send({ name: 'foto.pdf' })
        .expect(400);
      expect(ext.body).toMatchObject({ code: 'EXTENSION_CHANGE_NOT_ALLOWED' });
    });

    it('eliminar: bob 403; carol 204 y se borran la fila y el objeto', async () => {
      const { s3_key: key } = await fileRow(ids.foto);
      expect(await objectExists(key)).toBe(true);

      await http()
        .delete(`/files/${ids.foto}`)
        .set('Authorization', as('bob'))
        .expect(403);
      await http()
        .delete(`/files/${ids.foto}`)
        .set('Authorization', as('carol'))
        .expect(204);

      expect(await fileRow(ids.foto)).toBeUndefined();
      expect(await objectExists(key)).toBe(false);
      await http()
        .get(`/files/${ids.foto}/download`)
        .set('Authorization', as('alice'))
        .expect(404);
    });
  });

  describe('eliminar carpetas', () => {
    it('bob (read) no puede: 403', async () => {
      await http()
        .delete(`/folders/${ids.run}`)
        .set('Authorization', as('bob'))
        .expect(403);
    });

    it('alice borra la carpeta de la corrida: 204 y desaparece todo el árbol y sus objetos', async () => {
      const otraKey = (await fileRow(ids.otra)).s3_key;
      expect(await objectExists(otraKey)).toBe(true);

      await http()
        .delete(`/folders/${ids.run}`)
        .set('Authorization', as('alice'))
        .expect(204);

      const left: { n: number }[] = await db.query(
        `SELECT (SELECT count(*) FROM folders WHERE id = ANY($1::bigint[]))
              + (SELECT count(*) FROM files WHERE folder_id = ANY($1::bigint[]))
              + (SELECT count(*) FROM shares WHERE folder_id = ANY($1::bigint[]))
              AS n`,
        [[ids.run, ids.Sub, ids.Otra, ids.deCarol]],
      );
      expect(Number(left[0].n)).toBe(0);
      expect(await objectExists(otraKey)).toBe(false);

      await http()
        .get(`/folders/${ids.run}/contents`)
        .set('Authorization', as('alice'))
        .expect(404);
      await http()
        .delete(`/folders/${ids.run}`)
        .set('Authorization', as('alice'))
        .expect(404);
    });
  });
});
