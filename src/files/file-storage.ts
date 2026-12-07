import { Inject, Injectable } from '@nestjs/common';
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { APP_CONFIG, S3_CLIENT, S3_PUBLIC_CLIENT } from '../infra/infra.module';
import type { AppConfig } from '../infra/config';

/** Máximo de claves por DeleteObjects según la API de S3. */
const DELETE_BATCH_SIZE = 1000;

export interface DownloadUrl {
  url: string;
  /** Segundos de vigencia de la URL. */
  expiresIn: number;
}

/** Objetos del bucket que no se pudieron borrar. */
export class DeleteObjectsError extends Error {
  constructor(readonly failedKeys: string[]) {
    super(`No se pudieron borrar ${failedKeys.length} objetos del bucket`);
  }
}

/**
 * Cabecera Content-Disposition para descargar con el nombre original:
 * filename con un respaldo ASCII y filename* con el nombre en UTF-8.
 */
export function contentDisposition(fileName: string): string {
  const ascii = fileName
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7e]|["\\]/g, '_');
  // encodeURIComponent deja ' ( ) * sin codificar y RFC 5987 no los admite.
  const utf8 = encodeURIComponent(fileName).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}

/** Operaciones del bucket para carpetas y archivos ya subidos. */
@Injectable()
export class FileStorage {
  private readonly bucket: string;

  constructor(
    @Inject(S3_CLIENT) private readonly s3: S3Client,
    @Inject(S3_PUBLIC_CLIENT) private readonly s3Public: S3Client,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {
    this.bucket = config.s3BucketName;
  }

  /**
   * Borra los objetos en lotes de 1000. Una clave que no existe cuenta como
   * borrada. Si alguna falla, lanza DeleteObjectsError con esas claves.
   */
  async deleteObjects(keys: readonly string[]): Promise<void> {
    const failed: string[] = [];
    for (let i = 0; i < keys.length; i += DELETE_BATCH_SIZE) {
      const batch = keys.slice(i, i + DELETE_BATCH_SIZE);
      try {
        const res = await this.s3.send(
          new DeleteObjectsCommand({
            Bucket: this.bucket,
            Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
          }),
        );
        for (const e of res.Errors ?? []) failed.push(e.Key ?? '?');
      } catch {
        failed.push(...batch);
      }
    }
    if (failed.length > 0) throw new DeleteObjectsError(failed);
  }

  /**
   * URL firmada para descargar el objeto directo desde S3 con el nombre
   * original. Se firma con el host público para que funcione en el navegador.
   */
  async downloadUrl(
    key: string,
    fileName: string,
    contentType: string | null,
  ): Promise<DownloadUrl> {
    const expiresIn = this.config.downloads.urlTtlSeconds;
    const url = await getSignedUrl(
      this.s3Public,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentDisposition: contentDisposition(fileName),
        ResponseContentType: contentType ?? 'application/octet-stream',
      }),
      { expiresIn },
    );
    return { url, expiresIn };
  }
}
