import { describe, expect, it } from 'vitest';
import { DRIVE_SCOPE, isGoogleConfigured, isTokenValid } from '../src/google-auth';

describe('google-auth', () => {
  it('only asks for the per-file Drive scope', () => {
    expect(DRIVE_SCOPE).toBe('https://www.googleapis.com/auth/drive.file');
  });

  it.each([
    ['', false],
    ['not-a-client-id', false],
    ['123-abc.apps.googleusercontent.com', true],
  ])('isGoogleConfigured(%j) = %s', (id, expected) => expect(isGoogleConfigured(id)).toBe(expected));

  it('treats tokens close to expiry as invalid', () => {
    const now = 1_000_000;
    expect(isTokenValid(null, now)).toBe(false);
    expect(isTokenValid({ value: 'x', expiresAt: now + 30_000 }, now)).toBe(false);
    expect(isTokenValid({ value: 'x', expiresAt: now + 3_600_000 }, now)).toBe(true);
  });
});
