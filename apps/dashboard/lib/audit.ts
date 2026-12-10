// A record of every sign-in attempt and sign-out on the hosted dashboard, written to the web function's log
// (CloudWatch, kept 14 days). `shipzy dashboard --sign-ins` reads it back. Each record is one line: the tag, then JSON.
// No token, cookie or GitHub data beyond the username is ever written.

export const AUDIT_TAG = 'SHIPZY_AUDIT';

/** 'rate-limited' is written by the web function itself (apps/cli/src/hosted/web.ts), before the request reaches here. */
export type AuditOutcome = 'signed-in' | 'refused' | 'failed' | 'signed-out' | 'rate-limited';

export interface AuditRecord {
  outcome: AuditOutcome;
  /** GitHub username, when known */
  login?: string;
  /** the address the request came from (the first X-Forwarded-For entry) */
  ip?: string;
  /** why a sign-in failed or was refused */
  reason?: string;
}

export function clientIp(headers: Headers): string | undefined {
  const first = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return first || undefined;
}

export function audit(record: AuditRecord): void {
  console.log(`${AUDIT_TAG} ${JSON.stringify({ at: new Date().toISOString(), ...record })}`);
}
