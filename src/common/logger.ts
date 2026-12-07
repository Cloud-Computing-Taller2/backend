import { ConsoleLogger, Logger, type LogLevel } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

/** Niveles de menor a mayor detalle; LOG_LEVEL incluye los anteriores. */
const LEVELS: readonly LogLevel[] = [
  'fatal',
  'error',
  'warn',
  'log',
  'debug',
  'verbose',
];

/**
 * Logger de la API y el worker según el entorno:
 * - LOG_LEVEL: fatal, error, warn, log (por defecto), debug o verbose.
 * - LOG_FORMAT=json: una línea JSON por mensaje, para Docker y CI.
 */
export function createLogger(
  env: NodeJS.ProcessEnv = process.env,
): ConsoleLogger {
  const wanted = (env.LOG_LEVEL ?? 'log').toLowerCase();
  const index = LEVELS.indexOf(wanted as LogLevel);
  if (index === -1) {
    throw new Error(
      `LOG_LEVEL debe ser uno de ${LEVELS.join(', ')}, llegó "${env.LOG_LEVEL}"`,
    );
  }
  return new ConsoleLogger({
    logLevels: LEVELS.slice(0, index + 1),
    json: env.LOG_FORMAT === 'json',
    colors: env.LOG_FORMAT !== 'json',
  });
}

const requestLogger = new Logger('HTTP');

/**
 * Registra cada petición al terminar: método, ruta, status y duración.
 * No registra cabeceras ni cuerpos (traen el JWT y datos del usuario) ni
 * /health, que el healthcheck llama cada pocos segundos.
 */
export function logRequests(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  // originalUrl: dentro del middleware, req.path es relativo a donde se montó.
  if (req.originalUrl.split('?')[0] === '/health') {
    next();
    return;
  }
  const started = process.hrtime.bigint();
  res.once('finish', () => {
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    const line = `${req.method} ${req.originalUrl} ${res.statusCode} ${ms.toFixed(1)}ms`;
    if (res.statusCode >= 500) requestLogger.error(line);
    else if (res.statusCode >= 400) requestLogger.warn(line);
    else requestLogger.log(line);
  });
  next();
}
