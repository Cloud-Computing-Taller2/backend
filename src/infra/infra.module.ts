import {
  Global,
  Inject,
  Injectable,
  Module,
  OnModuleDestroy,
} from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { S3Client } from '@aws-sdk/client-s3';
import { SQSClient } from '@aws-sdk/client-sqs';
import { FileEntity } from '../entities/file.entity';
import { ShareEntity } from '../entities/share.entity';
import { UserEntity } from '../entities/user.entity';
import { AppConfig, loadConfig } from './config';

/**
 * Conexión a PostgreSQL (TypeORM) y clientes de S3 y SQS, configurados por
 * variables de entorno (ver .env.example). Es global: los módulos inyectan
 * APP_CONFIG, S3_CLIENT, S3_PUBLIC_CLIENT, SQS_CLIENT o DataSource sin
 * importarlo.
 */
export const APP_CONFIG = Symbol('APP_CONFIG');
export const S3_CLIENT = Symbol('S3_CLIENT');
/** Solo firma URLs para el navegador; no hace peticiones a S3. */
export const S3_PUBLIC_CLIENT = Symbol('S3_PUBLIC_CLIENT');
export const SQS_CLIENT = Symbol('SQS_CLIENT');

@Injectable()
class AwsShutdown implements OnModuleDestroy {
  constructor(
    @Inject(S3_CLIENT) private readonly s3: S3Client,
    @Inject(S3_PUBLIC_CLIENT) private readonly s3Public: S3Client,
    @Inject(SQS_CLIENT) private readonly sqs: SQSClient,
  ) {}

  onModuleDestroy(): void {
    this.s3.destroy();
    this.s3Public.destroy();
    this.sqs.destroy();
  }
}

@Global()
@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      useFactory: () => ({
        type: 'postgres',
        url: loadConfig().databaseUrl,
        entities: [FileEntity, UserEntity, ShareEntity],
        // El esquema lo crean las migraciones SQL, no TypeORM.
        synchronize: false,
      }),
    }),
  ],
  providers: [
    { provide: APP_CONFIG, useFactory: () => loadConfig() },
    {
      provide: S3_CLIENT,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) =>
        new S3Client({
          region: config.aws.region,
          endpoint: config.aws.endpoint,
          // URLs con el bucket en la ruta: http://localstack:4566/<bucket>
          forcePathStyle: true,
        }),
    },
    {
      provide: S3_PUBLIC_CLIENT,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) =>
        new S3Client({
          region: config.aws.region,
          endpoint: config.downloads.publicEndpoint,
          forcePathStyle: true,
        }),
    },
    {
      provide: SQS_CLIENT,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) =>
        new SQSClient({
          region: config.aws.region,
          endpoint: config.aws.endpoint,
          // Usa AWS_ENDPOINT_URL en vez del host de la QueueUrl.
          useQueueUrlAsEndpoint: !config.aws.endpoint,
        }),
    },
    AwsShutdown,
  ],
  exports: [APP_CONFIG, S3_CLIENT, S3_PUBLIC_CLIENT, SQS_CLIENT],
})
export class InfraModule {}
