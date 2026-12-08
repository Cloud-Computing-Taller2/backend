import { HttpException } from '@nestjs/common';
import type { FilesService } from '../files/files.service';
import type {
  EffectivePermission,
  PermissionsService,
  ResourceType,
} from '../permissions';
import type {
  AncestorRow,
  CreateFolderResult,
  DeletedTree,
  FileItemRow,
  FolderItemRow,
  FolderRow,
  FoldersRepository,
  RenameFolderResult,
} from './folders.repository';
import { FoldersService } from './folders.service';

const CREATED_AT = new Date('2026-12-01T10:00:00.000Z');

function folder(overrides: Partial<FolderRow> = {}): FolderRow {
  return {
    id: '1',
    ownerId: '1',
    parentId: '100',
    name: 'Documentos',
    isRoot: false,
    createdAt: CREATED_AT,
    ...overrides,
  };
}

/** Fila de listado: carpeta con el username del dueño y si está compartida. */
function item(overrides: Partial<FolderItemRow> = {}): FolderItemRow {
  return { ...folder(), ownerUsername: 'alice', shared: false, ...overrides };
}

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

class FakeFolders {
  created: [string, string][] = [];
  renamed: [string, string][] = [];
  createResult: CreateFolderResult = folder({ id: '50', name: 'Nueva' });
  renameResult: RenameFolderResult = folder({ name: 'Renombrada' });
  deleteResult: DeletedTree | 'root' | null = { keys: ['a', 'b'] };
  /** «Mi unidad» de cada usuario. */
  rootIds: Record<string, string> = { '1': '100', '7': '107' };
  rows: Record<string, FolderItemRow> = {};
  children: FolderItemRow[] = [];
  files: FileItemRow[] = [];
  ancestors: AncestorRow[] = [];
  ancestorCalls: [string, string][] = [];

  findItemById(id: string) {
    return Promise.resolve(this.rows[id] ?? null);
  }
  listVisibleAncestors(userId: string, folderId: string) {
    this.ancestorCalls.push([userId, folderId]);
    return Promise.resolve(this.ancestors);
  }
  findRootId(ownerId: string) {
    return Promise.resolve(this.rootIds[ownerId] ?? null);
  }
  listRootChildren(ownerId: string) {
    return Promise.resolve(
      Object.values(this.rows).filter(
        (r) => r.parentId === this.rootIds[ownerId],
      ),
    );
  }
  listChildren() {
    return Promise.resolve(this.children);
  }
  listFiles() {
    return Promise.resolve(this.files);
  }
  create(parentId: string, name: string) {
    this.created.push([parentId, name]);
    return Promise.resolve(this.createResult);
  }
  rename(id: string, name: string) {
    this.renamed.push([id, name]);
    return Promise.resolve(this.renameResult);
  }
  deleteTree() {
    return Promise.resolve(this.deleteResult);
  }
}

class FakeFiles {
  deleted: string[][] = [];
  deleteObjectsQuietly(keys: readonly string[]) {
    this.deleted.push([...keys]);
    return Promise.resolve();
  }
}

async function rejectionOf(promise: Promise<unknown>): Promise<HttpException> {
  try {
    await promise;
  } catch (err) {
    return err as HttpException;
  }
  throw new Error('Se esperaba un error');
}

describe('FoldersService', () => {
  let repo: FakeFolders;
  let files: FakeFiles;
  let service: FoldersService;

  beforeEach(() => {
    repo = new FakeFolders();
    files = new FakeFiles();
    const permissions = new FakePermissions({
      '1:folder:1': 'owner',
      '3:folder:1': 'edit',
      '2:folder:1': 'read',
    });
    service = new FoldersService(
      repo as unknown as FoldersRepository,
      permissions as unknown as PermissionsService,
      files as unknown as FilesService,
    );
  });

  describe('create', () => {
    it('sin parentId crea en «Mi unidad» del usuario sin revisar permisos', async () => {
      await expect(service.create('7', { name: ' Nueva ' })).resolves.toEqual({
        id: '50',
        name: 'Nueva',
        parentId: '100',
        ownerId: '1',
        isRoot: false,
        createdAt: CREATED_AT.toISOString(),
      });
      expect(repo.created).toEqual([['107', 'Nueva']]);
    });

    it('parentId null también es «Mi unidad»', async () => {
      await service.create('7', { name: 'Nueva', parentId: null });
      expect(repo.created).toEqual([['107', 'Nueva']]);
    });

    it('usuario sin «Mi unidad»: 404 FOLDER_NOT_FOUND', async () => {
      const err = await rejectionOf(service.create('9', { name: 'Nueva' }));
      expect(err.getStatus()).toBe(404);
      expect(err.getResponse()).toMatchObject({ code: 'FOLDER_NOT_FOUND' });
      expect(repo.created).toEqual([]);
    });

    it.each([
      ['1', 'owner'],
      ['3', 'edit'],
    ])('el usuario %s (%s) crea dentro de la carpeta', async (userId) => {
      await service.create(userId, { name: 'Sub', parentId: 1 });
      expect(repo.created).toEqual([['1', 'Sub']]);
    });

    it('con read: 403 FORBIDDEN', async () => {
      const err = await rejectionOf(
        service.create('2', { name: 'Sub', parentId: '1' }),
      );
      expect(err.getStatus()).toBe(403);
      expect(err.getResponse()).toMatchObject({ code: 'FORBIDDEN' });
      expect(repo.created).toEqual([]);
    });

    it('sin permiso o carpeta inexistente: 404 FOLDER_NOT_FOUND', async () => {
      for (const [userId, parentId] of [
        ['9', '1'],
        ['1', '99'],
      ]) {
        const err = await rejectionOf(
          service.create(userId, { name: 'Sub', parentId }),
        );
        expect(err.getStatus()).toBe(404);
        expect(err.getResponse()).toMatchObject({ code: 'FOLDER_NOT_FOUND' });
      }
      expect(repo.created).toEqual([]);
    });

    it.each([
      ['duplicate', 409, 'DUPLICATE_NAME'],
      ['parent-missing', 404, 'FOLDER_NOT_FOUND'],
      ['too-deep', 400, 'FOLDER_TOO_DEEP'],
    ] as const)(
      'resultado %s del repositorio: %i %s',
      async (result, status, code) => {
        repo.createResult = result;
        const err = await rejectionOf(service.create('1', { name: 'Docs' }));
        expect(err.getStatus()).toBe(status);
        expect(err.getResponse()).toMatchObject({ code });
      },
    );

    it('valida parentId y el nombre', async () => {
      for (const [body, code] of [
        [{ name: 'x', parentId: 'abc' }, 'INVALID_ID'],
        [{ name: 'x', parentId: -1 }, 'INVALID_ID'],
        [{ name: '' }, 'INVALID_NAME'],
        [[], 'VALIDATION_ERROR'],
      ] as const) {
        const err = await rejectionOf(service.create('1', body));
        expect(err.getResponse()).toMatchObject({ code });
      }
      expect(repo.created).toEqual([]);
    });
  });

  describe('rename', () => {
    it('renombra', async () => {
      await expect(
        service.rename('1', { name: 'Renombrada' }),
      ).resolves.toMatchObject({ id: '1', name: 'Renombrada' });
      expect(repo.renamed).toEqual([['1', 'Renombrada']]);
    });

    it('duplicado: 409; inexistente: 404', async () => {
      repo.renameResult = 'duplicate';
      expect(
        (
          await rejectionOf(service.rename('1', { name: 'Fotos' }))
        ).getResponse(),
      ).toEqual({
        code: 'DUPLICATE_NAME',
        message: 'Ya existe una carpeta llamada "Fotos" en esta ubicación',
      });
      repo.renameResult = null;
      expect(
        (await rejectionOf(service.rename('1', { name: 'X' }))).getStatus(),
      ).toBe(404);
    });

    it('«Mi unidad»: 403 ROOT_FOLDER_LOCKED', async () => {
      repo.renameResult = 'root';
      const err = await rejectionOf(service.rename('100', { name: 'X' }));
      expect(err.getStatus()).toBe(403);
      expect(err.getResponse()).toEqual({
        code: 'ROOT_FOLDER_LOCKED',
        message: '«Mi unidad» no se puede renombrar',
      });
    });
  });

  describe('remove', () => {
    it('borra el árbol y después sus objetos del bucket', async () => {
      await service.remove('1');
      expect(files.deleted).toEqual([['a', 'b']]);
    });

    it('inexistente: 404 sin tocar S3', async () => {
      repo.deleteResult = null;
      expect((await rejectionOf(service.remove('1'))).getStatus()).toBe(404);
      expect(files.deleted).toEqual([]);
    });

    it('«Mi unidad»: 403 ROOT_FOLDER_LOCKED sin tocar S3', async () => {
      repo.deleteResult = 'root';
      const err = await rejectionOf(service.remove('100'));
      expect(err.getStatus()).toBe(403);
      expect(err.getResponse()).toMatchObject({ code: 'ROOT_FOLDER_LOCKED' });
      expect(files.deleted).toEqual([]);
    });
  });

  describe('listar', () => {
    const file: FileItemRow = {
      id: '1',
      ownerId: '3',
      ownerUsername: 'carol',
      shared: true,
      folderId: '3',
      name: 'a.pdf',
      s3Key: 'k',
      sizeBytes: 10,
      contentType: 'application/pdf',
      status: 'ready',
      createdAt: CREATED_AT,
    };

    it('contents: carpeta, ruta, permiso, subcarpetas y archivos con dueño y shared', async () => {
      repo.rows['3'] = item({
        id: '3',
        parentId: '1',
        name: 'Contratos',
        shared: true,
      });
      repo.ancestors = [{ id: '1', name: 'Documentos' }];
      repo.children = [item({ id: '7', parentId: '3', name: 'Firmados' })];
      repo.files = [file];

      const res = await service.contents('2', '3', 'edit');

      expect(repo.ancestorCalls).toEqual([['2', '3']]);
      expect(res).toEqual({
        folder: {
          id: '3',
          name: 'Contratos',
          parentId: '1',
          ownerId: '1',
          isRoot: false,
          owner: { id: '1', username: 'alice' },
          shared: true,
          createdAt: CREATED_AT.toISOString(),
        },
        ancestors: [{ id: '1', name: 'Documentos' }],
        permission: 'edit',
        folders: [
          {
            id: '7',
            name: 'Firmados',
            parentId: '3',
            ownerId: '1',
            isRoot: false,
            owner: { id: '1', username: 'alice' },
            shared: false,
            createdAt: CREATED_AT.toISOString(),
          },
        ],
        files: [
          {
            id: '1',
            name: 'a.pdf',
            folderId: '3',
            contentType: 'application/pdf',
            sizeBytes: 10,
            status: 'ready',
            createdAt: CREATED_AT.toISOString(),
            owner: { id: '3', username: 'carol' },
            shared: true,
          },
        ],
      });
      expect(res.files[0]).not.toHaveProperty('s3Key');
      expect(res.folder).not.toHaveProperty('ownerUsername');
    });

    it('si la carpeta padre no es visible, parentId viene en null', async () => {
      // Compartida directamente: el usuario no tiene acceso a la carpeta padre.
      repo.rows['3'] = item({ id: '3', parentId: '1', name: 'Contratos' });
      repo.ancestors = [];
      const res = await service.contents('2', '3', 'read');
      expect(res.ancestors).toEqual([]);
      expect(res.folder.parentId).toBeNull();
    });

    it('contents de una carpeta que se borró recién: 404', async () => {
      expect(
        (await rejectionOf(service.contents('1', '1', 'owner'))).getStatus(),
      ).toBe(404);
    });

    it('rootContents: el contenido de «Mi unidad» del usuario, como owner', async () => {
      repo.rows['107'] = item({
        id: '107',
        ownerId: '7',
        parentId: null,
        name: 'Mi unidad',
        isRoot: true,
      });
      const res = await service.rootContents('7');
      expect(repo.ancestorCalls).toEqual([['7', '107']]);
      expect(res.permission).toBe('owner');
      expect(res.ancestors).toEqual([]);
      expect(res.folder).toMatchObject({
        id: '107',
        parentId: null,
        isRoot: true,
      });
    });

    it('rootContents de un usuario sin «Mi unidad»: 404', async () => {
      const err = await rejectionOf(service.rootContents('9'));
      expect(err.getStatus()).toBe(404);
      expect(err.getResponse()).toMatchObject({ code: 'FOLDER_NOT_FOUND' });
    });

    it('listRoots: solo las carpetas dentro de «Mi unidad» del usuario, con dueño y shared', async () => {
      repo.rows['1'] = item({ shared: true });
      repo.rows['3'] = item({ id: '3', parentId: '1' });
      repo.rows['4'] = item({
        id: '4',
        ownerId: '2',
        ownerUsername: 'bob',
        parentId: '102',
      });
      expect(await service.listRoots('1')).toEqual([
        expect.objectContaining({
          id: '1',
          owner: { id: '1', username: 'alice' },
          shared: true,
        }),
      ]);
    });
  });
});
