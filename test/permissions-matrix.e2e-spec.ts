/**
 * Matriz de permisos de punta a punta: la app completa (AppModule) sobre el
 * Postgres y el LocalStack de desarrollo, con tokens reales del login.
 *   docker compose -f dev/docker-compose.dev.yml up -d --wait
 *   AUTH_E2E=1 pnpm test:e2e -- permissions-matrix --runInBand
 *
 * Preparación: alice crea una carpeta en su «Mi unidad» con una subcarpeta y
 * tres archivos (insertados en la base y en el bucket, como los dejaría el
 * worker). Comparte leer.pdf con bob en read y la carpeta con carol en edit.
 * dave es un usuario nuevo, sin nada compartido.
 *
 * Al final se borra la carpeta (en cascada, archivos y shares), sus objetos
 * del bucket y el usuario dave con su «Mi unidad».
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  DeleteObjectsCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import type { FolderContents } from '../src/folders/folders.service';
import { S3_CLIENT } from '../src/infra/infra.module';

const enabled = process.env.AUTH_E2E === '1';
const PASSWORD = 'Password123!';
const SECRET = 'secreto-e2e-de-la-matriz-con-mas-de-32-caracteres';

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

const ALICE = '1'; // id de dev/db/002_seed.sql

type Who = 'alice' | 'bob' | 'carol' | 'dave' | 'forged' | 'unsigned';
type Method = 'get' | 'post' | 'patch' | 'delete';

interface Case {
  name: string;
  who: Who;
  method: Method;
  path: () => string;
  body?: () => object;
  status: number;
  code?: string;
}

/** Ids que crea la preparación; los casos los leen al correr. */
const ids = {
  folder: '',
  sub: '',
  leer: '',
  renombrar: '',
  eliminar: '',
  aliceRoot: '',
  dave: '',
};

/** Usuario registrado para la corrida. */
const run = randomUUID().slice(0, 8);
const daveName = `e2e-dave-${run}`;
const folderName = `e2e-matriz-${run}`;

const file = (key: keyof typeof ids) => () => `/files/${ids[key]}`;
const folder = (key: keyof typeof ids) => () => `/folders/${ids[key]}`;
const download = (key: keyof typeof ids) => () => `/files/${ids[key]}/download`;
const contents = (key: keyof typeof ids) => () =>
  `/folders/${ids[key]}/contents`;
const shareBody =
  (type: 'file' | 'folder', key: keyof typeof ids, username = 'bob') =>
  () => ({
    resourceType: type,
    resourceId: ids[key],
    username: username === 'dave' ? daveName : username,
    permission: 'read',
  });

const CASES: Case[] = [
  // Lector: bob tiene read directo sobre leer.pdf.
  {
    name: 'lector (bob): descarga leer.pdf → 200',
    who: 'bob',
    method: 'get',
    path: download('leer'),
    status: 200,
  },
  {
    name: 'lector (bob): PATCH /files/:id → 403',
    who: 'bob',
    method: 'patch',
    path: file('leer'),
    body: () => ({ name: 'cambiado-por-bob.pdf' }),
    status: 403,
    code: 'FORBIDDEN',
  },
  {
    name: 'lector (bob): DELETE /files/:id → 403',
    who: 'bob',
    method: 'delete',
    path: file('leer'),
    status: 403,
    code: 'FORBIDDEN',
  },

  // Editor: carol tiene edit sobre la carpeta y lo hereda en lo de adentro.
  {
    name: 'editor (carol): lista el contenido de la carpeta → 200',
    who: 'carol',
    method: 'get',
    path: contents('folder'),
    status: 200,
  },
  {
    name: 'editor (carol): renombra un archivo de adentro → 200',
    who: 'carol',
    method: 'patch',
    path: file('renombrar'),
    body: () => ({ name: 'renombrado-por-carol.pdf' }),
    status: 200,
  },
  {
    name: 'editor (carol): elimina un archivo de adentro → 204',
    who: 'carol',
    method: 'delete',
    path: file('eliminar'),
    status: 204,
  },
  {
    name: 'editor (carol): renombra la carpeta → 200',
    who: 'carol',
    method: 'patch',
    path: folder('folder'),
    body: () => ({ name: `${folderName}-editada` }),
    status: 200,
  },
  {
    name: 'editor (carol): compartir un archivo de adentro → 403',
    who: 'carol',
    method: 'post',
    path: () => '/shares',
    body: shareBody('file', 'leer', 'dave'),
    status: 403,
    code: 'FORBIDDEN',
  },

  // Tercero: dave no tiene nada; todo responde como si no existiera.
  ...(
    [
      ['descarga leer.pdf', 'get', download('leer')],
      ['lista el contenido de la carpeta', 'get', contents('folder')],
      ['lista el contenido de la subcarpeta', 'get', contents('sub')],
      ['renombra leer.pdf', 'patch', file('leer')],
      ['elimina leer.pdf', 'delete', file('leer')],
      ['renombra la carpeta', 'patch', folder('folder')],
      ['elimina la carpeta', 'delete', folder('folder')],
      ['renombra la subcarpeta', 'patch', folder('sub')],
      ['elimina la subcarpeta', 'delete', folder('sub')],
    ] as const
  ).map(([action, method, path]): Case => ({
    name: `tercero (dave): ${action} → 404`,
    who: 'dave',
    method,
    path,
    body: method === 'patch' ? () => ({ name: 'de-dave.pdf' }) : undefined,
    status: 404,
    code: 'RESOURCE_NOT_FOUND',
  })),

  // «Mi unidad» de alice: no se comparte, ni siquiera ella.
  {
    name: '«Mi unidad»: alice no la puede compartir → 403 ROOT_FOLDER_LOCKED',
    who: 'alice',
    method: 'post',
    path: () => '/shares',
    body: shareBody('folder', 'aliceRoot'),
    status: 403,
    code: 'ROOT_FOLDER_LOCKED',
  },
  ...(['bob', 'carol', 'dave'] as const).map((who): Case => ({
    name: `«Mi unidad»: ${who} no puede compartir la de alice → 404`,
    who,
    method: 'post',
    path: () => '/shares',
    body: shareBody('folder', 'aliceRoot', who === 'bob' ? 'carol' : 'bob'),
    status: 404,
    code: 'RESOURCE_NOT_FOUND',
  })),
  ...(
    [
      ['lista', 'get', contents('aliceRoot')],
      ['renombra', 'patch', folder('aliceRoot')],
      ['borra', 'delete', folder('aliceRoot')],
    ] as const
  ).map(([action, method, path]): Case => ({
    name: `«Mi unidad»: dave ${action} la de alice → 404`,
    who: 'dave',
    method,
    path,
    body: method === 'patch' ? () => ({ name: 'De dave' }) : undefined,
    status: 404,
    code: 'RESOURCE_NOT_FOUND',
  })),

  // Tokens manipulados: sin volver a firmar, la firma ya no coincide.
  ...(
    [
      ['forged', 'GET /folders/root', 'get', () => '/folders/root'],
      ['forged', 'descarga leer.pdf', 'get', download('leer')],
      ['unsigned', 'GET /folders/root', 'get', () => '/folders/root'],
    ] as const
  ).map(([who, action, method, path]): Case => ({
    name:
      who === 'forged'
        ? `token de bob con sub de alice: ${action} → 401`
        : `token sin firma (alg none) con sub de alice: ${action} → 401`,
    who,
    method,
    path,
    status: 401,
    code: 'UNAUTHENTICATED',
  })),
];

/** Ids que se prueban como inyección en las rutas con :id. */
const INJECTED_IDS = [
  '1 OR 1=1',
  '1;DROP TABLE users',
  "1' OR '1'='1",
  '1--',
  '1)',
  '-1',
  '0x1',
  '1.0',
  '99999999999999999999',
];

/** q de GET /users que intentan romper el LIKE o la consulta. */
const INJECTED_QUERIES = [
  "' OR '1'='1",
  "'; DROP TABLE users; --",
  '%_%',
  'al%',
];

(enabled ? describe : describe.skip)('Matriz de permisos (e2e)', () => {
  let app: INestApplication<App>;
  let db: DataSource;
  let s3: S3Client;
  const savedEnv = { ...process.env };
  const tokens = {} as Record<Who, string>;
  const keys: string[] = [];

  const http = () => request(app.getHttpServer());
  const bucket = () => process.env.S3_BUCKET_NAME!;

  const send = (who: Who, method: Method, path: string, body?: object) => {
    const req = http()
      [method](path)
      .set('Authorization', `Bearer ${tokens[who]}`);
    return body ? req.send(body) : req;
  };

  const login = async (username: string) => {
    const res = await http()
      .post('/auth/login')
      .send({ username, password: PASSWORD })
      .expect(200);
    return (res.body as { accessToken: string }).accessToken;
  };

  /** Archivo listo de alice: la fila como la deja el worker y su objeto. */
  const insertFile = async (folderId: string, name: string) => {
    const key = `users/${ALICE}/folders/${folderId}/${run}-${name}`;
    const body = `contenido de ${name}`;
    const rows: { id: string }[] = await db.query(
      `INSERT INTO files (owner_id, folder_id, name, s3_key, size_bytes, content_type, status)
       VALUES ($1, $2, $3, $4, $5, 'application/pdf', 'ready') RETURNING id`,
      [ALICE, folderId, name, key, Buffer.byteLength(body)],
    );
    keys.push(key);
    await s3.send(
      new PutObjectCommand({ Bucket: bucket(), Key: key, Body: body }),
    );
    return rows[0].id;
  };

  const createFolder = async (name: string, parentId?: string) => {
    const res = await send('alice', 'post', '/folders', {
      name,
      parentId,
    }).expect(201);
    return (res.body as { id: string }).id;
  };

  const share = (
    type: 'file' | 'folder',
    id: string,
    username: string,
    permission: string,
  ) =>
    send('alice', 'post', '/shares', {
      resourceType: type,
      resourceId: id,
      username,
      permission,
    }).expect(201);

  /** Cambia el payload de un JWT sin volver a firmarlo. */
  const tamper = (token: string, changes: object, header?: object) => {
    const [h, p, sig] = token.split('.');
    const encode = (value: object) =>
      Buffer.from(JSON.stringify(value)).toString('base64url');
    const payload = {
      ...(JSON.parse(Buffer.from(p, 'base64url').toString()) as object),
      ...changes,
    };
    return header
      ? `${encode(header)}.${encode(payload)}.`
      : `${h}.${encode(payload)}.${sig}`;
  };

  beforeAll(async () => {
    const dotenv = parseEnv(await readFile('.env', 'utf8').catch(() => ''));
    for (const [k, v] of Object.entries({ ...DEV_ENV, ...dotenv })) {
      process.env[k] ??= v;
    }
    process.env.JWT_SECRET = SECRET;

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication({ logger: ['error'] });
    await app.init();
    db = app.get(DataSource);
    s3 = app.get(S3_CLIENT);

    const registered = await http()
      .post('/auth/register')
      .send({
        username: daveName,
        email: `${daveName}@example.com`,
        password: PASSWORD,
      })
      .expect(201);
    ids.dave = (registered.body as { id: string }).id;

    for (const who of ['alice', 'bob', 'carol'] as const) {
      tokens[who] = await login(who);
    }
    tokens.dave = await login(daveName);
    const aliceClaims = { sub: ALICE, username: 'alice' };
    tokens.forged = tamper(tokens.bob, aliceClaims);
    tokens.unsigned = tamper(tokens.bob, aliceClaims, {
      alg: 'none',
      typ: 'JWT',
    });

    const [root]: { id: string }[] = await db.query(
      'SELECT id FROM folders WHERE owner_id = $1 AND is_root',
      [ALICE],
    );
    ids.aliceRoot = root.id;

    ids.folder = await createFolder(folderName);
    ids.sub = await createFolder('subcarpeta', ids.folder);
    ids.leer = await insertFile(ids.folder, 'leer.pdf');
    ids.renombrar = await insertFile(ids.folder, 'renombrar.pdf');
    ids.eliminar = await insertFile(ids.folder, 'eliminar.pdf');

    await share('file', ids.leer, 'bob', 'read');
    await share('folder', ids.folder, 'carol', 'edit');
  });

  afterAll(async () => {
    if (db?.isInitialized) {
      if (ids.folder) {
        await db.query('DELETE FROM folders WHERE id = $1', [ids.folder]);
      }
      await db.query('DELETE FROM users WHERE username = $1', [daveName]);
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

  it.each(CASES)('$name', async ({ who, method, path, body, status, code }) => {
    const res = await send(who, method, path(), body?.());
    expect({ status: res.status, body: res.body as unknown }).toMatchObject({
      status,
      ...(code ? { body: { code } } : {}),
    });
  });

  it('lo que respondió 403 o 404 no cambió nada', async () => {
    const files: { id: string; name: string }[] = await db.query(
      'SELECT id, name FROM files WHERE folder_id = $1 ORDER BY name',
      [ids.folder],
    );
    expect(files).toEqual([
      { id: ids.leer, name: 'leer.pdf' },
      { id: ids.renombrar, name: 'renombrado-por-carol.pdf' },
    ]);
    const folders: { id: string; name: string }[] = await db.query(
      'SELECT id, name FROM folders WHERE id = ANY($1::bigint[]) ORDER BY id',
      [[ids.folder, ids.sub, ids.aliceRoot]],
    );
    expect(folders).toEqual(
      expect.arrayContaining([
        { id: ids.folder, name: `${folderName}-editada` },
        { id: ids.sub, name: 'subcarpeta' },
        { id: ids.aliceRoot, name: 'Mi unidad' },
      ]),
    );
    const shares: unknown[] = await db.query(
      'SELECT 1 FROM shares WHERE folder_id = $1 OR grantee_id = $2',
      [ids.aliceRoot, ids.dave],
    );
    expect(shares).toEqual([]);
  });

  describe('lo que ve dave', () => {
    it('GET /folders: solo lo suyo, que está vacío', async () => {
      const res = await send('dave', 'get', '/folders').expect(200);
      expect(res.body).toEqual([]);
    });

    it('GET /folders/root: su «Mi unidad», vacía y sin nada de alice', async () => {
      const res = await send('dave', 'get', '/folders/root').expect(200);
      const body = res.body as FolderContents;
      expect(body.folder).toMatchObject({
        ownerId: ids.dave,
        isRoot: true,
        owner: { id: ids.dave, username: daveName },
      });
      expect(body.folder.id).not.toBe(ids.aliceRoot);
      expect(body).toMatchObject({
        ancestors: [],
        permission: 'owner',
        folders: [],
        files: [],
      });
    });
  });

  describe('IDs adivinables', () => {
    it.each([
      ['GET /files/:id/download', (id: number) => `/files/${id}/download`],
      ['GET /folders/:id/contents', (id: number) => `/folders/${id}/contents`],
    ])('dave recorre %s con los ids 1 a 30: nunca 200', async (_, path) => {
      const seen: Record<number, number> = {};
      for (let id = 1; id <= 30; id++) {
        seen[id] = (await send('dave', 'get', path(id))).status;
      }
      expect(Object.values(seen)).not.toContain(200);
      // Tampoco 403: la respuesta no revela qué ids existen.
      expect(new Set(Object.values(seen))).toEqual(new Set([404]));
    });
  });

  describe('inyección', () => {
    const allowed = [400, 404];

    it.each([
      ['alice', 'get', '/files/:id/download'],
      ['alice', 'get', '/folders/:id/contents'],
      ['alice', 'get', '/files/:id/status'],
      ['dave', 'patch', '/files/:id'],
      ['dave', 'delete', '/files/:id'],
      ['dave', 'patch', '/folders/:id'],
      ['dave', 'delete', '/folders/:id'],
      ['dave', 'delete', '/shares/:id'],
    ] as const)(
      '%s: %s %s con cada id inyectado → 400 o 404',
      async (who, method, route) => {
        const results = await Promise.all(
          INJECTED_IDS.map(async (id) => {
            const res = await send(
              who,
              method,
              route.replace(':id', encodeURIComponent(id)),
              method === 'patch' ? { name: 'x.pdf' } : undefined,
            );
            return { id, status: res.status };
          }),
        );
        // Comparar la lista completa muestra qué id falló.
        expect(results.filter((r) => !allowed.includes(r.status))).toEqual([]);
      },
    );

    it.each(INJECTED_QUERIES)(
      'GET /users?q=%p: vacío o 400, nunca 500',
      async (q) => {
        const res = await send(
          'dave',
          'get',
          `/users?q=${encodeURIComponent(q)}`,
        );
        if (res.status === 200) {
          expect(res.body).toEqual([]);
        } else {
          expect(res.status).toBe(400);
        }
      },
    );

    it('GET /shares con resourceId inyectado: 400', async () => {
      const res = await send('alice', 'get', '/shares').query({
        resourceType: 'file',
        resourceId: '1 OR 1=1',
      });
      expect(res.status).toBe(400);
    });

    it('POST /folders con parentId inyectado: 400', async () => {
      const res = await send('dave', 'post', '/folders', {
        name: 'nueva',
        parentId: '1 OR 1=1',
      });
      expect(res.status).toBe(400);
    });

    it('un nombre con SQL se guarda tal cual, como texto', async () => {
      const name = "x'); DROP TABLE folders; --";
      const res = await send('dave', 'post', '/folders', { name }).expect(201);
      expect(res.body).toMatchObject({ name, ownerId: ids.dave });
    });

    it('las tablas siguen ahí', async () => {
      const [{ users }]: { users: number }[] = await db.query(
        'SELECT count(*)::int AS users FROM users WHERE id = ANY($1::bigint[])',
        [[ALICE, ids.dave]],
      );
      expect(users).toBe(2);
    });
  });
});
