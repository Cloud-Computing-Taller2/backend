import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm';
import type { Access } from '../permissions/permission.types';

/**
 * Tabla shares de db/migrations/001_init.sql con grantee_id de
 * 003_shares_grantee.sql. Apunta a un archivo o a una carpeta, nunca a ambos.
 */
@Entity('shares')
export class ShareEntity {
  // pg devuelve BIGINT como string.
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id!: string;

  @Column({ name: 'owner_id', type: 'bigint' })
  ownerId!: string;

  /** Usuario con quien se comparte; distinto del dueño. */
  @Column({ name: 'grantee_id', type: 'bigint' })
  granteeId!: string;

  @Column({ name: 'file_id', type: 'bigint', nullable: true })
  fileId!: string | null;

  @Column({ name: 'folder_id', type: 'bigint', nullable: true })
  folderId!: string | null;

  @Column({ type: 'text', default: 'read' })
  permission!: Access;

  /** Solo para links públicos; los shares internos no lo usan. */
  @Column({ type: 'text', nullable: true, unique: true })
  token!: string | null;

  @Column({ name: 'expires_at', type: 'timestamptz', nullable: true })
  expiresAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
