import { loadAuthConfig } from './auth.config';

const SECRET = 'a'.repeat(32);

describe('loadAuthConfig', () => {
  it('lee JWT_SECRET y usa 1h por defecto', () => {
    expect(loadAuthConfig({ JWT_SECRET: SECRET })).toEqual({
      jwtSecret: SECRET,
      expiresInSeconds: 3600,
    });
  });

  it('JWT_EXPIRES_IN vacío también usa 1h', () => {
    expect(
      loadAuthConfig({ JWT_SECRET: SECRET, JWT_EXPIRES_IN: '' })
        .expiresInSeconds,
    ).toBe(3600);
  });

  it('acepta un secreto de exactamente 32 caracteres', () => {
    expect(loadAuthConfig({ JWT_SECRET: SECRET }).jwtSecret).toBe(SECRET);
  });

  it('si falta JWT_SECRET lanza un error que lo nombra', () => {
    expect(() => loadAuthConfig({})).toThrow(/JWT_SECRET/);
  });

  it('si JWT_SECRET está vacío lanza error', () => {
    expect(() => loadAuthConfig({ JWT_SECRET: '' })).toThrow(/JWT_SECRET/);
  });

  it('si JWT_SECRET tiene menos de 32 caracteres lanza error', () => {
    expect(() => loadAuthConfig({ JWT_SECRET: 'a'.repeat(31) })).toThrow(
      /JWT_SECRET.*32/,
    );
  });

  it('el error no muestra el secreto', () => {
    const short = 'secreto-corto-xyz';
    let caught: unknown;
    try {
      loadAuthConfig({ JWT_SECRET: short });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toMatch(/JWT_SECRET/);
    expect((caught as Error).message).not.toContain(short);
  });

  it.each([
    ['30s', 30],
    ['15m', 900],
    ['2h', 7200],
    ['1d', 86400],
    ['600', 600],
  ])('JWT_EXPIRES_IN=%p equivale a %p segundos', (raw, seconds) => {
    expect(
      loadAuthConfig({ JWT_SECRET: SECRET, JWT_EXPIRES_IN: raw })
        .expiresInSeconds,
    ).toBe(seconds);
  });

  it.each(['abc', '0', '0h', '-5m', '1w', '1.5h', 'h'])(
    'JWT_EXPIRES_IN=%p no es válido',
    (raw) => {
      expect(() =>
        loadAuthConfig({ JWT_SECRET: SECRET, JWT_EXPIRES_IN: raw }),
      ).toThrow(/JWT_EXPIRES_IN/);
    },
  );
});
