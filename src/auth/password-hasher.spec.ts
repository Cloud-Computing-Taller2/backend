import { PasswordHasher } from './password-hasher';

describe('PasswordHasher', () => {
  const hasher = new PasswordHasher();
  const password = 'secreto123';

  it('el hash no es la contraseña en texto plano', async () => {
    const hash = await hasher.hash(password);
    expect(hash).not.toBe(password);
    expect(hash).not.toContain(password);
  });

  it('usa bcrypt con costo 10', async () => {
    const hash = await hasher.hash(password);
    expect(hash).toMatch(/^\$2[aby]\$10\$/);
  });

  it('compare acepta la contraseña correcta', async () => {
    const hash = await hasher.hash(password);
    await expect(hasher.compare(password, hash)).resolves.toBe(true);
  });

  it('compare rechaza una contraseña distinta', async () => {
    const hash = await hasher.hash(password);
    await expect(hasher.compare('otra123456', hash)).resolves.toBe(false);
  });

  it('dos hashes de la misma contraseña son distintos (salt)', async () => {
    const [a, b] = await Promise.all([
      hasher.hash(password),
      hasher.hash(password),
    ]);
    expect(a).not.toBe(b);
  });
});
