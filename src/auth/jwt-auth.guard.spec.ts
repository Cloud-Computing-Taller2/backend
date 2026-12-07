import { ExecutionContext, HttpException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { jwtModuleOptions } from './auth.config';
import { JwtAuthGuard } from './jwt-auth.guard';

const SECRET = 'secreto-del-guard-de-pruebas-con-mas-de-32-chars';
const OTHER_SECRET = 'otro-secreto-distinto-tambien-con-mas-de-32-chars';

type FakeRequest = { headers: Record<string, string>; user?: unknown };

function contextFor(req: FakeRequest): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => ({}),
      getNext: () => undefined,
    }),
    getType: () => 'http',
    getClass: () => Object,
    getHandler: () => () => undefined,
    getArgs: () => [req],
    getArgByIndex: () => req,
    switchToRpc: () => {
      throw new Error('no aplica');
    },
    switchToWs: () => {
      throw new Error('no aplica');
    },
  } as unknown as ExecutionContext;
}

function requestWith(authorization?: string): FakeRequest {
  return {
    headers: authorization === undefined ? {} : { authorization },
  };
}

function base64url(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

/** Captura el error de la promesa para revisar status y cuerpo. */
async function rejectionOf(promise: Promise<unknown>): Promise<HttpException> {
  try {
    await promise;
  } catch (err) {
    return err as HttpException;
  }
  throw new Error('Se esperaba que el guard rechazara la petición');
}

async function expectUnauthenticated(req: FakeRequest): Promise<void> {
  const err = await rejectionOf(guard.canActivate(contextFor(req)));
  expect(err).toBeInstanceOf(HttpException);
  expect(err.getStatus()).toBe(401);
  expect(err.getResponse()).toEqual({
    code: 'UNAUTHENTICATED',
    message: expect.any(String) as string,
  });
  expect(req.user).toBeUndefined();
}

const config = { jwtSecret: SECRET, expiresInSeconds: 900 };
const jwt = new JwtService(jwtModuleOptions(config));
let guard: JwtAuthGuard;

beforeEach(() => {
  guard = new JwtAuthGuard(jwt);
});

describe('JwtAuthGuard', () => {
  it('token válido: deja pasar y setea req.user = { id, username }', async () => {
    const token = await jwt.signAsync({ sub: '7', username: 'dave' });
    const req = requestWith(`Bearer ${token}`);

    await expect(guard.canActivate(contextFor(req))).resolves.toBe(true);
    // Solo id y username: nada de sub, iat ni exp.
    expect(req.user).toEqual({ id: '7', username: 'dave' });
  });

  it('acepta el esquema sin distinguir mayúsculas ("bearer")', async () => {
    const token = await jwt.signAsync({ sub: '7', username: 'dave' });
    const req = requestWith(`bearer ${token}`);

    await expect(guard.canActivate(contextFor(req))).resolves.toBe(true);
    expect(req.user).toEqual({ id: '7', username: 'dave' });
  });

  it('pisa un req.user previo con el del token', async () => {
    const token = await jwt.signAsync({ sub: '7', username: 'dave' });
    const req: FakeRequest = {
      ...requestWith(`Bearer ${token}`),
      user: { id: '1', username: 'alice' },
    };

    await guard.canActivate(contextFor(req));
    expect(req.user).toEqual({ id: '7', username: 'dave' });
  });

  describe('responde 401 UNAUTHENTICATED', () => {
    it('sin cabecera Authorization', async () => {
      await expectUnauthenticated(requestWith());
    });

    it.each([
      ['cabecera vacía', ''],
      ['"Bearer" sin token', 'Bearer'],
      ['"Bearer " con espacio y sin token', 'Bearer '],
      ['esquema Basic', 'Basic YWxpY2U6c2VjcmV0bzEyMw=='],
      ['token sin esquema', 'abc.def.ghi'],
      ['token que no es JWT', 'Bearer no-es-un-jwt'],
      ['token con partes de más', 'Bearer a.b.c d.e.f'],
    ])('%s', async (_label, header) => {
      await expectUnauthenticated(requestWith(header));
    });

    it('esquema Basic aunque lleve un JWT válido', async () => {
      const token = await jwt.signAsync({ sub: '7', username: 'dave' });
      await expectUnauthenticated(requestWith(`Basic ${token}`));
    });

    it('token firmado con otro secreto', async () => {
      const other = new JwtService({ secret: OTHER_SECRET });
      const token = await other.signAsync(
        { sub: '7', username: 'dave' },
        { algorithm: 'HS256' },
      );
      await expectUnauthenticated(requestWith(`Bearer ${token}`));
    });

    it('token expirado', async () => {
      const signer = new JwtService({ secret: SECRET });
      const past = Math.floor(Date.now() / 1000) - 60;
      const token = await signer.signAsync(
        { sub: '7', username: 'dave', iat: past - 900, exp: past },
        { algorithm: 'HS256' },
      );
      await expectUnauthenticated(requestWith(`Bearer ${token}`));
    });

    it('token con la firma alterada', async () => {
      const token = await jwt.signAsync({ sub: '7', username: 'dave' });
      const [header, payload] = token.split('.');
      const forged = base64url({ sub: '1', username: 'alice' });
      await expectUnauthenticated(
        requestWith(`Bearer ${header}.${forged}.${token.split('.')[2]}`),
      );
      // El payload original con la firma de otro token tampoco sirve.
      const another = await jwt.signAsync({ sub: '8', username: 'erin' });
      await expectUnauthenticated(
        requestWith(`Bearer ${header}.${payload}.${another.split('.')[2]}`),
      );
    });

    it('token con alg "none"', async () => {
      const now = Math.floor(Date.now() / 1000);
      const header = base64url({ alg: 'none', typ: 'JWT' });
      const payload = base64url({
        sub: '1',
        username: 'alice',
        iat: now,
        exp: now + 900,
      });
      await expectUnauthenticated(requestWith(`Bearer ${header}.${payload}.`));
    });

    it('token HS512 aunque use el mismo secreto (solo se acepta HS256)', async () => {
      const token = await jwt.signAsync(
        { sub: '7', username: 'dave' },
        { algorithm: 'HS512' },
      );
      await expectUnauthenticated(requestWith(`Bearer ${token}`));
    });

    it.each([
      ['sin sub', { username: 'dave' }],
      ['sub numérico', { sub: 7, username: 'dave' }],
      ['sub que no es un id', { sub: 'abc', username: 'dave' }],
      ['sin username', { sub: '7' }],
      ['username vacío', { sub: '7', username: '' }],
    ])('payload %s', async (_label, payload) => {
      const token = await jwt.signAsync(payload);
      await expectUnauthenticated(requestWith(`Bearer ${token}`));
    });
  });
});
