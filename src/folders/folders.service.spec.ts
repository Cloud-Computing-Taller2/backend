import { HttpException } from '@nestjs/common';
import type { FilesService } from '../files/files.service';
import type { FileRow } from '../files/files.repository';
import type {
  EffectivePermission,
  PermissionsService,
  ResourceType,
} from '../permissions';
import type {
  CreateFolderResult,
  DeletedTree,
  FolderRow,
  FoldersRepository,
} from './folders.repository';
import { FoldersService } from './folders.service';

const CREATED_AT = new Date('2026-12-01T10:00:00.000Z');

function folder(overrides: Partial<FolderRow> = {}): FolderRow {
  return {
    id: '1',
    ownerId: '1',
    parentId: null,
    name: 'Documentos',
    createdAt: CREATED_AT,
    ...overrides,
  };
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
  created: [string, string | null, string][] = [];
  renamed: [string, string][] = [];
  createResult: CreateFolderResult = folder({ id: '50', name: 'Nueva' });
  renameResult: FolderRow | 'duplicate' | null = folder({ name: 'Renombrada' });
  deleteResult: DeletedTree | null = { keys: ['a', 'b'] };
  rows: Record<string, FolderRow> = {};
  children: FolderRow[] = [];
  files: FileRow[] = [];

  findById(id: string) {
    return Promise.resolve(this.rows[id] ?? null);
  }
  listOwnedRoots(ownerId: string) {
    return Promise.resolve(
      Object.values(this.rows).filter(
        (r) => r.ownerId === ownerId && r.parentId === null,
      ),
    );
  }
  listChildren() {
    return Promise.resolve(this.children);
  }
  listFiles() {
    return Promise.resolve(this.files);
  }
  create(userId: string, parentId: string | null, name: string) {
    this.created.push([userId, parentId, name]);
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
    it('sin parentId crea en la raíz del usuario sin revisar permisos', async () => {
      await expect(service.create('7', { name: ' Nueva ' })).resolves.toEqual({
        id: '50',
        name: 'Nueva',
        parentId: null,
        ownerId: '1',
        createdAt: CREATED_AT.toISOString(),
      });
      expect(repo.created).toEqual([['7', null, 'Nueva']]);
    });

    it('parentId null también es la raíz', async () => {
      await service.create('7', { name: 'Nueva', parentId: null });
      expect(repo.created).toEqual([['7', null, 'Nueva']]);
    });

    it.each([
      ['1', 'owner'],
      ['3', 'edit'],
    ])('el usuario %s (%s) crea dentro de la carpeta', async (userId) => {
      await service.create(userId, { name: 'Sub', parentId: 1 });
      expect(repo.created).toEqual([[userId, '1', 'Sub']]);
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
  });

  describe('listar', () => {
    it('contents: carpeta, permiso, subcarpetas y archivos', async () => {
      repo.rows['1'] = folder();
      repo.children = [folder({ id: '3', parentId: '1', name: 'Contratos' })];
      repo.files = [
        {
          id: '1',
          ownerId: '1',
          folderId: '1',
          name: 'a.pdf',
          s3Key: 'k',
          sizeBytes: 10,
          contentType: 'application/pdf',
          status: 'ready',
          createdAt: CREATED_AT,
        },
      ];
      const res = await service.contents('1', 'edit');
      expect(res.permission).toBe('edit');
      expect(res.folder).toMatchObject({ id: '1', name: 'Documentos' });
      expect(res.folders).toEqual([
        expect.objectContaining({ id: '3', parentId: '1' }),
      ]);
      expect(res.files).toEqual([
        {
          id: '1',
          name: 'a.pdf',
          folderId: '1',
          contentType: 'application/pdf',
          sizeBytes: 10,
          status: 'ready',
          createdAt: CREATED_AT.toISOString(),
        },
      ]);
      expect(res.files[0]).not.toHaveProperty('s3Key');
    });

    it('contents de una carpeta que se borró recién: 404', async () => {
      expect(
        (await rejectionOf(service.contents('1', 'owner'))).getStatus(),
      ).toBe(404);
    });

    it('listRoots: solo las carpetas raíz del usuario', async () => {
      repo.rows['1'] = folder();
      repo.rows['3'] = folder({ id: '3', parentId: '1' });
      repo.rows['4'] = folder({ id: '4', ownerId: '2' });
      expect((await service.listRoots('1')).map((f) => f.id)).toEqual(['1']);
    });
  });
});
