import { HttpException, Logger } from '@nestjs/common';
import type { AppConfig } from '../infra/config';
import { DeleteObjectsError, type FileStorage } from './file-storage';
import type { FileRow, FilesRepository } from './files.repository';
import { FilesService } from './files.service';

const CREATED_AT = new Date('2026-12-01T10:00:00.000Z');

function file(overrides: Partial<FileRow> = {}): FileRow {
  return {
    id: '10',
    ownerId: '1',
    folderId: '2',
    name: 'playa.jpg',
    s3Key: 'users/1/folders/2/uuid-playa.jpg',
    sizeBytes: 1024,
    contentType: 'image/jpeg',
    status: 'ready',
    createdAt: CREATED_AT,
    ...overrides,
  };
}

/** Repositorio en memoria con el UNIQUE (folder_id, name) de files. */
class FakeFiles {
  rows = new Map<string, FileRow>();
  calls: string[] = [];

  findById(id: string): Promise<FileRow | null> {
    return Promise.resolve(this.rows.get(id) ?? null);
  }

  rename(id: string, name: string): Promise<FileRow | 'duplicate' | null> {
    this.calls.push(`rename:${id}:${name}`);
    const row = this.rows.get(id);
    if (!row) return Promise.resolve(null);
    const taken = [...this.rows.values()].some(
      (r) => r.id !== id && r.folderId === row.folderId && r.name === name,
    );
    if (taken) return Promise.resolve('duplicate');
    const renamed = { ...row, name };
    this.rows.set(id, renamed);
    return Promise.resolve(renamed);
  }

  delete(id: string): Promise<FileRow | null> {
    this.calls.push(`delete:${id}`);
    const row = this.rows.get(id) ?? null;
    this.rows.delete(id);
    return Promise.resolve(row);
  }
}

class FakeStorage {
  deleted: string[][] = [];
  fail: Error | null = null;
  signed: unknown[][] = [];

  deleteObjects(keys: readonly string[]): Promise<void> {
    this.deleted.push([...keys]);
    return this.fail ? Promise.reject(this.fail) : Promise.resolve();
  }

  downloadUrl(...args: unknown[]) {
    this.signed.push(args);
    return Promise.resolve({ url: 'http://s3/firmada', expiresIn: 300 });
  }
}

const config = { uploads: { tmpDir: '/tmp/no-existe-drive' } } as AppConfig;

async function rejectionOf(promise: Promise<unknown>): Promise<HttpException> {
  try {
    await promise;
  } catch (err) {
    return err as HttpException;
  }
  throw new Error('Se esperaba un error');
}

describe('FilesService', () => {
  let repo: FakeFiles;
  let storage: FakeStorage;
  let service: FilesService;
  let errorLog: jest.SpyInstance;

  beforeEach(() => {
    repo = new FakeFiles();
    storage = new FakeStorage();
    service = new FilesService(
      repo as unknown as FilesRepository,
      storage as unknown as FileStorage,
      config,
    );
    repo.rows.set('10', file());
    repo.rows.set(
      '11',
      file({
        id: '11',
        name: 'otra.jpg',
        s3Key: 'users/1/folders/2/u-otra.jpg',
      }),
    );
    errorLog = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });
  afterEach(() => errorLog.mockRestore());

  describe('rename', () => {
    it('cambia el nombre y no toca la s3_key', async () => {
      const view = await service.rename('10', { name: '  vacaciones.JPG ' });
      expect(view).toEqual({
        id: '10',
        name: 'vacaciones.JPG',
        folderId: '2',
        contentType: 'image/jpeg',
        sizeBytes: 1024,
        status: 'ready',
        createdAt: CREATED_AT.toISOString(),
      });
      expect(repo.rows.get('10')?.s3Key).toBe(
        'users/1/folders/2/uuid-playa.jpg',
      );
    });

    it('mismo nombre: responde sin escribir', async () => {
      await service.rename('10', { name: 'playa.jpg' });
      expect(repo.calls).toEqual([]);
    });

    it('nombre repetido en la carpeta: 409 DUPLICATE_NAME', async () => {
      const err = await rejectionOf(service.rename('10', { name: 'otra.jpg' }));
      expect(err.getStatus()).toBe(409);
      expect(err.getResponse()).toEqual({
        code: 'DUPLICATE_NAME',
        message: 'Ya existe un archivo llamado "otra.jpg" en esta carpeta',
      });
    });

    it.each(['playa.exe', 'playa.png', 'playa'])(
      'no deja cambiar el tipo: %s',
      async (name) => {
        const err = await rejectionOf(service.rename('10', { name }));
        expect(err.getStatus()).toBe(400);
        expect(err.getResponse()).toMatchObject({
          code: 'EXTENSION_CHANGE_NOT_ALLOWED',
        });
        expect(repo.calls).toEqual([]);
      },
    );

    it('acepta otra extensión del mismo tipo (jpg → jpeg)', async () => {
      await expect(
        service.rename('10', { name: 'playa.jpeg' }),
      ).resolves.toMatchObject({ name: 'playa.jpeg' });
    });

    it('valida el cuerpo y el nombre', async () => {
      expect(
        (await rejectionOf(service.rename('10', null))).getResponse(),
      ).toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(
        (
          await rejectionOf(service.rename('10', { name: 'a/b.jpg' }))
        ).getResponse(),
      ).toMatchObject({ code: 'INVALID_NAME' });
    });

    it('archivo inexistente o cancelado: 404 FILE_NOT_FOUND', async () => {
      repo.rows.set('12', file({ id: '12', status: 'cancelled' }));
      for (const id of ['99', '12']) {
        const err = await rejectionOf(service.rename(id, { name: 'x.jpg' }));
        expect(err.getStatus()).toBe(404);
        expect(err.getResponse()).toMatchObject({ code: 'FILE_NOT_FOUND' });
      }
    });
  });

  describe('remove', () => {
    it('borra la fila y después el objeto del bucket', async () => {
      await service.remove('10');
      expect(repo.rows.has('10')).toBe(false);
      expect(repo.calls).toEqual(['delete:10']);
      expect(storage.deleted).toEqual([['users/1/folders/2/uuid-playa.jpg']]);
    });

    it('si S3 falla, la petición igual termina y queda en el log', async () => {
      storage.fail = new DeleteObjectsError([
        'users/1/folders/2/uuid-playa.jpg',
      ]);
      await expect(service.remove('10')).resolves.toBeUndefined();
      expect(repo.rows.has('10')).toBe(false);
      expect(errorLog).toHaveBeenCalledWith(
        expect.stringContaining('users/1/folders/2/uuid-playa.jpg'),
        expect.any(String),
      );
    });

    it('sin s3_key no llama a S3', async () => {
      repo.rows.set('13', file({ id: '13', s3Key: null, status: 'queued' }));
      await service.remove('13');
      expect(storage.deleted).toEqual([]);
    });

    it('archivo inexistente: 404 sin tocar S3', async () => {
      const err = await rejectionOf(service.remove('99'));
      expect(err.getStatus()).toBe(404);
      expect(storage.deleted).toEqual([]);
    });
  });

  describe('download', () => {
    it('firma la URL con el nombre y el tipo del archivo', async () => {
      const before = Date.now();
      const res = await service.download('10');
      expect(res).toEqual({
        url: 'http://s3/firmada',
        expiresIn: 300,
        expiresAt: expect.any(String) as string,
      });
      const expiresAt = Date.parse(res.expiresAt);
      expect(expiresAt).toBeGreaterThanOrEqual(before + 300_000);
      expect(expiresAt).toBeLessThanOrEqual(Date.now() + 300_000);
      expect(storage.signed).toEqual([
        ['users/1/folders/2/uuid-playa.jpg', 'playa.jpg', 'image/jpeg'],
      ]);
    });

    it.each(['queued', 'uploading', 'error'] as const)(
      'en estado %s: 409 FILE_NOT_READY',
      async (status) => {
        repo.rows.set('14', file({ id: '14', status }));
        const err = await rejectionOf(service.download('14'));
        expect(err.getStatus()).toBe(409);
        expect(err.getResponse()).toMatchObject({ code: 'FILE_NOT_READY' });
        expect(storage.signed).toEqual([]);
      },
    );

    it('inexistente o cancelado: 404', async () => {
      repo.rows.set('15', file({ id: '15', status: 'cancelled' }));
      for (const id of ['99', '15']) {
        expect((await rejectionOf(service.download(id))).getStatus()).toBe(404);
      }
    });
  });

  it('deleteObjectsQuietly no llama a S3 con una lista vacía', async () => {
    await service.deleteObjectsQuietly([]);
    expect(storage.deleted).toEqual([]);
  });
});
