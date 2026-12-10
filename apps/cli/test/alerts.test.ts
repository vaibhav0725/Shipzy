import { describe, expect, it } from 'vitest';
import { wantedAlerts } from '../src/commands/init';

describe('wantedAlerts', () => {
  it('keeps the current setting when --alerts is not given', () => {
    expect(wantedAlerts({})).toBeUndefined();
  });

  it('turns alerts off with "off" or "none"', () => {
    expect(wantedAlerts({ alerts: 'off' })).toBe('');
    expect(wantedAlerts({ alerts: 'NONE' })).toBe('');
  });

  it('accepts an email address', () => {
    expect(wantedAlerts({ alerts: ' ops@example.com ' })).toBe('ops@example.com');
  });

  it('refuses anything else', () => {
    expect(() => wantedAlerts({ alerts: 'not-an-email' })).toThrow(/not an email address/);
  });
});
