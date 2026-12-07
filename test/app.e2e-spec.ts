/**
 * GET /health y el formato { code, message } de los errores sobre HTTP real.
 * No necesita base de datos ni LocalStack: pnpm test:e2e -- app.e2e
 */
import { Body, Controller, Get, INestApplication, Post } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AllExceptionsFilter, apiError } from '../src/common';
import { HealthModule } from '../src/health/health.module';

@Controller('probe')
class ProbeController {
  @Get('api-error')
  apiError() {
    throw apiError(409, 'DUPLICATE_NAME', 'Ya existe');
  }

  @Get('crash')
  crash() {
    throw new Error('password=secreto en la conexión');
  }

  @Post('echo')
  echo(@Body() body: unknown) {
    return body;
  }
}

describe('Health y errores (e2e)', () => {
  let app: INestApplication<App>;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [HealthModule],
      controllers: [ProbeController],
      providers: [{ provide: APP_FILTER, useClass: AllExceptionsFilter }],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('GET /health: 200 { status: "ok" }', async () => {
    await http().get('/health').expect(200).expect({ status: 'ok' });
  });

  it('ruta inexistente: 404 ROUTE_NOT_FOUND', async () => {
    await http().delete('/no-existe').expect(404).expect({
      code: 'ROUTE_NOT_FOUND',
      message: 'La ruta DELETE /no-existe no existe',
    });
  });

  it('apiError: su status y { code, message }', async () => {
    await http()
      .get('/probe/api-error')
      .expect(409)
      .expect({ code: 'DUPLICATE_NAME', message: 'Ya existe' });
  });

  it('error inesperado: 500 sin detalles internos', async () => {
    const res = await http().get('/probe/crash').expect(500);
    expect(res.body).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'Error interno del servidor',
    });
    expect(res.text).not.toContain('secreto');
  });

  it('JSON inválido: 400 INVALID_JSON', async () => {
    await http()
      .post('/probe/echo')
      .set('content-type', 'application/json')
      .send('{"name": ')
      .expect(400)
      .expect({
        code: 'INVALID_JSON',
        message: 'El cuerpo no es un JSON válido',
      });
  });

  it('JSON de más de 100 KB: 413 PAYLOAD_TOO_LARGE', async () => {
    await http()
      .post('/probe/echo')
      .send({ name: 'x'.repeat(200 * 1024) })
      .expect(413)
      .expect({
        code: 'PAYLOAD_TOO_LARGE',
        message: 'El cuerpo de la petición es demasiado grande',
      });
  });

  it('JSON válido llega al controlador', async () => {
    await http().post('/probe/echo').send({ a: 1 }).expect(201, { a: 1 });
  });
});
