import { HttpException } from '@nestjs/common';
import { validateCreateShare, validateShareQuery } from './shares-policy';

function errorOf(fn: () => unknown): HttpException {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(HttpException);
    return err as HttpException;
  }
  throw new Error('Debía lanzar un error y no lanzó');
}

function expectApiError(fn: () => unknown, status: number, code: string) {
  const err = errorOf(fn);
  expect(err.getStatus()).toBe(status);
  expect(err.getResponse()).toEqual({
    code,
    message: expect.any(String) as string,
  });
}

describe('validateCreateShare', () => {
  const valid = {
    resourceType: 'file',
    resourceId: '10',
    username: 'bob',
    permission: 'read',
  };

  it('devuelve los datos limpios y normaliza el username', () => {
    expect(
      validateCreateShare({
        ...valid,
        resourceType: 'folder',
        username: '  BoB ',
        permission: 'edit',
      }),
    ).toEqual({
      resourceType: 'folder',
      resourceId: '10',
      username: 'bob',
      permission: 'edit',
    });
  });

  it('acepta resourceId como número entero positivo', () => {
    expect(validateCreateShare({ ...valid, resourceId: 10 })).toMatchObject({
      resourceId: '10',
    });
  });

  it('ignora campos extra', () => {
    expect(
      validateCreateShare({ ...valid, ownerId: '99', expiresAt: 'x' }),
    ).toEqual(valid);
  });

  it.each([null, undefined, 'texto', 42, [valid]])(
    'cuerpo %p: 400 VALIDATION_ERROR',
    (body) => {
      expectApiError(() => validateCreateShare(body), 400, 'VALIDATION_ERROR');
    },
  );

  it.each([undefined, 'files', 'FILE', 'user', 1])(
    'resourceType %p: 400 VALIDATION_ERROR',
    (resourceType) => {
      expectApiError(
        () => validateCreateShare({ ...valid, resourceType }),
        400,
        'VALIDATION_ERROR',
      );
    },
  );

  it.each([
    undefined,
    null,
    '',
    'abc',
    '0',
    '-1',
    '01',
    '1 OR 1=1',
    0,
    -3,
    1.5,
  ])('resourceId %p: 400 INVALID_ID', (resourceId) => {
    expectApiError(
      () => validateCreateShare({ ...valid, resourceId }),
      400,
      'INVALID_ID',
    );
  });

  it.each([undefined, null, '', '   ', 7])(
    'username %p: 400 VALIDATION_ERROR',
    (username) => {
      expectApiError(
        () => validateCreateShare({ ...valid, username }),
        400,
        'VALIDATION_ERROR',
      );
    },
  );

  it.each([undefined, 'owner', 'write', 'READ', ''])(
    'permission %p: 400 VALIDATION_ERROR',
    (permission) => {
      expectApiError(
        () => validateCreateShare({ ...valid, permission }),
        400,
        'VALIDATION_ERROR',
      );
    },
  );
});

describe('validateShareQuery', () => {
  it('devuelve el recurso pedido', () => {
    expect(
      validateShareQuery({ resourceType: 'folder', resourceId: '20' }),
    ).toEqual({ resourceType: 'folder', resourceId: '20' });
  });

  it.each([
    [{}],
    [{ resourceId: '20' }],
    [{ resourceType: 'files', resourceId: '20' }],
    [{ resourceType: ['file', 'folder'], resourceId: '20' }],
  ])('resourceType inválido en %j: 400 VALIDATION_ERROR', (query) => {
    expectApiError(() => validateShareQuery(query), 400, 'VALIDATION_ERROR');
  });

  it.each([
    [{ resourceType: 'file' }],
    [{ resourceType: 'file', resourceId: 'abc' }],
    [{ resourceType: 'file', resourceId: ['1', '2'] }],
  ])('resourceId inválido en %j: 400 INVALID_ID', (query) => {
    expectApiError(() => validateShareQuery(query), 400, 'INVALID_ID');
  });
});
