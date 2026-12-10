import { NextRequest, NextResponse } from 'next/server';
import { audit, clientIp } from '@/lib/audit';
import { readSession, SESSION_COOKIE } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export function POST(req: NextRequest) {
  const login = readSession(req.cookies.get(SESSION_COOKIE)?.value);
  if (login) audit({ outcome: 'signed-out', login, ip: clientIp(req.headers) });
  const res = NextResponse.redirect(new URL('/auth/signed-out', `https://${req.headers.get('host')}`), 303);
  res.cookies.set(SESSION_COOKIE, '', { path: '/', maxAge: 0, httpOnly: true, secure: true, sameSite: 'lax' });
  return res;
}
