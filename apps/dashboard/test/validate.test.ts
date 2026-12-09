import { describe, expect, it } from 'vitest';
import * as v from '../lib/validate';

// Every value from the browser goes through these before it becomes a command-line argument.

describe('values that become arguments', () => {
  it.each([
    ['project', v.project, ['demo', 'my-app-2'], ['', 'Demo', '-rf', 'a b', 'a;b', '../x']],
    ['branch', v.branch, ['main', 'feature/login', 'release-1.2'], ['-x', '--upload-pack=evil', 'a..b', 'a b', '']],
    ['envName', v.envName, ['VITE_API_URL', '_X'], ['1ABC', 'A-B', 'AWS_REGION', 'DEPLOY_ID', 'PATH', '-x']],
    ['buildId', v.buildId, ['Deployer-build:0f3a1b2c-1234'], ['-abc:1', 'a b c d', 'x']],
    ['deploymentId', v.deploymentId, ['d-20261028T213343-f4abfb'], ['d-1', '-d-20261028T213343-f4abfb', 'd-20261028T213343-F4ABFB']],
  ] as const)('%s', (_name, check, good, bad) => {
    for (const value of good) expect(check(value)).toBe(value);
    for (const value of bad) expect(() => check(value), value).toThrow(v.InputError);
  });

  it('refuses non-string values', () => {
    for (const value of [undefined, null, 42, {}, ['main']]) expect(() => v.branch(value)).toThrow(v.InputError);
  });
});

describe('host', () => {
  it('lower-cases and drops a trailing dot', () => {
    expect(v.host('App.Example.com.')).toBe('app.example.com');
  });

  it.each(['localhost', '10.0.0.1', 'd123.cloudfront.net', '-a.example.com', 'a_b.example.com', 'a..example.com', `${'a'.repeat(64)}.com`])(
    'refuses %s',
    (value) => {
      expect(() => v.host(value)).toThrow(v.InputError);
    },
  );

  it('accepts a wildcard only as a preview domain', () => {
    expect(() => v.host('*.preview.example.com')).toThrow(v.InputError);
    expect(v.previewDomain('*.Preview.example.com')).toBe('*.preview.example.com');
    expect(v.anyHost('*.preview.example.com')).toBe('*.preview.example.com');
  });
});

describe('repoInput', () => {
  it('never accepts a repository that could be read as an option', () => {
    expect(() => v.repo('-rf/name')).toThrow(v.InputError);
    expect(v.repo('my-org/-odd.name_')).toBe('my-org/-odd.name_');
  });

  it.each([
    ['owner/name', { repo: 'owner/name' }],
    ['owner/name.git', { repo: 'owner/name' }],
    ['https://github.com/owner/name', { repo: 'owner/name' }],
    ['github.com/owner/name.git', { repo: 'owner/name' }],
    ['https://github.com/owner/name/tree/feature/x', { repo: 'owner/name', branch: 'feature' }],
    ['git@github.com:owner/name.git', { repo: 'owner/name' }],
  ])('reads %s', (input, expected) => {
    expect(v.repoInput(input)).toEqual(expected);
  });

  it.each([
    'https://gitlab.com/owner/name',
    'https://github.com/owner',
    'not a repo',
    '-x/name',
    '--upload-pack=evil/name',
    'git@github.com:-x/name.git',
    'https://github.com/-x/name',
    'own_er/name',
  ])('refuses %s', (input) => {
    expect(() => v.repoInput(input)).toThrow(v.InputError);
  });
});

describe('free text and numbers', () => {
  it('keeps an install or build command to a single line', () => {
    expect(v.command('npm ci --legacy-peer-deps', 'The install command')).toBe('npm ci --legacy-peer-deps');
    expect(v.command('', 'The install command')).toBeUndefined();
    expect(() => v.command('npm ci\nrm -rf /', 'The install command')).toThrow(v.InputError);
    expect(() => v.command('x'.repeat(501), 'The install command')).toThrow(v.InputError);
  });

  it('wants an absolute folder path', () => {
    expect(v.absolutePath('/Users/me/app')).toBe('/Users/me/app');
    expect(v.absolutePath('C:\\work\\app')).toBe('C:\\work\\app');
    expect(() => v.absolutePath('app')).toThrow(v.InputError);
    expect(() => v.absolutePath('/a\0b')).toThrow(v.InputError);
  });

  it('bounds numbers', () => {
    expect(v.pullRequest('7')).toBe('7');
    expect(() => v.pullRequest('0')).toThrow(v.InputError);
    expect(() => v.pullRequest('1.5')).toThrow(v.InputError);
    expect(v.keep('20')).toBe('20');
    expect(() => v.keep('1001')).toThrow(v.InputError);
  });

  it('treats only a real true as a set flag', () => {
    expect(v.flag(true)).toBe(true);
    expect(v.flag('true')).toBe(false);
  });
});
