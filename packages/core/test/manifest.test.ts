import { PutObjectCommand } from '@aws-sdk/client-s3';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { assertProjectName, listManifestProjects, readManifest, updateManifest } from '../src/manifest.js';
import { fakeAws } from './fake-aws.js';

const BUCKET = 'sites';
let aws: ReturnType<typeof fakeAws>;

beforeEach(() => {
  aws = fakeAws();
  vi.spyOn(Math, 'random').mockReturnValue(0);
});

describe('readManifest', () => {
  it('returns an empty manifest for a project that has none yet', async () => {
    expect(await readManifest(BUCKET, 'demo')).toEqual({ project: 'demo', deployments: [], live: {} });
  });
});

describe('updateManifest', () => {
  it('creates the manifest only if nobody else has (If-None-Match)', async () => {
    await updateManifest(BUCKET, 'demo', (m) => m.deployments.push({ id: 'd-1', createdAt: 't', files: 1 }));
    const put = aws.s3.commandCalls(PutObjectCommand)[0]!.args[0].input as { IfNoneMatch?: string; Key?: string };
    expect(put.IfNoneMatch).toBe('*');
    expect(put.Key).toBe('.deployer/demo.json');
    expect((await readManifest(BUCKET, 'demo')).deployments.map((d) => d.id)).toEqual(['d-1']);
  });

  it('re-reads and applies the change again when another writer got in first, so no update is lost', async () => {
    await updateManifest(BUCKET, 'demo', (m) => m.deployments.push({ id: 'd-1', createdAt: 't', files: 1 }));

    // A competing deploy records d-2 between our read and our write, once.
    let raced = false;
    aws.onBeforePut((key) => {
      if (raced) return;
      raced = true;
      const current = JSON.parse(aws.objects.get(key)!.body);
      current.deployments.push({ id: 'd-2', createdAt: 't', files: 1 });
      aws.put(key, JSON.stringify(current));
    });

    const mutate = vi.fn((m: { deployments: { id: string; createdAt: string; files: number }[] }) =>
      m.deployments.push({ id: 'd-3', createdAt: 't', files: 1 }),
    );
    await updateManifest(BUCKET, 'demo', mutate);

    expect(mutate).toHaveBeenCalledTimes(2);
    expect((await readManifest(BUCKET, 'demo')).deployments.map((d) => d.id)).toEqual(['d-1', 'd-2', 'd-3']);
  });

  it('gives up after the given number of conflicts', async () => {
    await updateManifest(BUCKET, 'demo', () => undefined);
    aws.onBeforePut((key) => aws.put(key, aws.objects.get(key)!.body));
    await expect(updateManifest(BUCKET, 'demo', () => undefined, 3)).rejects.toThrow('PreconditionFailed');
  });
});

describe('listManifestProjects', () => {
  it('lists every project that has a manifest', async () => {
    await updateManifest(BUCKET, 'alpha', () => undefined);
    await updateManifest(BUCKET, 'beta', () => undefined);
    aws.put('alpha/d-1/index.html', '<html>');
    expect(await listManifestProjects(BUCKET)).toEqual(['alpha', 'beta']);
  });
});

describe('assertProjectName', () => {
  it.each(['demo', 'my-app-2', '0day', 'a'.repeat(63)])('accepts %s', (name) => {
    expect(() => assertProjectName(name)).not.toThrow();
  });

  it.each(['', 'Demo', '-demo', 'my_app', 'a/b', '../etc', 'a'.repeat(64)])('refuses %j', (name) => {
    expect(() => assertProjectName(name)).toThrow(/Invalid project name/);
  });
});
