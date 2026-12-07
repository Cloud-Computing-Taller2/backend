import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { createLogger } from './common';

// Punto de entrada de la API (node dist/main.js).
function loadDotEnv() {
  // Carga .env si existe (desarrollo local); en Docker llegan por el compose.
  try {
    process.loadEnvFile();
  } catch {
    /* sin .env */
  }
}

async function bootstrap() {
  loadDotEnv();
  const app = await NestFactory.create(AppModule, { logger: createLogger() });
  // SIGTERM de Docker: cierra el servidor y las conexiones antes de salir.
  app.enableShutdownHooks();
  await app.listen(Number(process.env.PORT ?? 3000), '0.0.0.0');
}

void bootstrap();
