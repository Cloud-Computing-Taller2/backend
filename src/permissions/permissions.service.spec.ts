import type { DataSource } from 'typeorm';
import type { EffectivePermission, ResourceType } from './permission.types';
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

// La lógica de herencia se prueba contra Postgres en
// test/permissions.e2e-spec.ts; aquí solo el contrato con la base.
describe('PermissionsService.getEffectivePermission', () => {
  it.each(['file', 'folder'] as ResourceType[])(
    '%s: una sola consulta recursiva con usuario, tipo e id como parámetros',
    async (type) => {
      const { service, query } = serviceWith([{ permission: 'read' }]);

      await service.getEffectivePermission('7', type, '10');

      expect(query).toHaveBeenCalledTimes(1);
      const [sql, params] = query.mock.calls[0];
      expect(sql).toMatch(/WITH\s+RECURSIVE/i);
      expect(sql).toMatch(/parent_id/);
      expect(sql).toMatch(/\bFROM\s+shares\b/i);
      expect(params).toEqual(['7', type, '10']);
      // Los valores van como parámetros, nunca dentro del SQL.
      expect(sql).not.toMatch(/\b(7|10)\b/);
    },
  );

  it.each<[unknown[], EffectivePermission]>([
    [[{ permission: 'owner' }], 'owner'],
    [[{ permission: 'edit' }], 'edit'],
    [[{ permission: 'read' }], 'read'],
    [[{ permission: null }], null],
    [[], null],
  ])('filas %j → %p', async (rows, expected) => {
    const { service } = serviceWith(rows);
    await expect(
      service.getEffectivePermission('1', 'file', '10'),
    ).resolves.toBe(expected);
  });

  it('un valor desconocido desde la base no da permiso', async () => {
    const { service } = serviceWith([{ permission: 'admin' }]);
    await expect(
      service.getEffectivePermission('1', 'file', '10'),
    ).resolves.toBeNull();
  });

  it.each(['1 OR 1=1', 'abc', '0', ''])(
    'id inválido (%p): null sin consultar la base',
    async (id) => {
      const { service, query } = serviceWith([{ permission: 'owner' }]);
      await expect(
        service.getEffectivePermission('1', 'file', id),
      ).resolves.toBeNull();
      await expect(
        service.getEffectivePermission(id, 'file', '10'),
      ).resolves.toBeNull();
      expect(query).not.toHaveBeenCalled();
    },
  );

  it('tipo de recurso desconocido: error, sin consultar la base', async () => {
    const { service, query } = serviceWith([{ permission: 'owner' }]);
    await expect(
      service.getEffectivePermission('1', 'users' as ResourceType, '10'),
    ).rejects.toThrow();
    expect(query).not.toHaveBeenCalled();
  });
});
