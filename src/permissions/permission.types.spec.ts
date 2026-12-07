import {
  type Access,
  type EffectivePermission,
  satisfies,
} from './permission.types';

describe('satisfies(effective, required)', () => {
  const table: [EffectivePermission, Access, boolean][] = [
    ['owner', 'read', true],
    ['owner', 'edit', true],
    ['edit', 'read', true],
    ['edit', 'edit', true],
    ['read', 'read', true],
    ['read', 'edit', false],
    [null, 'read', false],
    [null, 'edit', false],
  ];

  it.each(table)('%s pidiendo %s → %s', (effective, required, expected) => {
    expect(satisfies(effective, required)).toBe(expected);
  });

  it('valores fuera del tipo no satisfacen nada', () => {
    const odd = [
      'admin',
      '',
      undefined,
      'OWNER',
    ] as unknown as EffectivePermission[];
    for (const effective of odd) {
      expect(satisfies(effective, 'read')).toBe(false);
      expect(satisfies(effective, 'edit')).toBe(false);
    }
  });
});
