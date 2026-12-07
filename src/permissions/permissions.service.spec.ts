import type { DataSource } from 'typeorm';
import type { ResourceType } from './permission.types';
import { PermissionsService } from './permissions.service';

type QueryFn = (sql: string, params?: unknown[]) => Promise<unknown[]>;

function serviceWith(rows: unknown[]): {
  service: PermissionsService;
  query: jest.MockedFunction<QueryFn>;
} {
  const query = jest.fn<Promise<unknown[]>, [string, unknown[]?]>(() =>
    Promise.resolve(rows),
  );
  const dataSource = { query } as unknown as DataSource;
  return { service: new PermissionsService(dataSource), query };
}

describe('PermissionsService.getEffectivePermission (solo dueño)', () => {
  it.each([
    ['file', 'files'],
    ['folder', 'folders'],
  ] as [ResourceType, string][])(
    '%s del usuario: "owner", consultando owner_id en %s con parámetros',
    async (type, table) => {
      const { service, query } = serviceWith([{ owner_id: '1' }]);

      await expect(
        service.getEffectivePermission('1', type, '10'),
      ).resolves.toBe('owner');

      expect(query).toHaveBeenCalledTimes(1);
      const [sql, params] = query.mock.calls[0];
      expect(sql).toMatch(new RegExp(`\\bFROM\\s+${table}\\b`, 'i'));
      expect(sql).toMatch(/owner_id/);
      expect(sql).toMatch(/\$1/);
      expect(params).toEqual(expect.arrayContaining(['10']));
      // Los valores van como parámetros, nunca dentro del SQL.
      expect(sql).not.toMatch(/\b10\b/);
    },
  );

  it('recurso de otro usuario o inexistente: null', async () => {
    const { service } = serviceWith([]);
    await expect(
      service.getEffectivePermission('2', 'file', '10'),
    ).resolves.toBeNull();
    await expect(
      service.getEffectivePermission('2', 'folder', '10'),
    ).resolves.toBeNull();
  });

  it.each(['1 OR 1=1', 'abc', '0', ''])(
    'id inválido (%p): null sin consultar la base',
    async (id) => {
      const { service, query } = serviceWith([{ owner_id: '1' }]);
      await expect(
        service.getEffectivePermission('1', 'file', id),
      ).resolves.toBeNull();
      expect(query).not.toHaveBeenCalled();
    },
  );

  it('tipo de recurso desconocido: error, sin consultar la base', async () => {
    const { service, query } = serviceWith([{ owner_id: '1' }]);
    await expect(
      service.getEffectivePermission('1', 'users' as ResourceType, '10'),
    ).rejects.toThrow();
    expect(query).not.toHaveBeenCalled();
  });
});
