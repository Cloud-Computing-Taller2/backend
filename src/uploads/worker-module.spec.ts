import { Global, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { FileEntity } from '../entities/file.entity';
import {
  APP_CONFIG,
  InfraModule,
  S3_CLIENT,
  SQS_CLIENT,
} from '../infra/infra.module';
import { UploadProcessor } from '../worker/upload-processor';
import { UploadWorker } from '../worker/upload-worker';
import { WorkerModule } from '../worker/worker.module';

/** Reemplaza InfraModule: mismos tokens, sin Postgres, S3 ni SQS. */
@Global()
@Module({
  providers: [
    { provide: APP_CONFIG, useValue: {} },
    { provide: S3_CLIENT, useValue: {} },
    { provide: SQS_CLIENT, useValue: {} },
  ],
  exports: [APP_CONFIG, S3_CLIENT, SQS_CLIENT],
})
class FakeInfraModule {}

// El worker registra UploadsRepository por su cuenta, sin UploadsModule: si el
// repositorio pide algo que solo existe en la API, el worker no arranca.
describe('WorkerModule', () => {
  it('resuelve UploadProcessor y UploadWorker sin dependencias de la API', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [WorkerModule],
    })
      .overrideModule(InfraModule)
      .useModule(FakeInfraModule)
      .overrideProvider(getRepositoryToken(FileEntity))
      .useValue({})
      .compile();

    expect(moduleRef.get(UploadProcessor)).toBeInstanceOf(UploadProcessor);
    expect(moduleRef.get(UploadWorker)).toBeInstanceOf(UploadWorker);
    await moduleRef.close();
  });
});
