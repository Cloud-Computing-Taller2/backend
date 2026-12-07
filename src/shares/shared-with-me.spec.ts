import type { DataSource } from 'typeorm';
import type { PermissionsService } from '../permissions/permissions.service';
import { SharedWithMeRow, toSharedWithMeItem } from './shared-with-me';
import { SharesRepository } from './shares.repository';
import { SharesService } from './shares.service';

const SHARED_AT = new Date('2026-12-01T10:00:00.000Z');

const fileRow = (
  overrides: Partial<SharedWithMeRow> = {},
): SharedWithMeRow => ({
  share_id: '7',
  resource_type: 'file',
  permission: 'read',
  shared_at: SHARED_AT,
  owner_id: '1',
  owner_username: 'alice',
  file_id: '10',
  file_name: 'contrato-2026.pdf',
  file_folder_id: '3',
  file_size_bytes: '204800',
  file_content_type: 'application/pdf',
  file_status: 'ready',
  folder_id: null,
  folder_name: null,
  ...overrides,
});

const folderRow = (
  overrides: Partial<SharedWithMeRow> = {},
): SharedWithMeRow => ({
  share_id: '8',
  resource_type: 'folder',
  permission: 'edit',
  shared_at: SHARED_AT,
  owner_id: '1',
  owner_username: 'alice',
  file_id: null,
  file_name: null,
  file_folder_id: null,
  file_size_bytes: null,
  file_content_type: null,
  file_status: null,
  folder_id: '2',
  folder_name: 'Fotos',
  ...overrides,
});

describe('toSharedWithMeItem', () => {
  it('archivo: { shareId, resourceType, permission, sharedAt, owner, file } sin folder', () => {
    const item = toSharedWithMeItem(fileRow());

    expect(item).toEqual({
      shareId: '7',
      resourceType: 'file',
      permission: 'read',
      sharedAt: '2026-12-01T10:00:00.000Z',
      owner: { id: '1', username: 'alice' },
      file: {
        id: '10',
        name: 'contrato-2026.pdf',
        folderId: '3',
        sizeBytes: 204800,
        contentType: 'application/pdf',
        status: 'ready',
      },
    });
    expect(item).not.toHaveProperty('folder');
  });

  it('carpeta: { ..., folder: { id, name } } sin file', () => {
    const item = toSharedWithMeItem(folderRow());

    expect(item).toEqual({
      shareId: '8',
      resourceType: 'folder',
      permission: 'edit',
      sharedAt: '2026-12-01T10:00:00.000Z',
      owner: { id: '1', username: 'alice' },
      folder: { id: '2', name: 'Fotos' },
    });
    expect(item).not.toHaveProperty('file');
  });

  it('sizeBytes llega como string (BIGINT) y sale como number', () => {
    const item = toSharedWithMeItem(fileRow({ file_size_bytes: '5368709120' }));
    expect(item.file?.sizeBytes).toBe(5368709120);
  });

  it('contentType null se mantiene en null', () => {
    const item = toSharedWithMeItem(fileRow({ file_content_type: null }));
    expect(item.file).toHaveProperty('contentType', null);
  });

  it('no expone columnas internas como owner_id, file_status o token', () => {
    const item = toSharedWithMeItem(fileRow());
    expect(Object.keys(item).sort()).toEqual([
      'file',
      'owner',
      'permission',
      'resourceType',
      'shareId',
      'sharedAt',
    ]);
    expect(Object.keys(item.owner).sort()).toEqual(['id', 'username']);
  });
});

describe('SharesRepository.listSharedWith', () => {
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

  it('hace una sola consulta, parametrizada con el grantee', async () => {
    const rows = [fileRow(), folderRow()];
    const { calls, dataSource } = fakeDataSource(rows);
    const repo = new SharesRepository(dataSource);

    await expect(repo.listSharedWith('2')).resolves.toEqual(rows);

    expect(calls).toHaveLength(1);
    expect(calls[0].params).toEqual(['2']);
    expect(calls[0].sql).toContain('$1');
    expect(calls[0].sql).not.toMatch(/grantee_id\s*=\s*'?2'?\b/);
  });
});

describe('SharesService.listSharedWithMe', () => {
  function setup(rows: SharedWithMeRow[]) {
    const lookups: string[] = [];
    const repo = {
      listSharedWith: (granteeId: string) => {
        lookups.push(granteeId);
        return Promise.resolve(rows);
      },
    };
    const service = new SharesService(
      {} as PermissionsService,
      repo as unknown as SharesRepository,
    );
    return { lookups, service };
  }

  it('pide las filas del usuario del token y las mapea en el mismo orden', async () => {
    const { lookups, service } = setup([folderRow(), fileRow()]);

    const list = await service.listSharedWithMe('3');

    expect(lookups).toEqual(['3']);
    expect(list).toEqual([
      toSharedWithMeItem(folderRow()),
      toSharedWithMeItem(fileRow()),
    ]);
  });

  it('sin shares: lista vacía', async () => {
    const { service } = setup([]);
    await expect(service.listSharedWithMe('3')).resolves.toEqual([]);
  });
});
