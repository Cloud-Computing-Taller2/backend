import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { AuthModule } from './auth/auth.module';
import { AllExceptionsFilter, logRequests } from './common';
import { FilesModule } from './files/files.module';
import { FoldersModule } from './folders/folders.module';
import { HealthModule } from './health/health.module';
import { InfraModule } from './infra/infra.module';
import { SharesModule } from './shares/shares.module';
import { UploadsModule } from './uploads/uploads.module';
import { UsersModule } from './users/users.module';

/**
 * Monolito modular: cada módulo es dueño de sus rutas, su SQL y sus pruebas.
 * InfraModule (global) entrega la base, S3, SQS y la configuración;
 * AllExceptionsFilter responde todos los errores como { code, message }.
 */
@Module({
  imports: [
    InfraModule,
    HealthModule,
    AuthModule,
    UsersModule,
    FoldersModule,
    FilesModule,
    UploadsModule,
    SharesModule,
  ],
  providers: [{ provide: APP_FILTER, useClass: AllExceptionsFilter }],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(logRequests).forRoutes('*');
  }
}
