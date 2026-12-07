export interface RegisterInput {
  username: string;
  email: string;
  password: string;
}

export function normalizeUsername(_raw: string): string {
  throw new Error('No implementado');
}

export function validateRegister(_body: unknown): RegisterInput {
  throw new Error('No implementado');
}
