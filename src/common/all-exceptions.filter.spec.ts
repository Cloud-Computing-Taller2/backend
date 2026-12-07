import {
  ArgumentsHost,
  BadRequestException,
  ForbiddenException,
  HttpException,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Request } from 'express';
import { AllExceptionsFilter, resolveError } from './all-exceptions.filter';
import { apiError } from './api-error';

const req = { method: 'GET', path: '/nope', originalUrl: '/nope?x=1' };

describe('resolveError', () => {
  it('apiError sale tal cual, con su status', () => {
    expect(
      resolveError(apiError(409, 'DUPLICATE_NAME', 'Ya existe'), undefined),
    ).toEqual({
      status: 409,
      body: { code: 'DUPLICATE_NAME', message: 'Ya existe' },
    });
  });

  it('conserva status no estándar como el 499 de una carga abortada', () => {
    const r = resolveError(apiError(499, 'CLIENT_CLOSED_REQUEST', 'x'));
    expect(r.status).toBe(499);
    expect(r.body.code).toBe('CLIENT_CLOSED_REQUEST');
  });

  it('un 5xx hecho con apiError conserva su mensaje (es intencional)', () => {
    expect(
      resolveError(apiError(503, 'QUEUE_UNAVAILABLE', 'Intenta de nuevo')).body,
    ).toEqual({ code: 'QUEUE_UNAVAILABLE', message: 'Intenta de nuevo' });
  });

  it('deja solo code y message aunque la respuesta traiga más campos', () => {
    const err = new HttpException(
      { code: 'X', message: 'y', stack: 'secreto' },
      400,
    );
    expect(resolveError(err).body).toEqual({ code: 'X', message: 'y' });
  });

  it('ruta inexistente: 404 ROUTE_NOT_FOUND con método y ruta', () => {
    const err = new NotFoundException('Cannot GET /nope');
    expect(resolveError(err, req as Request)).toEqual({
      status: 404,
      body: {
        code: 'ROUTE_NOT_FOUND',
        message: 'La ruta GET /nope no existe',
      },
    });
  });

  it('JSON inválido convertido por Nest: 400 INVALID_JSON', () => {
    const err = new BadRequestException(
      "Expected property name or '}' in JSON at position 1",
    );
    expect(resolveError(err)).toEqual({
      status: 400,
      body: { code: 'INVALID_JSON', message: 'El cuerpo no es un JSON válido' },
    });
  });

  it('otras HttpException usan code y mensaje en español según el status', () => {
    expect(resolveError(new ForbiddenException('Forbidden resource'))).toEqual({
      status: 403,
      body: {
        code: 'FORBIDDEN',
        message: 'No tienes permiso para esta acción',
      },
    });
    expect(resolveError(new HttpException('raro', 418)).body.code).toBe(
      'REQUEST_ERROR',
    );
  });

  it('un 5xx de Nest no muestra su mensaje', () => {
    expect(
      resolveError(new InternalServerErrorException('conexión a 10.0.0.5')),
    ).toEqual({
      status: 500,
      body: { code: 'INTERNAL_ERROR', message: 'Error interno del servidor' },
    });
  });

  it('errores de body-parser: JSON inválido y cuerpo muy grande', () => {
    expect(
      resolveError({ status: 400, type: 'entity.parse.failed' }).body.code,
    ).toBe('INVALID_JSON');
    expect(resolveError({ status: 413, type: 'entity.too.large' })).toEqual({
      status: 413,
      body: {
        code: 'PAYLOAD_TOO_LARGE',
        message: 'El cuerpo de la petición es demasiado grande',
      },
    });
  });

  it('cualquier otro error es un 500 sin detalles', () => {
    const err = new Error('relation "folders" does not exist');
    expect(resolveError(err)).toEqual({
      status: 500,
      body: { code: 'INTERNAL_ERROR', message: 'Error interno del servidor' },
    });
    expect(resolveError('texto').status).toBe(500);
    expect(resolveError(null).status).toBe(500);
  });
});

describe('AllExceptionsFilter', () => {
  class FakeResponse {
    headersSent = false;
    statusCode = 200;
    body: unknown;
    ended = false;
    status(code: number) {
      this.statusCode = code;
      return this;
    }
    json(body: unknown) {
      this.body = body;
      return this;
    }
    end() {
      this.ended = true;
      return this;
    }
  }

  function hostFor(res: FakeResponse, type = 'http'): ArgumentsHost {
    return {
      getType: () => type,
      switchToHttp: () => ({
        getRequest: () => req,
        getResponse: () => res,
        getNext: () => undefined,
      }),
    } as unknown as ArgumentsHost;
  }

  let errorLog: jest.SpyInstance;
  beforeEach(() => {
    errorLog = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });
  afterEach(() => errorLog.mockRestore());

  it('responde { code, message } con el status y no registra los 4xx', () => {
    const res = new FakeResponse();
    new AllExceptionsFilter().catch(
      apiError(404, 'FILE_NOT_FOUND', 'El archivo no existe'),
      hostFor(res),
    );
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({
      code: 'FILE_NOT_FOUND',
      message: 'El archivo no existe',
    });
    expect(errorLog).not.toHaveBeenCalled();
  });

  it('registra los 5xx con el stack, sin mostrarlo al cliente', () => {
    const res = new FakeResponse();
    new AllExceptionsFilter().catch(new Error('boom'), hostFor(res));
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'Error interno del servidor',
    });
    expect(errorLog).toHaveBeenCalledWith(
      'GET /nope?x=1: INTERNAL_ERROR',
      expect.stringContaining('boom'),
    );
  });

  it('si ya se empezó a responder, solo corta la respuesta', () => {
    const res = new FakeResponse();
    res.headersSent = true;
    new AllExceptionsFilter().catch(new Error('a mitad'), hostFor(res));
    expect(res.ended).toBe(true);
    expect(res.body).toBeUndefined();
  });

  it('fuera de HTTP vuelve a lanzar el error', () => {
    const err = new Error('rpc');
    expect(() =>
      new AllExceptionsFilter().catch(err, hostFor(new FakeResponse(), 'rpc')),
    ).toThrow(err);
  });
});
