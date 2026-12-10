import { describe, expect, it } from 'vitest';
import { buildEnvironment } from '../src/build.js';

const base = { project: 'demo', id: 'd-20261210T000000-abcdef', source: { type: 'github' as const, repo: 'owner/app', sha: 'abc' } };

describe('buildEnvironment', () => {
  it('passes project variables as Parameter Store references, and lists their names for the build script', () => {
    const vars = buildEnvironment({
      ...base,
      env: [
        { name: 'VITE_API_URL', path: '/deployer/Deployer/demo/production/VITE_API_URL' },
        { name: 'VITE_KEY', path: '/deployer/Deployer/demo/preview/VITE_KEY' },
      ],
    });
    expect(vars).toContainEqual({ name: 'DEPLOY_ENV_NAMES', value: 'VITE_API_URL,VITE_KEY', type: 'PLAINTEXT' });
    expect(vars).toContainEqual({
      name: 'VITE_API_URL',
      value: '/deployer/Deployer/demo/production/VITE_API_URL',
      type: 'PARAMETER_STORE',
    });
  });

  it('sends no list when the project has no variables', () => {
    expect(buildEnvironment(base).map((v) => v.name)).not.toContain('DEPLOY_ENV_NAMES');
  });

  it('marks a preview build', () => {
    expect(buildEnvironment({ ...base, preview: { pr: 7 } })).toContainEqual({ name: 'DEPLOY_PREVIEW_PR', value: '7', type: 'PLAINTEXT' });
  });
});
