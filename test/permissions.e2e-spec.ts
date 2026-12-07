/**
 * Permiso efectivo con herencia por carpetas contra el Postgres real. Necesita
 * el Postgres de desarrollo con las migraciones:
 *   docker compose -f dev/docker-compose.dev.yml up -d --wait postgres
 *   AUTH_E2E=1 pnpm test:e2e -- permissions
 *
 * Cada prueba crea sus datos en una transacción que se revierte al final. El
 * servicio consulta por la misma conexión, así que ve esos datos.
 */
import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { Client } from 'pg';
import type { DataSource } from 'typeorm';
import type { ResourceType } from '../src/permissions';
import { PermissionsService } from '../src/permissions/permissions.service';

const enabled = process.env.AUTH_E2E === '1';
const DEFAULT_URL = 'postgres://drive:drive@localhost:5433/driveclone';

// Ids de dev/db/002_seed.sql.
const SEED = {
  bob: '2',
  carol: '3',
  fotos: '2', // carpeta de alice
  contrato: '1', // contrato-2026.pdf, de alice
  playa: '2', // playa.jpg, de alice, dentro de Fotos
};

const MISSING_ID = '9000000000000';

(enabled ? describe : describe.skip)('getEffectivePermission (e2e)', () => {
  let db: Client;
  let service: PermissionsService;

  beforeAll(async () => {
    const dotenv = await readFile('.env', 'utf8').catch(() => '');
    const url =
      process.env.DATABASE_URL ?? parseEnv(dotenv).DATABASE_URL ?? DEFAULT_URL;
    db = new Client({ connectionString: url });
    await db.connect();
    // DataSource mínimo que consulta dentro de la transacción de la prueba.
    const dataSource = {
      query: async (sql: string, params?: unknown[]) =>
        (await db.query<Record<string, unknown>>(sql, params)).rows,
    } as unknown as DataSource;
    service = new PermissionsService(dataSource);
  });

  afterAll(async () => {
    await db?.end();
  });

  beforeEach(async () => {
    await db.query('BEGIN');
  });

  afterEach(async () => {
    await db.query('ROLLBACK');
  });

  const perm = (userId: string, type: ResourceType, id: string) =>
    service.getEffectivePermission(userId, type, id);

  let seq = 0;
  const unique = (prefix: string) => `${prefix}-perm-e2e-${++seq}`;

  async function newUser(): Promise<string> {
    const username = unique('user');
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO users (username, email, password_hash)
       VALUES ($1, $1 || '@example.com', 'x') RETURNING id`,
      [username],
    );
    return rows[0].id;
  }

  async function newFolder(
    owner: string,
    parent: string | null = null,
  ): Promise<string> {
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO folders (owner_id, parent_id, name)
       VALUES ($1, $2, $3) RETURNING id`,
      [owner, parent, unique('carpeta')],
    );
    return rows[0].id;
  }

  async function newFile(owner: string, folder: string): Promise<string> {
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO files (owner_id, folder_id, name)
       VALUES ($1, $2, $3) RETURNING id`,
      [owner, folder, unique('archivo')],
    );
    return rows[0].id;
  }

  async function share(
    owner: string,
    grantee: string,
    target: { file: string } | { folder: string },
    permission: 'read' | 'edit',
    expiresAt: string | null = null,
  ): Promise<void> {
    await db.query(
      `INSERT INTO shares (owner_id, grantee_id, file_id, folder_id, permission, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6::timestamptz)`,
      [
        owner,
        grantee,
        'file' in target ? target.file : null,
        'folder' in target ? target.folder : null,
        permission,
        expiresAt,
      ],
    );
  }

  /** Carpeta raíz r con r/n1/n2 y un archivo dentro de n2, todo de owner. */
  async function tree(owner: string) {
    const root = await newFolder(owner);
    const n1 = await newFolder(owner, root);
    const n2 = await newFolder(owner, n1);
    const file = await newFile(owner, n2);
    return { root, n1, n2, file };
  }

  describe('dueño', () => {
    it('el dueño del archivo recibe owner', async () => {
      const ana = await newUser();
      const { file } = await tree(ana);
      await expect(perm(ana, 'file', file)).resolves.toBe('owner');
    });

    it('el dueño de la carpeta padre de un archivo ajeno recibe owner', async () => {
      const ana = await newUser();
      const beto = await newUser();
      const folder = await newFolder(ana);
      const file = await newFile(beto, folder);
      await expect(perm(ana, 'file', file)).resolves.toBe('owner');
      await expect(perm(beto, 'file', file)).resolves.toBe('owner');
    });

    it('el dueño de una carpeta ancestro de una carpeta ajena recibe owner', async () => {
      const ana = await newUser();
      const beto = await newUser();
      const root = await newFolder(ana);
      const mid = await newFolder(ana, root);
      const leaf = await newFolder(beto, mid);
      await expect(perm(ana, 'folder', leaf)).resolves.toBe('owner');
      // Ser dueño de una hija no da nada sobre el padre.
      await expect(perm(beto, 'folder', mid)).resolves.toBeNull();
    });

    it('ser dueño gana sobre un share recibido', async () => {
      const ana = await newUser();
      const beto = await newUser();
      const root = await newFolder(ana);
      const sub = await newFolder(beto, root);
      await share(ana, beto, { folder: root }, 'read');
      await expect(perm(beto, 'folder', sub)).resolves.toBe('owner');
    });
  });

  describe('herencia de shares', () => {
    it('read sobre la carpeta raíz da read en un archivo a 3 niveles', async () => {
      const ana = await newUser();
      const beto = await newUser();
      const { root, n1, n2, file } = await tree(ana);
      await share(ana, beto, { folder: root }, 'read');

      await expect(perm(beto, 'file', file)).resolves.toBe('read');
      await expect(perm(beto, 'folder', n2)).resolves.toBe('read');
      await expect(perm(beto, 'folder', n1)).resolves.toBe('read');
      await expect(perm(beto, 'folder', root)).resolves.toBe('read');
    });

    it('read en la carpeta padre + edit directo en el archivo: edit', async () => {
      const ana = await newUser();
      const beto = await newUser();
      const { n2, file } = await tree(ana);
      await share(ana, beto, { folder: n2 }, 'read');
      await share(ana, beto, { file }, 'edit');
      await expect(perm(beto, 'file', file)).resolves.toBe('edit');
    });

    it('edit en el abuelo + read en el padre: gana edit', async () => {
      const ana = await newUser();
      const beto = await newUser();
      const { n1, n2, file } = await tree(ana);
      await share(ana, beto, { folder: n1 }, 'edit');
      await share(ana, beto, { folder: n2 }, 'read');
      await expect(perm(beto, 'file', file)).resolves.toBe('edit');
      await expect(perm(beto, 'folder', n2)).resolves.toBe('edit');
    });

    it('read directo en el archivo no da nada sobre su carpeta', async () => {
      const ana = await newUser();
      const beto = await newUser();
      const { n2, file } = await tree(ana);
      await share(ana, beto, { file }, 'read');
      await expect(perm(beto, 'file', file)).resolves.toBe('read');
      await expect(perm(beto, 'folder', n2)).resolves.toBeNull();
    });

    it('los shares de otro destinatario no cuentan', async () => {
      const ana = await newUser();
      const beto = await newUser();
      const ciro = await newUser();
      const { root, file } = await tree(ana);
      await share(ana, ciro, { folder: root }, 'edit');
      await expect(perm(beto, 'file', file)).resolves.toBeNull();
    });
  });

  describe('vencimiento', () => {
    it('un share expirado no cuenta', async () => {
      const ana = await newUser();
      const beto = await newUser();
      const { root, file } = await tree(ana);
      await share(ana, beto, { folder: root }, 'edit', '2000-01-01T00:00:00Z');
      await expect(perm(beto, 'file', file)).resolves.toBeNull();
    });

    it('un edit expirado no tapa un read vigente', async () => {
      const ana = await newUser();
      const beto = await newUser();
      const { root, n2, file } = await tree(ana);
      await share(ana, beto, { file }, 'edit', '2000-01-01T00:00:00Z');
      await share(ana, beto, { folder: root }, 'read', '2999-01-01T00:00:00Z');
      await expect(perm(beto, 'file', file)).resolves.toBe('read');
      await expect(perm(beto, 'folder', n2)).resolves.toBe('read');
    });
  });

  describe('sin acceso: null', () => {
    it('un tercero sin shares', async () => {
      const ana = await newUser();
      const beto = await newUser();
      const { root, file } = await tree(ana);
      await expect(perm(beto, 'file', file)).resolves.toBeNull();
      await expect(perm(beto, 'folder', root)).resolves.toBeNull();
    });

    it('un recurso inexistente, aunque el usuario tenga otros', async () => {
      const ana = await newUser();
      await tree(ana);
      await expect(perm(ana, 'file', MISSING_ID)).resolves.toBeNull();
      await expect(perm(ana, 'folder', MISSING_ID)).resolves.toBeNull();
    });

    it('un share sobre una carpeta hermana no da acceso', async () => {
      const ana = await newUser();
      const beto = await newUser();
      const root = await newFolder(ana);
      const hermana = await newFolder(ana, root);
      const otra = await newFolder(ana, root);
      const file = await newFile(ana, otra);
      await share(ana, beto, { folder: hermana }, 'edit');

      await expect(perm(beto, 'file', file)).resolves.toBeNull();
      await expect(perm(beto, 'folder', otra)).resolves.toBeNull();
      await expect(perm(beto, 'folder', root)).resolves.toBeNull();
      await expect(perm(beto, 'folder', hermana)).resolves.toBe('edit');
    });

    it('el id de un archivo no se confunde con el de una carpeta', async () => {
      const ana = await newUser();
      const beto = await newUser();
      const folder = await newFolder(ana);
      await share(ana, beto, { folder }, 'edit');
      // Un archivo inexistente con el mismo número que la carpeta compartida.
      const { rows } = await db.query<{ exists: boolean }>(
        'SELECT EXISTS (SELECT 1 FROM files WHERE id = $1) AS exists',
        [folder],
      );
      expect(rows[0].exists).toBe(false);
      await expect(perm(beto, 'file', folder)).resolves.toBeNull();
    });
  });

  it('un ciclo en parent_id no cuelga la consulta', async () => {
    const ana = await newUser();
    const beto = await newUser();
    const ciro = await newUser();
    const a = await newFolder(ana);
    const b = await newFolder(beto, a);
    const file = await newFile(beto, b);
    await db.query('UPDATE folders SET parent_id = $1 WHERE id = $2', [b, a]);

    await expect(perm(ana, 'file', file)).resolves.toBe('owner');
    await expect(perm(ciro, 'file', file)).resolves.toBeNull();
    await expect(perm(ciro, 'folder', a)).resolves.toBeNull();
  });

  describe('datos del seed', () => {
    it('carol tiene edit sobre Fotos y sobre playa.jpg', async () => {
      await expect(perm(SEED.carol, 'folder', SEED.fotos)).resolves.toBe(
        'edit',
      );
      await expect(perm(SEED.carol, 'file', SEED.playa)).resolves.toBe('edit');
    });

    it('bob tiene read sobre contrato-2026.pdf', async () => {
      await expect(perm(SEED.bob, 'file', SEED.contrato)).resolves.toBe('read');
    });

    it('carol no tiene nada sobre contrato-2026.pdf', async () => {
      await expect(perm(SEED.carol, 'file', SEED.contrato)).resolves.toBeNull();
    });
  });
});
