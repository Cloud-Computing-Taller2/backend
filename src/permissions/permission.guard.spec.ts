import {
  Controller,
  Get,
  INestApplication,
  Patch,
  Req,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RequirePermission } from './permission.decorators';
import { PermissionGuard } from './permission.guard';
import type {
  EffectivePermission,
  GrantedPermission,
  ResourceType,
} from './permission.types';
import { PermissionsModule } from './permissions.module';
import { PermissionsService } from './permissions.service';

const SECRET = 'secreto-de-permisos-de-pruebas-con-mas-de-32-chars';

/** PermissionsService falso: permisos fijos y registro de llamadas. */
class FakePermissions {
  readonly calls: [string, ResourceType, string][] = [];

  constructor(private readonly grants: Record<string, EffectivePermission>) {}

  getEffectivePermission(
    userId: string,
    type: ResourceType,
    id: string,
  ): Promise<EffectivePermission> {
    this.calls.push([userId, type, id]);
    return Promise.resolve(this.grants[`${userId}:${type}:${id}`] ?? null);
  }
}

type ProbeRequest = { permission?: GrantedPermission };

/** Rutas de prueba que devuelven lo que el guard dejó en req.permission. */
@Controller('probe')
class ProbeController {
  @Get('files/:id')
  @RequirePermission('file', 'read')
  read(@Req() req: ProbeRequest) {
    return { permission: req.permission ?? null };
  }

  @Patch('files/:id')
  @RequirePermission('file', 'edit')
  rename(@Req() req: ProbeRequest) {
    return { permission: req.permission ?? null };
  }

  @Get('folders/:folderId/items')
  @RequirePermission('folder', 'read', 'folderId')
  items(@Req() req: ProbeRequest) {
    return { permission: req.permission ?? null };
  }
}

// alice (1) es dueña del archivo 10 y de la carpeta 20; bob (2) puede leer
// el archivo 10 y carol (3) editarlo. dave (4) no tiene nada.
const GRANTS: Record<string, EffectivePermission> = {
  '1:file:10': 'owner',
  '1:folder:20': 'owner',
  '2:file:10': 'read',
  '3:file:10': 'edit',
};

const signer = new JwtService({ secret: SECRET });
function tokenFor(id: string, username: string): Promise<string> {
  return signer.signAsync({ sub: id, username }, { algorithm: 'HS256' });
}

describe('@RequirePermission + PermissionGuard (HTTP)', () => {
  let app: INestApplication<App>;
  let fake: FakePermissions;
  const savedEnv = { ...process.env };
  const tokens: Record<string, string> = {};

  beforeAll(async () => {
    process.env.JWT_SECRET = SECRET;
    process.env.JWT_EXPIRES_IN = '15m';
    tokens.alice = await tokenFor('1', 'alice');
    tokens.bob = await tokenFor('2', 'bob');
    tokens.carol = await tokenFor('3', 'carol');
    tokens.dave = await tokenFor('4', 'dave');
  });

  beforeEach(async () => {
    fake = new FakePermissions(GRANTS);
    const moduleRef = await Test.createTestingModule({
      imports: [PermissionsModule],
      controllers: [ProbeController],
    })
      .overrideProvider(PermissionsService)
      .useValue(fake)
      .compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    await app.init();
  });

  afterEach(async () => {
    await app?.close();
  });

  afterAll(() => {
    process.env = savedEnv;
  });

  const http = () => request(app.getHttpServer());
  const auth = (who: string) => `Bearer ${tokens[who]}`;

  describe('dueño', () => {
    it('pasa con read y deja req.permission', async () => {
      const res = await http()
        .get('/probe/files/10')
        .set('Authorization', auth('alice'))
        .expect(200);
      expect(res.body).toEqual({
        permission: { type: 'file', id: '10', level: 'owner' },
      });
      expect(fake.calls).toEqual([['1', 'file', '10']]);
    });

    it('pasa con edit y deja req.permission', async () => {
      const res = await http()
        .patch('/probe/files/10')
        .set('Authorization', auth('alice'))
        .expect(200);
      expect(res.body).toEqual({
        permission: { type: 'file', id: '10', level: 'owner' },
      });
    });
  });

  describe('permisos compartidos (los que llegan en C6)', () => {
    it('edit pasa con edit y con read', async () => {
      const edit = await http()
        .patch('/probe/files/10')
        .set('Authorization', auth('carol'))
        .expect(200);
      expect(edit.body).toEqual({
        permission: { type: 'file', id: '10', level: 'edit' },
      });
      await http()
        .get('/probe/files/10')
        .set('Authorization', auth('carol'))
        .expect(200);
    });

    it('read pasa con read', async () => {
      const res = await http()
        .get('/probe/files/10')
        .set('Authorization', auth('bob'))
        .expect(200);
      expect(res.body).toEqual({
        permission: { type: 'file', id: '10', level: 'read' },
      });
    });

    it('read pidiendo edit: 403 FORBIDDEN', async () => {
      const res = await http()
        .patch('/probe/files/10')
        .set('Authorization', auth('bob'))
        .expect(403);
      expect(res.body).toEqual({
        code: 'FORBIDDEN',
        message: expect.any(String) as string,
      });
    });
  });

  describe('404 RESOURCE_NOT_FOUND sin revelar si el recurso existe', () => {
    it('un desconocido recibe 404 con read y con edit', async () => {
      for (const req of [
        http().get('/probe/files/10'),
        http().patch('/probe/files/10'),
      ]) {
        const res = await req.set('Authorization', auth('dave')).expect(404);
        expect(res.body).toEqual({
          code: 'RESOURCE_NOT_FOUND',
          message: expect.any(String) as string,
        });
      }
    });

    it('recurso ajeno y recurso inexistente responden exactamente igual', async () => {
      const foreign = await http()
        .get('/probe/files/10')
        .set('Authorization', auth('dave'))
        .expect(404);
      const missing = await http()
        .get('/probe/files/999')
        .set('Authorization', auth('dave'))
        .expect(404);
      expect(foreign.body).toEqual(missing.body);
    });
  });

  describe('400 INVALID_ID', () => {
    it.each([
      ['1 OR 1=1', '1%20OR%201%3D1'],
      ["1'; DROP TABLE files;--", "1'%3B%20DROP%20TABLE%20files%3B--"],
      ['abc', 'abc'],
      ['0', '0'],
      ['-1', '-1'],
      ['01', '01'],
      ['1.5', '1.5'],
      ['un número de 19 dígitos', '1234567890123456789'],
    ])('id %p, sin consultar permisos', async (_label, rawId) => {
      const res = await http()
        .get(`/probe/files/${rawId}`)
        .set('Authorization', auth('alice'))
        .expect(400);
      expect(res.body).toEqual({
        code: 'INVALID_ID',
        message: expect.any(String) as string,
      });
      expect(fake.calls).toEqual([]);
    });
  });

  describe('401 UNAUTHENTICATED: el guard de auth corre primero', () => {
    it('sin token', async () => {
      const res = await http().get('/probe/files/10').expect(401);
      expect(res.body).toEqual({
        code: 'UNAUTHENTICATED',
        message: expect.any(String) as string,
      });
      expect(fake.calls).toEqual([]);
    });

    it('sin token y con id inválido: 401, no 400', async () => {
      const res = await http().get('/probe/files/1%20OR%201%3D1').expect(401);
      expect(res.body).toMatchObject({ code: 'UNAUTHENTICATED' });
      expect(fake.calls).toEqual([]);
    });

    it('token inválido en una ruta de edición', async () => {
      await http()
        .patch('/probe/files/10')
        .set('Authorization', 'Bearer no.es.valido')
        .expect(401);
      expect(fake.calls).toEqual([]);
    });
  });

  it('lee el id del parámetro indicado y pide el tipo correcto', async () => {
    const res = await http()
      .get('/probe/folders/20/items')
      .set('Authorization', auth('alice'))
      .expect(200);
    expect(res.body).toEqual({
      permission: { type: 'folder', id: '20', level: 'owner' },
    });
    expect(fake.calls).toEqual([['1', 'folder', '20']]);
  });

  it('PermissionsModule exporta PermissionsService, PermissionGuard y JwtAuthGuard', () => {
    expect(app.get(PermissionsService)).toBe(fake);
    expect(app.get(PermissionGuard)).toBeInstanceOf(PermissionGuard);
    expect(app.get(JwtAuthGuard)).toBeInstanceOf(JwtAuthGuard);
  });
});
