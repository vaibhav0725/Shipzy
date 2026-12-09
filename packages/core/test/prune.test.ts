import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readManifest, updateManifest, type Deployment } from '../src/manifest.js';
import { prune } from '../src/prune.js';
import { fakeAws } from './fake-aws.js';

const SITE = { bucket: 'sites', kvsArn: 'arn:aws:cloudfront::123456789012:key-value-store/test' } as const;
const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);
let aws: ReturnType<typeof fakeAws>;

/** A deployment id made `minutesAgo` before NOW, in the format the CLI writes. */
function idAt(minutesAgo: number, suffix: string): string {
  const stamp = new Date(NOW - minutesAgo * 60_000).toISOString().replace(/[-:]/g, '').replace(/\..*/, '');
  return `d-${stamp}-${suffix}`;
}

/** Records the deployments (oldest first) and uploads a file for each. */
async function record(project: string, deployments: Deployment[], live: Record<string, string> = {}) {
  await updateManifest(SITE.bucket, project, (m) => {
    m.deployments = deployments;
    m.live = live;
  });
  for (const d of deployments) aws.put(`${project}/${d.id}/index.html`, '<html>');
}

const deployment = (id: string, preview?: number): Deployment => ({ id, createdAt: 't', files: 1, ...(preview ? { preview } : {}) });
const uploaded = (project: string) => [...new Set(aws.keys(`${project}/`).map((k) => k.split('/')[1]))];

beforeEach(() => {
  aws = fakeAws();
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
});

describe('prune', () => {
  it('keeps the newest N production deployments and deletes the rest, records first', async () => {
    const ids = [500, 400, 300, 200, 100].map((m, i) => idAt(m, `00000${i}`));
    await record(
      'demo',
      ids.map((id) => deployment(id)),
      { 'demo.example.com': ids[4]! },
    );

    const result = await prune(SITE, 'demo', { keep: 2, graceMinutes: 60 });

    expect(result).toEqual({ expired: ids.slice(0, 3), orphans: [] });
    expect((await readManifest(SITE.bucket, 'demo')).deployments.map((d) => d.id)).toEqual(ids.slice(3));
    expect(uploaded('demo').sort()).toEqual(ids.slice(3).sort());
  });

  it('never deletes a deployment that is live, in the manifest or in the routing table', async () => {
    const ids = [500, 400, 300, 200].map((m, i) => idAt(m, `00000${i}`));
    await record(
      'demo',
      ids.map((id) => deployment(id)),
      { 'demo.example.com': ids[0]! },
    );
    aws.kvs.set('host:other.example.com', `demo/${ids[1]}`);

    const result = await prune(SITE, 'demo', { keep: 1, graceMinutes: 60 });

    expect(result.expired).toEqual([ids[2]]);
    expect(uploaded('demo').sort()).toEqual([ids[0], ids[1], ids[3]].sort());
  });

  it('does not count previews towards the window, and removes previews that are no longer served', async () => {
    const prod = [idAt(500, 'aaaaa1'), idAt(400, 'aaaaa2')];
    const previewServed = idAt(300, 'bbbbb1');
    const previewOld = idAt(200, 'bbbbb2');
    await record('demo', [deployment(prod[0]!), deployment(previewOld, 7), deployment(prod[1]!), deployment(previewServed, 7)]);
    aws.kvs.set('host:demo-pr-7.preview.example.com', `demo/${previewServed}`);

    const result = await prune(SITE, 'demo', { keep: 2, graceMinutes: 60 });

    expect(result.expired).toEqual([previewOld]);
  });

  it('sweeps unrecorded uploads older than the grace period, and leaves younger ones alone', async () => {
    const kept = idAt(500, 'aaaaa1');
    await record('demo', [deployment(kept)]);
    const oldOrphan = idAt(120, 'ccccc1');
    const freshUpload = idAt(10, 'ccccc2');
    aws.put(`demo/${oldOrphan}/index.html`, '<html>');
    aws.put(`demo/${freshUpload}/index.html`, '<html>');
    aws.put('demo/not-a-deployment/index.html', '<html>');

    const result = await prune(SITE, 'demo', { keep: 10, graceMinutes: 60 });

    expect(result).toEqual({ expired: [], orphans: [oldOrphan] });
    expect(uploaded('demo').sort()).toEqual([kept, freshUpload, 'not-a-deployment'].sort());
  });

  it('only reports what it would delete on a dry run', async () => {
    const ids = [300, 200, 100].map((m, i) => idAt(m, `00000${i}`));
    await record(
      'demo',
      ids.map((id) => deployment(id)),
    );
    const before = aws.keys();

    const result = await prune(SITE, 'demo', { keep: 1, graceMinutes: 60, dryRun: true });

    expect(result.expired).toEqual(ids.slice(0, 2));
    expect(aws.keys()).toEqual(before);
  });

  it('leaves other projects whose names share a prefix untouched', async () => {
    const mine = [idAt(300, 'aaaaa1'), idAt(200, 'aaaaa2')];
    await record(
      'demo',
      mine.map((id) => deployment(id)),
    );
    aws.put(`demo-2/${idAt(300, 'ddddd1')}/index.html`, '<html>');

    await prune(SITE, 'demo', { keep: 1, graceMinutes: 0 });

    expect(aws.keys('demo-2/')).toHaveLength(1);
  });

  it.each([0, -1, 1.5, Number.NaN])('refuses keep = %s', async (keep) => {
    await expect(prune(SITE, 'demo', { keep, graceMinutes: 60 })).rejects.toThrow('--keep');
  });
});
