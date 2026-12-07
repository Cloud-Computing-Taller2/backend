import { HttpException, Logger } from '@nestjs/common';
import { EventEmitter } from 'node:events';
import type { NextFunction, Request, Response } from 'express';
import { createLogger, logRequests } from './logger';
import { isId, parseIdOrThrow } from './ids';
import {
  bodyObject,
  MAX_NAME_LENGTH,
  validateResourceName,
} from './resource-name';

function errorOf(fn: () => unknown): HttpException {
  try {
    fn();
  } catch (err) {
    return err as HttpException;
  }
  throw new Error('Se esperaba un error');
}

describe('validateResourceName', () => {
  it('quita espacios de los extremos y normaliza a NFC', () => {
    expect(validateResourceName('  Informe final.pdf ')).toBe(
      'Informe final.pdf',
    );
    // "é" escrita como e + tilde combinada.
    expect(validateResourceName('Café')).toBe('Café');
  });

  it.each([
    [undefined, 'El nombre es obligatorio'],
    [42, 'El nombre es obligatorio'],
    ['   ', 'El nombre no puede estar vacío'],
    ['a/b', 'El nombre no puede contener / ni \\'],
    ['a\\b', 'El nombre no puede contener / ni \\'],
    ['a\u0000b', 'El nombre no puede contener caracteres de control'],
    ['.', 'El nombre no es válido'],
    ['..', 'El nombre no es válido'],
  ])('rechaza %p', (value, message) => {
    const err = errorOf(() => validateResourceName(value));
    expect(err.getStatus()).toBe(400);
    expect(err.getResponse()).toEqual({ code: 'INVALID_NAME', message });
  });

  it(`acepta hasta ${MAX_NAME_LENGTH} caracteres`, () => {
    expect(validateResourceName('x'.repeat(MAX_NAME_LENGTH))).toHaveLength(
      MAX_NAME_LENGTH,
    );
    expect(
      errorOf(() =>
        validateResourceName('x'.repeat(MAX_NAME_LENGTH + 1)),
      ).getResponse(),
    ).toMatchObject({ code: 'INVALID_NAME' });
  });
});

describe('bodyObject', () => {
  it('devuelve el objeto', () => {
    expect(bodyObject({ name: 'a' })).toEqual({ name: 'a' });
  });

  it.each([null, undefined, 'texto', [1, 2]])('rechaza %p', (body) => {
    expect(errorOf(() => bodyObject(body)).getResponse()).toEqual({
      code: 'VALIDATION_ERROR',
      message: 'El cuerpo debe ser un objeto JSON',
    });
  });
});

describe('ids', () => {
  it('acepta solo enteros positivos como texto', () => {
    expect(isId('1')).toBe(true);
    expect(isId('007')).toBe(false);
    expect(isId(7)).toBe(false);
    expect(isId('1e3')).toBe(false);
  });

  it('parseIdOrThrow nombra el campo en el error', () => {
    expect(
      errorOf(() => parseIdOrThrow('x', 'parentId')).getResponse(),
    ).toEqual({
      code: 'INVALID_ID',
      message: 'El parentId no es un identificador válido',
    });
  });
});

describe('createLogger', () => {
  it('LOG_LEVEL incluye los niveles más graves', () => {
    const logger = createLogger({ LOG_LEVEL: 'warn' });
    expect(logger.isLevelEnabled('error')).toBe(true);
    expect(logger.isLevelEnabled('warn')).toBe(true);
    expect(logger.isLevelEnabled('log')).toBe(false);
  });

  it('por defecto registra hasta log', () => {
    const logger = createLogger({});
    expect(logger.isLevelEnabled('log')).toBe(true);
    expect(logger.isLevelEnabled('debug')).toBe(false);
  });

  it('rechaza un nivel desconocido', () => {
    expect(() => createLogger({ LOG_LEVEL: 'todo' })).toThrow(/LOG_LEVEL/);
  });
});

describe('logRequests', () => {
  function run(url: string, statusCode: number) {
    const res = Object.assign(new EventEmitter(), { statusCode });
    const next = jest.fn() as NextFunction;
    logRequests(
      { method: 'GET', originalUrl: url } as Request,
      res as unknown as Response,
      next,
    );
    res.emit('finish');
    return next;
  }

  let spies: jest.SpyInstance[];
  beforeEach(() => {
    spies = (['log', 'warn', 'error'] as const).map((level) =>
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
    );
  });
  afterEach(() => spies.forEach((s) => s.mockRestore()));

  it('registra método, ruta y status con el nivel según el status', () => {
    const [log, warn, error] = spies;
    expect(run('/folders/1/contents', 200)).toHaveBeenCalled();
    run('/folders/x', 404);
    run('/files/1', 500);
    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(/^GET \/folders\/1\/contents 200 \d+\.\dms$/),
    );
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('404'));
    expect(error).toHaveBeenCalledWith(expect.stringContaining('500'));
  });

  it('no registra /health', () => {
    expect(run('/health?probe=1', 200)).toHaveBeenCalled();
    spies.forEach((s) => expect(s).not.toHaveBeenCalled());
  });
});
