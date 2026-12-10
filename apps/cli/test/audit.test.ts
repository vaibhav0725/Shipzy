import { describe, expect, it, vi } from 'vitest';
import { audit, AUDIT_TAG as WRITTEN_TAG, clientIp } from '../../dashboard/lib/audit';
import { AUDIT_TAG as READ_TAG, parseAuditLine } from '../src/commands/dashboard-host.js';

describe('sign-in audit records', () => {
  it('are read back by the CLI exactly as the dashboard writes them', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    audit({ outcome: 'refused', login: 'mallory', ip: '203.0.113.9', reason: 'not on the allow list' });
    const line = String(log.mock.calls[0]![0]);
    // As it appears in CloudWatch: Lambda puts a timestamp, request id and level in front.
    const entry = parseAuditLine(`2026-12-10T10:00:00.000Z\tabc-123\tINFO\t${line}\n`);
    expect(entry).toMatchObject({ outcome: 'refused', login: 'mallory', ip: '203.0.113.9', reason: 'not on the allow list' });
    expect(entry!.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(READ_TAG).toBe(WRITTEN_TAG);
  });

  it('ignore other log lines and broken records', () => {
    expect(parseAuditLine('START RequestId: abc')).toBeUndefined();
    expect(parseAuditLine(`${READ_TAG} {not json`)).toBeUndefined();
    expect(parseAuditLine(`${READ_TAG} {"outcome":"signed-in"}`)).toBeUndefined();
  });

  it('take the first forwarded address', () => {
    expect(clientIp(new Headers({ 'x-forwarded-for': '203.0.113.9, 10.0.0.1' }))).toBe('203.0.113.9');
    expect(clientIp(new Headers())).toBeUndefined();
  });
});
