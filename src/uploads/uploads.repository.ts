import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { FileEntity } from '../entities/file.entity';
import { FileStatus } from './upload-policy';

export interface NewFile {
  ownerId: string;
  uploadedBy: string;
  folderId: string;
  name: string;
  contentType: string;
  sizeBytes: number;
  s3Key: string;
}

export { isUniqueViolation } from '../common/db-errors';

/**
 * Consultas a la tabla files. Los cambios de estado usan WHERE status para que
 * la API y el worker no se pisen.
 */
@Injectable()
export class UploadsRepository {
  constructor(
    @InjectRepository(FileEntity)
    private readonly files: Repository<FileEntity>,
  ) {}

  insertQueued(file: NewFile): Promise<FileEntity> {
    return this.files.save(this.files.create({ ...file, status: 'queued' }));
  }

  nameTaken(folderId: string, name: string): Promise<boolean> {
    return this.files.exists({ where: { folderId, name } });
  }

  findById(id: string): Promise<FileEntity | null> {
    return this.files.findOneBy({ id });
  }

  /** Dueño de la carpeta, o null si no existe. */
  async folderOwner(folderId: string): Promise<string | null> {
    const rows: { owner_id: string }[] = await this.files.manager.query(
      'SELECT owner_id FROM folders WHERE id = $1',
      [folderId],
    );
    return rows[0]?.owner_id ?? null;
  }

  /** Busca el archivo solo si el usuario lo subió o es su dueño. */
  findForUploaderOrOwner(
    id: string,
    userId: string,
  ): Promise<FileEntity | null> {
    return this.files.findOne({
      where: [
        { id, uploadedBy: userId },
        { id, ownerId: userId },
      ],
    });
  }

  /** Cambia el estado solo si el actual está en from. */
  async transition(
    id: string,
    from: FileStatus[],
    to: FileStatus,
  ): Promise<FileEntity | null> {
    const result = await this.files
      .createQueryBuilder()
      .update()
      .set({ status: to })
      .where('id = :id', { id })
      .andWhere('status IN (:...from)', { from })
      .execute();
    if (!result.affected) return null;
    return this.findById(id);
  }

  /** Borra la fila solo si el estado está en statuses. */
  async deleteIfStatus(id: string, statuses: FileStatus[]): Promise<boolean> {
    const result = await this.files.delete({ id, status: In(statuses) });
    return (result.affected ?? 0) > 0;
  }
}
