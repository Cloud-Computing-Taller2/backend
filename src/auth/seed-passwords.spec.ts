import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compare } from 'bcryptjs';

const SEED = join(__dirname, '..', '..', 'dev', 'db', '002_seed.sql');
const DEMO_PASSWORD = 'Password123!';

/** Hashes bcrypt del INSERT INTO users del seed. */
function seedHashes(): string[] {
  const sql = readFileSync(SEED, 'utf8');
  const insert = /INSERT INTO users[\s\S]*?;/.exec(sql);
  if (!insert) throw new Error('El seed no tiene INSERT INTO users');
  return insert[0].match(/\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}/g) ?? [];
}

describe('dev/db/002_seed.sql', () => {
  const hashes = seedHashes();

  it('tiene un hash por cada uno de los 3 usuarios', () => {
    expect(hashes).toHaveLength(3);
  });

  it.each(hashes.map((h, i) => [i + 1, h]))(
    'el hash del usuario %p usa bcrypt con costo 10',
    (_n, hash) => {
      expect(hash).toMatch(/^\$2[aby]\$10\$/);
    },
  );

  it.each(hashes.map((h, i) => [i + 1, h]))(
    `el hash del usuario %p corresponde a "${DEMO_PASSWORD}"`,
    async (_n, hash) => {
      await expect(compare(DEMO_PASSWORD, hash)).resolves.toBe(true);
    },
  );
});
