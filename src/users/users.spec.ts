import { HttpException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import {
  escapeLike,
  normalizeUserQuery,
  type UserSummary,
} from './users-policy';
import { UsersRepository } from './users.repository';
import { UsersService } from './users.service';

/** Ejecuta fn y devuelve la HttpException que lanza. */
function thrown(fn: () => unknown): HttpException {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(HttpException);
    return err as HttpException;
  }
  throw new Error('No lanzó ningún error');
}

function expectInvalidQuery(raw: unknown): void {
  const err = thrown(() => normalizeUserQuery(raw));
  expect(err.getStatus()).toBe(400);
  expect(err.getResponse()).toMatchObject({ code: 'INVALID_QUERY' });
}

/**
 * LIKE de Postgres con ESCAPE '\': % es cualquier secuencia, _ un carácter
 * y \x es x literal. Sirve para comprobar qué encuentra un patrón.
 */
function likeMatches(pattern: string, text: string): boolean {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '\\') {
      i++;
      re += (pattern[i] ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    } else if (c === '%') {
      re += '[\\s\\S]*';
    } else if (c === '_') {
      re += '[\\s\\S]';
    } else {
      re += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${re}$`).test(text);
}

/** Patrón que arma la consulta: el prefijo escapado seguido de %. */
const prefixPattern = (q: string) => `${escapeLike(q)}%`;

describe('normalizeUserQuery', () => {
  it('quita espacios y pasa a minúsculas', () => {
    expect(normalizeUserQuery('  Bo  ')).toBe('bo');
    expect(normalizeUserQuery('ALICE')).toBe('alice');
  });

  it('acepta 2 y 30 caracteres', () => {
    expect(normalizeUserQuery('al')).toBe('al');
    expect(normalizeUserQuery('a'.repeat(30))).toBe('a'.repeat(30));
  });

  it('mide el largo después del trim', () => {
    expectInvalidQuery('  a  ');
    expect(normalizeUserQuery(`  ${'b'.repeat(30)}  `)).toBe('b'.repeat(30));
  });

  it('menos de 2 caracteres: 400 INVALID_QUERY', () => {
    expectInvalidQuery('');
    expectInvalidQuery('   ');
    expectInvalidQuery('a');
    expectInvalidQuery('%');
  });

  it('más de 30 caracteres: 400 INVALID_QUERY', () => {
    expectInvalidQuery('a'.repeat(31));
  });

  it('sin q o con q que no es string: 400 INVALID_QUERY', () => {
    expectInvalidQuery(undefined);
    expectInvalidQuery(null);
    expectInvalidQuery(42);
    expectInvalidQuery(['bo', 'al']);
    expectInvalidQuery({ q: 'bo' });
  });
});

describe('escapeLike', () => {
  it('deja igual un texto sin comodines', () => {
    expect(escapeLike('bob')).toBe('bob');
    expect(escapeLike('a.b-c')).toBe('a.b-c');
  });

  it('escapa %, _ y \\ con \\', () => {
    expect(escapeLike('a%')).toBe('a\\%');
    expect(escapeLike('a_')).toBe('a\\_');
    expect(escapeLike('a\\')).toBe('a\\\\');
    expect(escapeLike('%_\\%')).toBe('\\%\\_\\\\\\%');
  });

  it('"a%" busca literalmente "a%"', () => {
    const pattern = prefixPattern('a%');
    expect(likeMatches(pattern, 'a%')).toBe(true);
    expect(likeMatches(pattern, 'a%b')).toBe(true);
    expect(likeMatches(pattern, 'a')).toBe(false);
    expect(likeMatches(pattern, 'ab')).toBe(false);
    expect(likeMatches(pattern, 'alice')).toBe(false);
  });

  it('"a_" no hace match con cualquier segundo carácter', () => {
    const pattern = prefixPattern('a_');
    expect(likeMatches(pattern, 'a_b')).toBe(true);
    expect(likeMatches(pattern, 'al')).toBe(false);
    expect(likeMatches(pattern, 'a-b')).toBe(false);
  });

  it('"%%" y "__" no encuentran a todos', () => {
    for (const q of ['%%', '__']) {
      const pattern = prefixPattern(q);
      for (const name of ['alice', 'bob', 'carol']) {
        expect(likeMatches(pattern, name)).toBe(false);
      }
    }
  });

  it('una \\ final no escapa el % que agrega la consulta', () => {
    const pattern = prefixPattern('a\\');
    expect(likeMatches(pattern, 'a\\b')).toBe(true);
    expect(likeMatches(pattern, 'a%')).toBe(false);
  });
});

describe('UsersRepository.searchByPrefix', () => {
  /** DataSource falso que anota cada consulta y devuelve filas fijas. */
  function fakeDataSource(rows: unknown[]) {
    const calls: { sql: string; params: unknown[] }[] = [];
    const dataSource = {
      query: (sql: string, params: unknown[] = []) => {
        calls.push({ sql, params });
        return Promise.resolve(rows);
      },
    };
    return { calls, dataSource: dataSource as unknown as DataSource };
  }

  it('una sola consulta parametrizada con el prefijo escapado y el id a excluir', async () => {
    const { calls, dataSource } = fakeDataSource([]);
    const repo = new UsersRepository(dataSource);

    await repo.searchByPrefix('a%', '1');

    expect(calls).toHaveLength(1);
    expect(calls[0].params).toEqual(['a\\%', '1']);
    const sql = calls[0].sql.replace(/\s+/g, ' ');
    expect(sql).toMatch(/username LIKE \$1 \|\| '%'/);
    expect(sql).toMatch(/ESCAPE '\\'/);
    expect(sql).toMatch(/id <> \$2/);
    expect(sql).toMatch(/ORDER BY username\b/);
    expect(sql).toMatch(/LIMIT 10\b/);
    expect(sql).not.toContain('a%');
  });

  it('no selecciona email ni password_hash', async () => {
    const { calls, dataSource } = fakeDataSource([]);
    await new UsersRepository(dataSource).searchByPrefix('bo', '1');

    expect(calls[0].sql).not.toMatch(/email|password_hash|\*/);
  });

  it('devuelve solo { id, username } de cada fila', async () => {
    const { dataSource } = fakeDataSource([
      {
        id: '2',
        username: 'bob',
        email: 'bob@example.com',
        password_hash: 'x',
      },
    ]);

    const list = await new UsersRepository(dataSource).searchByPrefix(
      'bo',
      '1',
    );

    expect(list).toEqual([{ id: '2', username: 'bob' }]);
    expect(Object.keys(list[0]).sort()).toEqual(['id', 'username']);
  });
});

describe('UsersService.search', () => {
  function setup(result: UserSummary[] = []) {
    const lookups: { prefix: string; excludeId: string }[] = [];
    const repo = {
      searchByPrefix: (prefix: string, excludeId: string) => {
        lookups.push({ prefix, excludeId });
        return Promise.resolve(result);
      },
    };
    const service = new UsersService(repo as unknown as UsersRepository);
    return { lookups, service };
  }

  it('normaliza q y excluye al usuario que consulta', async () => {
    const bob = { id: '2', username: 'bob' };
    const { lookups, service } = setup([bob]);

    await expect(service.search('1', '  BO ')).resolves.toEqual([bob]);
    expect(lookups).toEqual([{ prefix: 'bo', excludeId: '1' }]);
  });

  it('q inválido: 400 INVALID_QUERY sin consultar la base', async () => {
    const { lookups, service } = setup();

    for (const q of [undefined, 'a', 'a'.repeat(31), ['bo', 'al']]) {
      const err: unknown = await service
        .search('1', q)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(HttpException);
      expect((err as HttpException).getStatus()).toBe(400);
      expect((err as HttpException).getResponse()).toMatchObject({
        code: 'INVALID_QUERY',
      });
    }
    expect(lookups).toEqual([]);
  });

  it('pasa el prefijo sin escapar: escapar es tarea del repositorio', async () => {
    const { lookups, service } = setup();
    await service.search('1', 'a%');
    expect(lookups).toEqual([{ prefix: 'a%', excludeId: '1' }]);
  });
});
