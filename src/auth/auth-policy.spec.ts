import { HttpException } from '@nestjs/common';
import { normalizeUsername, validateRegister } from './auth-policy';

const VALID = {
  username: 'alice',
  email: 'alice@example.com',
  password: 'secreto123',
};

function expectValidationError(body: unknown): void {
  let caught: unknown;
  try {
    validateRegister(body);
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(HttpException);
  const ex = caught as HttpException;
  expect(ex.getStatus()).toBe(400);
  expect(ex.getResponse()).toMatchObject({ code: 'VALIDATION_ERROR' });
}

describe('normalizeUsername', () => {
  it('quita espacios y pasa a minúsculas', () => {
    expect(normalizeUsername(' Alice ')).toBe('alice');
    expect(normalizeUsername('BoB.Smith')).toBe('bob.smith');
  });
});

describe('validateRegister', () => {
  it('devuelve los datos limpios', () => {
    expect(validateRegister(VALID)).toEqual(VALID);
  });

  it('normaliza " Alice " a "alice"', () => {
    expect(validateRegister({ ...VALID, username: ' Alice ' }).username).toBe(
      'alice',
    );
  });

  it('normaliza el email con trim y minúsculas', () => {
    expect(
      validateRegister({ ...VALID, email: '  Alice@Example.COM ' }).email,
    ).toBe('alice@example.com');
  });

  it('no modifica la contraseña', () => {
    expect(
      validateRegister({ ...VALID, password: ' Secreto123 ' }).password,
    ).toBe(' Secreto123 ');
  });

  it('ignora campos extra', () => {
    expect(validateRegister({ ...VALID, isAdmin: true })).toEqual(VALID);
  });

  describe('username', () => {
    it.each(['abc', 'a'.repeat(30), 'user.name', 'user_name', 'user-01'])(
      'acepta %p',
      (username) => {
        expect(validateRegister({ ...VALID, username }).username).toBe(
          username,
        );
      },
    );

    it.each([
      ['muy corto', 'ab'],
      ['corto tras trim', '  ab  '],
      ['muy largo', 'a'.repeat(31)],
      ['con espacio interno', 'ali ce'],
      ['con arroba', 'ali@ce'],
      ['con tilde', 'josé'],
      ['vacío', ''],
    ])('rechaza username %s', (_label, username) => {
      expectValidationError({ ...VALID, username });
    });
  });

  describe('email', () => {
    it('acepta un email de 254 caracteres', () => {
      const email = `${'a'.repeat(64)}@${'b'.repeat(185)}.com`;
      expect(email).toHaveLength(254);
      expect(validateRegister({ ...VALID, email }).email).toBe(email);
    });

    it.each([
      ['sin arroba', 'alice.example.com'],
      ['sin dominio', 'alice@'],
      ['sin usuario', '@example.com'],
      ['sin punto en el dominio', 'alice@example'],
      ['con espacios', 'ali ce@example.com'],
      ['con dos arrobas', 'a@b@example.com'],
      ['de 255 caracteres', `${'a'.repeat(64)}@${'b'.repeat(186)}.com`],
      ['vacío', ''],
    ])('rechaza email %s', (_label, email) => {
      expectValidationError({ ...VALID, email });
    });
  });

  describe('password', () => {
    it.each([
      ['de 8 bytes', 'abcdef12'],
      ['de 72 bytes', 'a1'.repeat(36)],
      ['con símbolos', 'P@ssw0rd!'],
    ])('acepta password %s', (_label, password) => {
      expect(validateRegister({ ...VALID, password }).password).toBe(password);
    });

    it.each([
      ['de 7 bytes', 'abcde12'],
      ['de 73 bytes', 'a1'.repeat(36) + 'x'],
      // 36 caracteres de 2 bytes + '1' = 73 bytes aunque sean 37 caracteres.
      ['que supera 72 bytes en UTF-8', 'ñ'.repeat(36) + '1'],
      ['sin números', 'abcdefgh'],
      ['sin letras', '12345678'],
      ['vacío', ''],
    ])('rechaza password %s', (_label, password) => {
      expectValidationError({ ...VALID, password });
    });
  });

  describe('body vacío o con tipos incorrectos', () => {
    it.each([
      ['undefined', undefined],
      ['null', null],
      ['un string', 'alice'],
      ['un número', 42],
      ['un arreglo', [VALID]],
      ['un objeto vacío', {}],
      ['sin username', { email: VALID.email, password: VALID.password }],
      ['sin email', { username: VALID.username, password: VALID.password }],
      ['sin password', { username: VALID.username, email: VALID.email }],
      ['username numérico', { ...VALID, username: 12345 }],
      ['email como arreglo', { ...VALID, email: [VALID.email] }],
      ['password numérico', { ...VALID, password: 12345678 }],
      ['password como objeto', { ...VALID, password: { $ne: '' } }],
    ])('rechaza %s', (_label, body) => {
      expectValidationError(body);
    });
  });
});
