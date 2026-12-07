import { Global, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AppModule } from './app.module';
import { FileEntity } from './entities/file.entity';
import { UserEntity } from './entities/user.entity';
import { FilesController } from './files/files.controller';
import { FoldersController } from './folders/folders.controller';
import { HealthController } from './health/health.controller';
import {
  APP_CONFIG,
  InfraModule,
  S3_CLIENT,
  S3_PUBLIC_CLIENT,
  SQS_CLIENT,
} from './infra/infra.module';
import { SharesController } from './shares/shares.controller';
import { UploadsController } from './uploads/uploads.controller';

/** Reemplaza InfraModule: mismos tokens, sin Postgres, S3 ni SQS. */
@Global()
@Module({
  providers: [
    { provide: APP_CONFIG, useValue: { s3BucketName: 'b' } },
    { provide: S3_CLIENT, useValue: {} },
    { provide: S3_PUBLIC_CLIENT, useValue: {} },
    { provide: SQS_CLIENT, useValue: {} },
    { provide: DataSource, useValue: {} },
  ],
  exports: [APP_CONFIG, S3_CLIENT, S3_PUBLIC_CLIENT, SQS_CLIENT, DataSource],
})
class FakeInfraModule {}

// El esqueleto conecta los módulos de todos: si alguno pide algo que nadie
// provee, la API no arranca. Esto lo detecta sin levantar la base.
describe('AppModule', () => {
  const savedEnv = { ...process.env };
  afterAll(() => {
    process.env = savedEnv;
  });

  it('resuelve las dependencias de todos los módulos', async () => {
    process.env.JWT_SECRET = 'secreto-de-app-module-spec-con-mas-de-32-chars';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideModule(InfraModule)
      .useModule(FakeInfraModule)
      .overrideProvider(getRepositoryToken(FileEntity))
      .useValue({})
      .overrideProvider(getRepositoryToken(UserEntity))
      .useValue({})
      .compile();

    for (const controller of [
      HealthController,
      FoldersController,
      FilesController,
      UploadsController,
      SharesController,
    ]) {
      expect(moduleRef.get(controller)).toBeInstanceOf(controller);
    }
    await moduleRef.close();
  });
});
