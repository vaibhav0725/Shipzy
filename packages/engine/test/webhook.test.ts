import { createHmac } from 'node:crypto';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const core = vi.hoisted(() => ({
  listManifestProjects: vi.fn(),
  readManifest: vi.fn(),
  readPreviewBases: vi.fn(),
  startBuild: vi.fn(),
}));
vi.mock('@shipzy/core', async (importOriginal) => ({ ...(await importOriginal<object>()), ...core }));

const { webhook } = await import('../src/webhook.js');

const SECRET = 'test-webhook-secret';
const secrets = mockClient(SecretsManagerClient);
const lambda = mockClient(LambdaClient);

Object.assign(process.env, {
  WEBHOOK_SECRET_ARN: 'arn:secret',
  SITES_BUCKET: 'sites',
  BUILD_PROJECT: 'build',
  STACK_NAME: 'Deployer',
  ENGINE_FUNCTION: 'engine',
});

function event(kind: string, payload: unknown, opts: { signature?: string | null; base64?: boolean } = {}) {
  const body = JSON.stringify(payload);
  const signature = opts.signature === undefined ? `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}` : opts.signature;
  return {
    headers: { 'x-github-event': kind, ...(signature === null ? {} : { 'x-hub-signature-256': signature }) },
    body: opts.base64 ? Buffer.from(body).toString('base64') : body,
    isBase64Encoded: opts.base64 ?? false,
  };
}
const parse = (res: { body: string }) => JSON.parse(res.body);

const github = (repo: string, branch: string, extra = {}) => ({ type: 'github', repo, branch, ...extra });
const projects: Record<string, object> = {};

beforeEach(() => {
  secrets.reset();
  lambda.reset();
  secrets.on(GetSecretValueCommand).resolves({ SecretString: SECRET });
  lambda.on(InvokeCommand).resolves({});
  for (const k of Object.keys(projects)) delete projects[k];
  core.listManifestProjects.mockImplementation(async () => Object.keys(projects));
  core.readManifest.mockImplementation(async (_bucket: string, name: string) => ({
    project: name,
    deployments: [],
    live: {},
    ...projects[name],
  }));
  core.readPreviewBases.mockResolvedValue(['preview.example.com']);
  core.startBuild.mockImplementation(async (_p: string, req: { project: string }) => `build:${req.project}`);
});

const push = (repo = 'Owner/App', ref = 'refs/heads/main', extra = {}) => ({
  ref,
  after: 'abc123',
  repository: { full_name: repo },
  ...extra,
});

describe('signature check', () => {
  it('rejects a request without a signature', async () => {
    const res = await webhook(event('push', push(), { signature: null }));
    expect(res.statusCode).toBe(401);
    expect(core.startBuild).not.toHaveBeenCalled();
  });

  it('rejects a signature made with another secret', async () => {
    const body = JSON.stringify(push());
    const forged = `sha256=${createHmac('sha256', 'wrong').update(body).digest('hex')}`;
    expect((await webhook(event('push', push(), { signature: forged }))).statusCode).toBe(401);
  });

  it.each(['sha1=abc', 'sha256=', 'sha256=zz', 'garbage'])('rejects a malformed signature %j', async (signature) => {
    expect((await webhook(event('push', push(), { signature }))).statusCode).toBe(401);
  });

  it('checks the signature against the decoded body of a base64 request', async () => {
    projects.app = { source: github('owner/app', 'main') };
    const res = await webhook(event('push', push(), { base64: true }));
    expect(res.statusCode).toBe(202);
    expect(core.startBuild).toHaveBeenCalledTimes(1);
  });
});

describe('events', () => {
  it('answers ping', async () => {
    const res = await webhook(event('ping', { zen: 'hi' }));
    expect(res.statusCode).toBe(200);
    expect(parse(res)).toMatchObject({ message: 'pong' });
  });

  it('ignores other event kinds', async () => {
    const res = await webhook(event('issues', {}));
    expect(res.statusCode).toBe(202);
    expect(parse(res).ignored).toMatch(/issues/);
  });
});

describe('push', () => {
  it('builds every project connected to that repo and branch, at the pushed commit', async () => {
    projects.app = { source: github('owner/app', 'main', { host: 'app.example.com', buildCommand: 'npm run build:prod' }) };
    projects.docs = { source: github('owner/app', 'main') };
    projects.staging = { source: github('owner/app', 'develop') };
    projects.other = { source: github('owner/other', 'main') };
    projects.local = {};

    const res = await webhook(event('push', push()));

    expect(res.statusCode).toBe(202);
    expect(
      parse(res)
        .started.map((s: { project: string }) => s.project)
        .sort(),
    ).toEqual(['app', 'docs']);
    const app = core.startBuild.mock.calls.find((c) => c[1].project === 'app')![1];
    expect(app).toMatchObject({
      hosts: ['app.example.com'],
      buildCommand: 'npm run build:prod',
      source: { type: 'github', repo: 'Owner/App', sha: 'abc123' },
    });
    expect(app.preview).toBeUndefined();
  });

  it('ignores a deleted branch and a tag', async () => {
    projects.app = { source: github('owner/app', 'main') };
    expect(parse(await webhook(event('push', push('owner/app', 'refs/heads/main', { deleted: true })))).ignored).toBeDefined();
    expect(parse(await webhook(event('push', push('owner/app', 'refs/tags/v1'))))).toMatchObject({ ignored: 'not a branch update' });
    expect(core.startBuild).not.toHaveBeenCalled();
  });

  it('says so when nothing is connected', async () => {
    const res = await webhook(event('push', push()));
    expect(parse(res).ignored).toMatch(/no project/);
  });

  it('answers 400 to a signed body that is not JSON', async () => {
    const body = 'not json';
    const res = await webhook({
      headers: { 'x-github-event': 'push', 'x-hub-signature-256': `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}` },
      body,
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('pull requests', () => {
  const pr = (action: string, headRepo: string | null = 'owner/app', base = 'main') => ({
    action,
    number: 7,
    pull_request: { number: 7, head: { sha: 'def456', repo: headRepo === null ? null : { full_name: headRepo } }, base: { ref: base } },
    repository: { full_name: 'owner/app' },
  });

  beforeEach(() => {
    projects.app = { source: github('owner/app', 'main', { previews: true }) };
    projects.nopreview = { source: github('owner/app', 'main') };
  });

  it.each(['opened', 'reopened', 'synchronize'])('builds a preview when a pull request is %s', async (action) => {
    const res = await webhook(event('pull_request', pr(action)));
    expect(parse(res).previews).toEqual([{ project: 'app', buildId: 'build:app' }]);
    expect(core.startBuild.mock.calls[0]![1]).toMatchObject({ preview: { pr: 7 }, source: { sha: 'def456' } });
  });

  it.each([
    ['a fork', 'someone/app'],
    ['a deleted fork', null],
  ])('never builds a pull request from %s', async (_label, head) => {
    const res = await webhook(event('pull_request', pr('opened', head)));
    expect(parse(res).ignored).toMatch(/forks/);
    expect(core.startBuild).not.toHaveBeenCalled();
  });

  it('ignores a pull request against another branch', async () => {
    const res = await webhook(event('pull_request', pr('opened', 'owner/app', 'release')));
    expect(parse(res).ignored).toMatch(/no project builds previews/);
  });

  it('ignores actions that do not change the code', async () => {
    const res = await webhook(event('pull_request', pr('labeled')));
    expect(parse(res).ignored).toMatch(/labeled/);
  });

  it('does nothing until a preview domain is set up', async () => {
    core.readPreviewBases.mockResolvedValue([]);
    const res = await webhook(event('pull_request', pr('opened')));
    expect(parse(res).ignored).toMatch(/no preview domain/);
  });

  it('removes the preview through the engine when the pull request is closed, even from a fork', async () => {
    const res = await webhook(event('pull_request', pr('closed', 'someone/app')));
    expect(parse(res).previews).toEqual([{ project: 'app', removed: true }]);
    const payload = JSON.parse(Buffer.from(lambda.commandCalls(InvokeCommand)[0]!.args[0].input.Payload as Uint8Array).toString());
    expect(payload).toEqual({ action: 'preview-remove', project: 'app', pr: 7 });
  });

  it('reports a failed removal instead of answering success', async () => {
    lambda.on(InvokeCommand).resolves({ FunctionError: 'Unhandled', Payload: Buffer.from('boom') });
    await expect(webhook(event('pull_request', pr('closed')))).rejects.toThrow(/Removing the preview of app#7 failed: boom/);
  });
});
