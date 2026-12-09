import { describe, expect, it } from 'vitest';
import { parseRepoInput, REPO_RE } from '../src/github.js';

describe('REPO_RE', () => {
  it.each(['owner/name', 'my-org/my.repo_2', 'a/b', 'Owner1/-name'])('accepts %s', (repo) => {
    expect(REPO_RE.test(repo)).toBe(true);
  });

  it.each(['-owner/name', '--flag=x/y', 'own_er/name', 'owner/', '/name', 'owner/name/extra', `${'a'.repeat(40)}/name`])(
    'refuses %s',
    (repo) => {
      expect(REPO_RE.test(repo)).toBe(false);
    },
  );
});

describe('parseRepoInput', () => {
  it.each([
    ['owner/name', { repo: 'owner/name' }],
    ['owner/name.git', { repo: 'owner/name' }],
    ['https://github.com/owner/name', { repo: 'owner/name', branch: undefined }],
    ['https://github.com/owner/name/tree/release%2F1.2', { repo: 'owner/name', branch: 'release/1.2' }],
    ['git@github.com:owner/name.git', { repo: 'owner/name' }],
  ])('reads %s', (input, expected) => {
    expect(parseRepoInput(input)).toEqual(expected);
  });

  it.each(['-x/name', 'git@github.com:-x/name.git', 'https://github.com/-x/name', 'https://gitlab.com/owner/name', 'github.com/owner'])(
    'refuses %s',
    (input) => {
      expect(() => parseRepoInput(input)).toThrow();
    },
  );
});
