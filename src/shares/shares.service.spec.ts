import { HttpException } from '@nestjs/common';
import type {
  EffectivePermission,
  ResourceType,
} from '../permissions/permission.types';
import type { PermissionsService } from '../permissions/permissions.service';
import type {
  ShareRef,
  ShareRow,
  ShareUser,
  SharesRepository,
  UpsertShareInput,
  UpsertShareResult,
} from './shares.repository';
import { SharesService } from './shares.service';

/** PermissionsService falso: permisos fijos por "usuario:tipo:id". */
class FakePermissions {
  constructor(private readonly grants: Record<string, EffectivePermission>) {}

  getEffectivePermission(
    userId: string,
    type: ResourceType,
    id: string,
  ): Promise<EffectivePermission> {
    return Promise.resolve(this.grants[`${userId}:${type}:${id}`] ?? null);
  }
}

const CREATED_AT = new Date('2026-12-01T10:00:00.000Z');

/** Repositorio en memoria que imita los índices únicos parciales de shares. */
class FakeShares {
  rows: ShareRow[] = [];
  upserts: UpsertShareInput[] = [];
  userLookups: string[] = [];
  private nextId = 100;

  constructor(
    private readonly users: ShareUser[],
    /** Dueño de cada recurso, por "tipo:id". */
    private readonly owners: Record<string, string>,
  ) {}

  findUserByUsername(username: string): Promise<ShareUser | null> {
    this.userLookups.push(username);
    const user = this.users.find((u) => u.username === username);
    return Promise.resolve(user ? { ...user } : null);
  }

  /** Carpetas que son «Mi unidad». */
  rootFolders = new Set<string>();

  isRootFolder(id: string): Promise<boolean> {
    return Promise.resolve(this.rootFolders.has(id));
  }

  findResourceOwner(type: ResourceType, id: string): Promise<string | null> {
    return Promise.resolve(this.owners[`${type}:${id}`] ?? null);
  }

  upsert(input: UpsertShareInput): Promise<UpsertShareResult> {
    this.upserts.push(input);
    const existing = this.rows.find(
      (r) =>
        r.granteeId === input.granteeId &&
        r.resourceType === input.resourceType &&
        r.resourceId === input.resourceId,
    );
    if (existing) {
      existing.permission = input.permission;
      return Promise.resolve({
        id: existing.id,
        createdAt: existing.createdAt,
        created: false,
      });
    }
    const grantee = this.users.find((u) => u.id === input.granteeId);
    const row: ShareRow = {
      ...input,
      id: String(this.nextId++),
      granteeUsername: grantee?.username ?? '?',
      createdAt: CREATED_AT,
    };
    this.rows.push(row);
    return Promise.resolve({
      id: row.id,
      createdAt: row.createdAt,
      created: true,
    });
  }

  listByResource(type: ResourceType, id: string): Promise<ShareRow[]> {
    return Promise.resolve(
      this.rows
        .filter((r) => r.resourceType === type && r.resourceId === id)
        .map((r) => ({ ...r })),
    );
  }

  findById(id: string): Promise<ShareRef | null> {
    const row = this.rows.find((r) => r.id === id);
    return Promise.resolve(
      row
        ? {
            id: row.id,
            ownerId: row.ownerId,
            granteeId: row.granteeId,
            resourceType: row.resourceType,
            resourceId: row.resourceId,
          }
        : null,
    );
  }

  deleteById(id: string): Promise<void> {
    this.rows = this.rows.filter((r) => r.id !== id);
    return Promise.resolve();
  }
}

const USERS: ShareUser[] = [
  { id: '1', username: 'alice' },
  { id: '2', username: 'bob' },
  { id: '3', username: 'carol' },
  { id: '4', username: 'dave' },
];

// alice (1) es dueña del archivo 10 y de la carpeta 20. El archivo 30 es de
// dave (4) pero está dentro de una carpeta de alice, así que ella también es
// owner. bob (2) puede leer el archivo 10 y carol (3) editarlo.
const OWNERS: Record<string, string> = {
  'file:10': '1',
  'folder:20': '1',
  'file:30': '4',
};

const GRANTS: Record<string, EffectivePermission> = {
  '1:file:10': 'owner',
  '1:folder:20': 'owner',
  '1:file:30': 'owner',
  '4:file:30': 'owner',
  '2:file:10': 'read',
  '3:file:10': 'edit',
};

async function expectApiError(
  promise: Promise<unknown>,
  status: number,
  code: string,
): Promise<HttpException> {
  const err: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(HttpException);
  expect((err as HttpException).getStatus()).toBe(status);
  expect((err as HttpException).getResponse()).toEqual({
    code,
    message: expect.any(String) as string,
  });
  return err as HttpException;
}

function setup() {
  const repo = new FakeShares(USERS, OWNERS);
  const service = new SharesService(
    new FakePermissions(GRANTS) as unknown as PermissionsService,
    repo as unknown as SharesRepository,
  );
  return { repo, service };
}

const shareBody = (overrides: Record<string, unknown> = {}) => ({
  resourceType: 'file',
  resourceId: '10',
  username: 'bob',
  permission: 'read',
  ...overrides,
});

describe('SharesService.create', () => {
  it('el dueño comparte: created y { id, resourceType, resourceId, permission, grantee, createdAt }', async () => {
    const { repo, service } = setup();

    const result = await service.create('1', shareBody({ username: ' BoB ' }));

    expect(result).toEqual({
      created: true,
      share: {
        id: '100',
        resourceType: 'file',
        resourceId: '10',
        permission: 'read',
        grantee: { id: '2', username: 'bob' },
        createdAt: CREATED_AT.toISOString(),
      },
    });
    expect(repo.userLookups).toEqual(['bob']);
    expect(repo.upserts).toEqual([
      {
        ownerId: '1',
        granteeId: '2',
        resourceType: 'file',
        resourceId: '10',
        permission: 'read',
      },
    ]);
  });

  it('comparte una carpeta', async () => {
    const { service } = setup();
    const { share, created } = await service.create(
      '1',
      shareBody({
        resourceType: 'folder',
        resourceId: '20',
        username: 'carol',
        permission: 'edit',
      }),
    );
    expect(created).toBe(true);
    expect(share).toMatchObject({
      resourceType: 'folder',
      resourceId: '20',
      permission: 'edit',
      grantee: { id: '3', username: 'carol' },
    });
  });

  it('compartir de nuevo con el mismo usuario actualiza el permiso (upsert)', async () => {
    const { repo, service } = setup();
    const first = await service.create('1', shareBody());

    const second = await service.create('1', shareBody({ permission: 'edit' }));

    expect(second.created).toBe(false);
    expect(second.share).toEqual({ ...first.share, permission: 'edit' });
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0].permission).toBe('edit');
  });

  it('«Mi unidad» no se comparte: 403 ROOT_FOLDER_LOCKED', async () => {
    const { repo, service } = setup();
    repo.rootFolders.add('20');
    await expectApiError(
      service.create(
        '1',
        shareBody({ resourceType: 'folder', resourceId: '20' }),
      ),
      403,
      'ROOT_FOLDER_LOCKED',
    );
    expect(repo.upserts).toEqual([]);
  });

  it('el mismo recurso con otro usuario es otro share', async () => {
    const { repo, service } = setup();
    await service.create('1', shareBody());
    const other = await service.create('1', shareBody({ username: 'dave' }));
    expect(other.created).toBe(true);
    expect(repo.rows).toHaveLength(2);
  });

  it('el owner_id del share es el dueño del recurso, no quien comparte', async () => {
    const { repo, service } = setup();
    // alice es owner del archivo 30 por la carpeta, pero el archivo es de dave.
    await service.create('1', shareBody({ resourceId: '30', username: 'bob' }));
    expect(repo.upserts[0]).toMatchObject({ ownerId: '4', granteeId: '2' });
  });

  describe('sin permiso de dueño', () => {
    it('sin ningún permiso: 404 RESOURCE_NOT_FOUND', async () => {
      const { repo, service } = setup();
      await expectApiError(
        service.create('4', shareBody({ username: 'carol' })),
        404,
        'RESOURCE_NOT_FOUND',
      );
      expect(repo.upserts).toEqual([]);
    });

    it('recurso inexistente: la misma respuesta que uno ajeno', async () => {
      const { service } = setup();
      const foreign = await expectApiError(
        service.create('4', shareBody({ username: 'carol' })),
        404,
        'RESOURCE_NOT_FOUND',
      );
      const missing = await expectApiError(
        service.create(
          '4',
          shareBody({ resourceId: '999', username: 'carol' }),
        ),
        404,
        'RESOURCE_NOT_FOUND',
      );
      expect(missing.getResponse()).toEqual(foreign.getResponse());
    });

    it('con read: 403 FORBIDDEN', async () => {
      const { repo, service } = setup();
      await expectApiError(
        service.create('2', shareBody({ username: 'carol' })),
        403,
        'FORBIDDEN',
      );
      expect(repo.upserts).toEqual([]);
    });

    it('con edit no puede volver a compartir: 403 FORBIDDEN', async () => {
      const { repo, service } = setup();
      await expectApiError(
        service.create(
          '3',
          shareBody({ username: 'dave', permission: 'read' }),
        ),
        403,
        'FORBIDDEN',
      );
      expect(repo.upserts).toEqual([]);
    });

    it('el permiso se revisa antes de buscar al usuario (no revela usernames)', async () => {
      const { repo, service } = setup();
      await expectApiError(
        service.create('4', shareBody({ username: 'nadie' })),
        404,
        'RESOURCE_NOT_FOUND',
      );
      await expectApiError(
        service.create('2', shareBody({ username: 'nadie' })),
        403,
        'FORBIDDEN',
      );
      expect(repo.userLookups).toEqual([]);
    });
  });

  describe('destinatario', () => {
    it('username inexistente: 404 USER_NOT_FOUND', async () => {
      const { repo, service } = setup();
      await expectApiError(
        service.create('1', shareBody({ username: 'nadie' })),
        404,
        'USER_NOT_FOUND',
      );
      expect(repo.upserts).toEqual([]);
    });

    it('consigo mismo, aunque cambie mayúsculas y espacios: 400 CANNOT_SHARE_WITH_SELF', async () => {
      const { repo, service } = setup();
      await expectApiError(
        service.create('1', shareBody({ username: ' ALICE ' })),
        400,
        'CANNOT_SHARE_WITH_SELF',
      );
      expect(repo.upserts).toEqual([]);
    });

    it('con el dueño del recurso (owner por carpeta ancestro): 400 CANNOT_SHARE_WITH_OWNER', async () => {
      const { repo, service } = setup();
      await expectApiError(
        service.create('1', shareBody({ resourceId: '30', username: 'dave' })),
        400,
        'CANNOT_SHARE_WITH_OWNER',
      );
      expect(repo.upserts).toEqual([]);
    });
  });

  it('body inválido: 400 antes de consultar permisos o usuarios', async () => {
    const { repo, service } = setup();
    await expectApiError(
      service.create('1', shareBody({ permission: 'owner' })),
      400,
      'VALIDATION_ERROR',
    );
    await expectApiError(
      service.create('1', shareBody({ resourceId: '1 OR 1=1' })),
      400,
      'INVALID_ID',
    );
    expect(repo.userLookups).toEqual([]);
    expect(repo.upserts).toEqual([]);
  });
});

describe('SharesService.list', () => {
  async function withShares() {
    const ctx = setup();
    await ctx.service.create('1', shareBody());
    await ctx.service.create(
      '1',
      shareBody({ username: 'carol', permission: 'edit' }),
    );
    await ctx.service.create(
      '1',
      shareBody({ resourceType: 'folder', resourceId: '20', username: 'bob' }),
    );
    return ctx;
  }

  it('el dueño ve quién tiene acceso a ese recurso y solo a ese', async () => {
    const { service } = await withShares();
    const list = await service.list('1', {
      resourceType: 'file',
      resourceId: '10',
    });
    expect(list).toEqual([
      {
        id: '100',
        resourceType: 'file',
        resourceId: '10',
        permission: 'read',
        grantee: { id: '2', username: 'bob' },
        createdAt: CREATED_AT.toISOString(),
      },
      {
        id: '101',
        resourceType: 'file',
        resourceId: '10',
        permission: 'edit',
        grantee: { id: '3', username: 'carol' },
        createdAt: CREATED_AT.toISOString(),
      },
    ]);
  });

  it('sin shares: lista vacía', async () => {
    const { service } = setup();
    await expect(
      service.list('1', { resourceType: 'folder', resourceId: '20' }),
    ).resolves.toEqual([]);
  });

  it('con read o edit: 403 FORBIDDEN', async () => {
    const { service } = await withShares();
    const query = { resourceType: 'file', resourceId: '10' };
    await expectApiError(service.list('2', query), 403, 'FORBIDDEN');
    await expectApiError(service.list('3', query), 403, 'FORBIDDEN');
  });

  it('sin permiso o recurso inexistente: 404 RESOURCE_NOT_FOUND', async () => {
    const { service } = await withShares();
    await expectApiError(
      service.list('4', { resourceType: 'file', resourceId: '10' }),
      404,
      'RESOURCE_NOT_FOUND',
    );
    await expectApiError(
      service.list('1', { resourceType: 'file', resourceId: '999' }),
      404,
      'RESOURCE_NOT_FOUND',
    );
  });

  it('query inválida: 400', async () => {
    const { service } = setup();
    await expectApiError(
      service.list('1', { resourceType: 'files', resourceId: '10' }),
      400,
      'VALIDATION_ERROR',
    );
    await expectApiError(
      service.list('1', { resourceType: 'file' }),
      400,
      'INVALID_ID',
    );
  });
});

describe('SharesService.remove', () => {
  async function withShare() {
    const ctx = setup();
    const { share } = await ctx.service.create('1', shareBody());
    // alice comparte el archivo 30 (de dave) con bob: owner_id = dave.
    const { share: daves } = await ctx.service.create(
      '1',
      shareBody({ resourceId: '30', username: 'bob' }),
    );
    return { ...ctx, shareId: share.id, davesShareId: daves.id };
  }

  it('el dueño del share lo borra', async () => {
    const { repo, service, shareId } = await withShare();
    await expect(service.remove('1', shareId)).resolves.toBeUndefined();
    expect(repo.rows.map((r) => r.id)).not.toContain(shareId);
  });

  it('el destinatario lo quita de "compartidos conmigo"', async () => {
    const { repo, service, shareId } = await withShare();
    await expect(service.remove('2', shareId)).resolves.toBeUndefined();
    expect(repo.rows.map((r) => r.id)).not.toContain(shareId);
  });

  it('cualquier otro usuario: 404 SHARE_NOT_FOUND y el share sigue', async () => {
    const { repo, service, shareId } = await withShare();
    await expectApiError(service.remove('3', shareId), 404, 'SHARE_NOT_FOUND');
    await expectApiError(service.remove('4', shareId), 404, 'SHARE_NOT_FOUND');
    expect(repo.rows.map((r) => r.id)).toContain(shareId);
  });

  it('quien es owner por una carpeta ancestro también lo borra', async () => {
    const { repo, service, davesShareId } = await withShare();
    expect(repo.rows.find((r) => r.id === davesShareId)?.ownerId).toBe('4');
    await expect(service.remove('1', davesShareId)).resolves.toBeUndefined();
    expect(repo.rows.map((r) => r.id)).not.toContain(davesShareId);
  });

  it('el dueño directo del recurso sigue pudiendo borrarlo', async () => {
    const { repo, service, davesShareId } = await withShare();
    await expect(service.remove('4', davesShareId)).resolves.toBeUndefined();
    expect(repo.rows.map((r) => r.id)).not.toContain(davesShareId);
  });

  it('con edit sobre el recurso no alcanza: 404 SHARE_NOT_FOUND', async () => {
    const { repo, service, shareId } = await withShare();
    // carol (3) tiene edit sobre el archivo 10.
    await expectApiError(service.remove('3', shareId), 404, 'SHARE_NOT_FOUND');
    expect(repo.rows.map((r) => r.id)).toContain(shareId);
  });

  it('share inexistente: la misma respuesta que uno ajeno', async () => {
    const { service, shareId } = await withShare();
    const foreign = await expectApiError(
      service.remove('3', shareId),
      404,
      'SHARE_NOT_FOUND',
    );
    const missing = await expectApiError(
      service.remove('3', '999'),
      404,
      'SHARE_NOT_FOUND',
    );
    expect(missing.getResponse()).toEqual(foreign.getResponse());
  });

  it.each(['abc', '0', '1 OR 1=1'])('id %p: 400 INVALID_ID', async (id) => {
    const { service } = setup();
    await expectApiError(service.remove('1', id), 400, 'INVALID_ID');
  });
});
