import { DeleteObjectsCommand, S3Client } from '@aws-sdk/client-s3';
import type { AppConfig } from '../infra/config';
import {
  contentDisposition,
  DeleteObjectsError,
  FileStorage,
} from './file-storage';

const config = {
  s3BucketName: 'driveclone-storage',
  downloads: { urlTtlSeconds: 120 },
} as AppConfig;

/** Cliente S3 falso que guarda los comandos y responde lo que se le pida. */
class FakeS3 {
  commands: DeleteObjectsCommand[] = [];
  constructor(
    private readonly respond: (
      cmd: DeleteObjectsCommand,
    ) => Promise<{ Errors?: { Key?: string }[] }>,
  ) {}
  send(cmd: DeleteObjectsCommand) {
    this.commands.push(cmd);
    return this.respond(cmd);
  }
}

function storageWith(s3: FakeS3, s3Public?: S3Client): FileStorage {
  return new FileStorage(
    s3 as unknown as S3Client,
    s3Public ?? (s3 as unknown as S3Client),
    config,
  );
}

describe('contentDisposition', () => {
  it('nombre ASCII', () => {
    expect(contentDisposition('informe.pdf')).toBe(
      `attachment; filename="informe.pdf"; filename*=UTF-8''informe.pdf`,
    );
  });

  it('tildes, comillas y paréntesis', () => {
    expect(contentDisposition('Año "nuevo" (1).pdf')).toBe(
      `attachment; filename="Ano _nuevo_ (1).pdf"; filename*=UTF-8''A%C3%B1o%20%22nuevo%22%20%281%29.pdf`,
    );
  });
});

describe('FileStorage.deleteObjects', () => {
  it('borra en lotes de 1000 y en modo silencioso', async () => {
    const s3 = new FakeS3(() => Promise.resolve({}));
    const keys = Array.from({ length: 2500 }, (_, i) => `k${i}`);
    await storageWith(s3).deleteObjects(keys);

    expect(s3.commands.map((c) => c.input.Delete?.Objects?.length)).toEqual([
      1000, 1000, 500,
    ]);
    expect(s3.commands[0].input).toMatchObject({
      Bucket: 'driveclone-storage',
      Delete: { Quiet: true },
    });
    expect(s3.commands[2].input.Delete?.Objects?.at(-1)).toEqual({
      Key: 'k2499',
    });
  });

  it('junta las claves que fallaron, por error parcial o del lote', async () => {
    let call = 0;
    const s3 = new FakeS3(() =>
      ++call === 1
        ? Promise.resolve({ Errors: [{ Key: 'k1' }] })
        : Promise.reject(new Error('S3 caído')),
    );
    const keys = Array.from({ length: 1002 }, (_, i) => `k${i}`);

    const err = await storageWith(s3)
      .deleteObjects(keys)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DeleteObjectsError);
    expect((err as DeleteObjectsError).failedKeys).toEqual([
      'k1',
      'k1000',
      'k1001',
    ]);
  });

  it('sin claves no llama a S3', async () => {
    const s3 = new FakeS3(() => Promise.resolve({}));
    await storageWith(s3).deleteObjects([]);
    expect(s3.commands).toEqual([]);
  });
});

describe('FileStorage.downloadUrl', () => {
  it('firma con el host público, la vigencia y el nombre de descarga', async () => {
    const s3Public = new S3Client({
      region: 'us-east-1',
      endpoint: 'http://localhost:4566',
      forcePathStyle: true,
      credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
    });
    const storage = storageWith(
      new FakeS3(() => Promise.reject(new Error('no debe usarse'))),
      s3Public,
    );

    const { url, expiresIn } = await storage.downloadUrl(
      'users/1/folders/2/u-año.pdf',
      'año.pdf',
      'application/pdf',
    );
    s3Public.destroy();

    expect(expiresIn).toBe(120);
    const parsed = new URL(url);
    expect(parsed.origin).toBe('http://localhost:4566');
    expect(decodeURIComponent(parsed.pathname)).toBe(
      '/driveclone-storage/users/1/folders/2/u-año.pdf',
    );
    expect(parsed.searchParams.get('X-Amz-Expires')).toBe('120');
    expect(parsed.searchParams.get('X-Amz-Signature')).toMatch(
      /^[0-9a-f]{64}$/,
    );
    expect(parsed.searchParams.get('response-content-type')).toBe(
      'application/pdf',
    );
    expect(parsed.searchParams.get('response-content-disposition')).toBe(
      contentDisposition('año.pdf'),
    );
  });
});
