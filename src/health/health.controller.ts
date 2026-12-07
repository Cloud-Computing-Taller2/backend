import { Controller, Get } from '@nestjs/common';

/**
 * GET /health   200 { status: 'ok' } mientras el proceso responde. Lo usa el
 * healthcheck del compose; no consulta la base ni S3 para que una caída de
 * esos servicios no reinicie la API en bucle.
 */
@Controller('health')
export class HealthController {
  @Get()
  check(): { status: 'ok' } {
    return { status: 'ok' };
  }
}
