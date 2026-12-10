import { describe, expect, it } from 'vitest';
import { checkNode, checkStackState, checkVersion, judgeGithubToken, looksLikeGithubToken } from '../src/commands/doctor';

describe('doctor checks', () => {
  it('needs Node 20 or newer', () => {
    expect(checkNode('22.3.0').state).toBe('ok');
    expect(checkNode('18.19.0').state).toBe('fail');
  });

  it('judges the stack status', () => {
    expect(checkStackState('Deployer', undefined).state).toBe('fail');
    expect(checkStackState('Deployer', 'UPDATE_COMPLETE').state).toBe('ok');
    expect(checkStackState('Deployer', 'UPDATE_ROLLBACK_COMPLETE').state).toBe('ok');
    expect(checkStackState('Deployer', 'UPDATE_IN_PROGRESS').state).toBe('warn');
    expect(checkStackState('Deployer', 'ROLLBACK_COMPLETE').state).toBe('fail');
  });

  it('warns when the CLI and stack versions differ', () => {
    expect(checkVersion('Deployer', '0.2.0', '0.2.0').state).toBe('ok');
    expect(checkVersion('Deployer', '0.1.0', '0.2.0').state).toBe('warn');
    expect(checkVersion('Deployer', '', '0.2.0').state).toBe('warn');
    expect(checkVersion('Deployer', '', 'dev').state).toBe('ok');
  });

  it('tells a real token from the random value a new stack holds', () => {
    expect(looksLikeGithubToken('ghp_abc')).toBe(true);
    expect(looksLikeGithubToken('github_pat_abc')).toBe(true);
    expect(looksLikeGithubToken('aB3dE5fG7hJ9kL1m')).toBe(false);
  });

  it('reads token scopes from GitHub', () => {
    expect(judgeGithubToken(401, null, null).state).toBe('fail');
    expect(judgeGithubToken(200, null, '2027-01-01 00:00:00 UTC')).toMatchObject({
      state: 'ok',
      detail: expect.stringContaining('fine-grained'),
    });
    expect(judgeGithubToken(200, 'repo, admin:repo_hook', null).state).toBe('ok');
    expect(judgeGithubToken(200, 'repo', null)).toMatchObject({ state: 'warn', detail: expect.stringContaining('admin:repo_hook') });
  });
});
