/**
 * Esquema de shares tras dev/db/003_shares_grantee.sql. Necesita el Postgres
 * de desarrollo recreado con las migraciones:
 *   docker compose -f dev/docker-compose.dev.yml up -d --wait postgres
 *   AUTH_E2E=1 pnpm test:e2e -- shares-schema
 *
 * Cada prueba corre en una transacción que se revierte al final, así que no
 * deja datos en la base.
 */
import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { Client, DatabaseError } from 'pg';

const enabled = process.env.AUTH_E2E === '1';
const DEFAULT_URL = 'postgres://drive:drive@localhost:5433/driveclone';

// Ids de dev/db/002_seed.sql.
const ALICE = '1';
const BOB = '2';
const CAROL = '3';
const CONTRATO = '1'; // archivo de alice
const FOTOS = '2'; // carpeta de alice

(enabled ? describe : describe.skip)('Esquema de shares (e2e)', () => {
  let db: Client;

  beforeAll(async () => {
    const dotenv = await readFile('.env', 'utf8').catch(() => '');
    const url =
      process.env.DATABASE_URL ?? parseEnv(dotenv).DATABASE_URL ?? DEFAULT_URL;
    db = new Client({ connectionString: url });
    await db.connect();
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

  /** Ejecuta la consulta y devuelve el error de Postgres que produce. */
  async function failure(sql: string, params: unknown[]) {
    try {
      await db.query(sql, params);
    } catch (err) {
      if (err instanceof DatabaseError) return err;
      throw err;
    }
    throw new Error('La consulta debía fallar y no falló');
  }

  const insertShare = (
    owner: string,
    grantee: string | null,
    target: { file?: string; folder?: string },
    token: string | null = null,
  ) =>
    db.query(
      `INSERT INTO shares (owner_id, grantee_id, file_id, folder_id, permission, token)
       VALUES ($1, $2, $3, $4, 'read', $5)`,
      [owner, grantee, target.file ?? null, target.folder ?? null, token],
    );

  async function newUser(username: string): Promise<string> {
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO users (username, email, password_hash)
       VALUES ($1, $1 || '@example.com', 'x') RETURNING id`,
      [username],
    );
    return rows[0].id;
  }

  it('acepta un share interno sin token', async () => {
    await insertShare(ALICE, CAROL, { file: CONTRATO });
    const { rows } = await db.query<{ token: string | null }>(
      'SELECT token FROM shares WHERE grantee_id = $1 AND file_id = $2',
      [CAROL, CONTRATO],
    );
    expect(rows).toEqual([{ token: null }]);
  });

  it('rechaza un share sin destinatario', async () => {
    const err = await failure(
      `INSERT INTO shares (owner_id, file_id, permission, token)
       VALUES ($1, $2, 'read', 'sin-destinatario')`,
      [ALICE, CONTRATO],
    );
    expect(err.code).toBe('23502'); // not_null_violation
    expect(err.column).toBe('grantee_id');
  });

  it('rechaza compartir consigo mismo', async () => {
    const err = await failure(
      `INSERT INTO shares (owner_id, grantee_id, file_id, permission)
       VALUES ($1, $1, $2, 'read')`,
      [ALICE, CONTRATO],
    );
    expect(err.code).toBe('23514'); // check_violation
    expect(err.constraint).toBe('shares_grantee_not_owner');
  });

  it('rechaza compartir el mismo archivo dos veces al mismo usuario', async () => {
    await insertShare(ALICE, CAROL, { file: CONTRATO });
    const err = await failure(
      `INSERT INTO shares (owner_id, grantee_id, file_id, permission)
       VALUES ($1, $2, $3, 'edit')`,
      [ALICE, CAROL, CONTRATO],
    );
    expect(err.code).toBe('23505'); // unique_violation
    expect(err.constraint).toBe('shares_grantee_file_uidx');
  });

  it('rechaza compartir la misma carpeta dos veces al mismo usuario', async () => {
    await insertShare(ALICE, BOB, { folder: FOTOS });
    const err = await failure(
      `INSERT INTO shares (owner_id, grantee_id, folder_id, permission)
       VALUES ($1, $2, $3, 'edit')`,
      [ALICE, BOB, FOTOS],
    );
    expect(err.code).toBe('23505');
    expect(err.constraint).toBe('shares_grantee_folder_uidx');
  });

  it('rechaza un share con archivo y carpeta a la vez', async () => {
    const err = await failure(
      `INSERT INTO shares (owner_id, grantee_id, file_id, folder_id, permission)
       VALUES ($1, $2, $3, $4, 'read')`,
      [ALICE, CAROL, CONTRATO, FOTOS],
    );
    expect(err.code).toBe('23514');
    expect(err.constraint).toBe('shares_exactly_one_target');
  });

  it('los 4 shares del seed tienen destinatario y no expiran', async () => {
    const { rows } = await db.query<{
      token: string;
      grantee: string;
      permission: string;
      expires_at: Date | null;
    }>(
      `SELECT s.token, u.username AS grantee, s.permission, s.expires_at
         FROM shares s
         LEFT JOIN users u ON u.id = s.grantee_id
        WHERE s.token LIKE 'share-%'
        ORDER BY s.token`,
    );
    expect(rows).toEqual([
      {
        token: 'share-alice-contrato',
        grantee: 'bob',
        permission: 'read',
        expires_at: null,
      },
      {
        token: 'share-alice-fotos',
        grantee: 'carol',
        permission: 'edit',
        expires_at: null,
      },
      {
        token: 'share-bob-arquitectura',
        grantee: 'alice',
        permission: 'read',
        expires_at: null,
      },
      {
        token: 'share-carol-notas',
        grantee: 'bob',
        permission: 'read',
        expires_at: null,
      },
    ]);
  });

  it('borrar un usuario borra los shares que recibió', async () => {
    const dave = await newUser('dave-shares-e2e');
    await insertShare(ALICE, dave, { file: CONTRATO });
    await insertShare(ALICE, dave, { folder: FOTOS });

    await db.query('DELETE FROM users WHERE id = $1', [dave]);

    const { rows } = await db.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM shares WHERE grantee_id = $1',
      [dave],
    );
    expect(rows[0].n).toBe(0);
    // Los shares del seed siguen ahí.
    const seed = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM shares WHERE token LIKE 'share-%'`,
    );
    expect(seed.rows[0].n).toBe(4);
  });

  it('tiene índices únicos parciales y un índice por destinatario', async () => {
    const { rows } = await db.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes
        WHERE tablename = 'shares' AND indexname LIKE 'shares_grantee%'
        ORDER BY indexname`,
    );
    const defs = Object.fromEntries(rows.map((r) => [r.indexname, r.indexdef]));
    expect(Object.keys(defs)).toEqual([
      'shares_grantee_file_uidx',
      'shares_grantee_folder_uidx',
      'shares_grantee_idx',
    ]);
    expect(defs.shares_grantee_file_uidx).toMatch(
      /UNIQUE INDEX .* \(grantee_id, file_id\) WHERE \(file_id IS NOT NULL\)/,
    );
    expect(defs.shares_grantee_folder_uidx).toMatch(
      /UNIQUE INDEX .* \(grantee_id, folder_id\) WHERE \(folder_id IS NOT NULL\)/,
    );
    expect(defs.shares_grantee_idx).toMatch(/INDEX .* \(grantee_id\)$/);
  });
});
