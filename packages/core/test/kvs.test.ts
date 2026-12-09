import {
  CloudFrontKeyValueStoreClient,
  DeleteKeyCommand,
  DescribeKeyValueStoreCommand,
  GetKeyCommand,
  ListKeysCommand,
  PutKeyCommand,
} from '@aws-sdk/client-cloudfront-keyvaluestore';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteMode, getRoute, listRoutes, setRoute } from '../src/kvs.js';

const ARN = 'arn:aws:cloudfront::123456789012:key-value-store/test';
const kvs = mockClient(CloudFrontKeyValueStoreClient);

const conflict = () => Object.assign(new Error('Pre-Condition failed'), { name: 'ValidationException' });
const notFound = () => Object.assign(new Error('not found'), { name: 'ResourceNotFoundException' });

/** Runs a call that sleeps between retries, letting fake time pass until it settles. */
async function settle<T>(promise: Promise<T>): Promise<T> {
  const outcome = promise.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  await vi.runAllTimersAsync();
  const result = await outcome;
  if ('error' in result) throw result.error;
  return result.value;
}

beforeEach(() => {
  kvs.reset();
  vi.useFakeTimers();
  let etag = 0;
  kvs.on(DescribeKeyValueStoreCommand).callsFake(async () => ({ ETag: `etag-${++etag}` }));
});
afterEach(() => vi.useRealTimers());

describe('setRoute', () => {
  it('writes host:<hostname> in lower case with the current ETag', async () => {
    kvs.on(PutKeyCommand).resolves({});
    await settle(setRoute(ARN, 'App.Example.com', 'demo/d-1'));
    const put = kvs.commandCalls(PutKeyCommand)[0]!.args[0].input;
    expect(put).toEqual({ KvsARN: ARN, Key: 'host:app.example.com', Value: 'demo/d-1', IfMatch: 'etag-1' });
  });

  it('re-reads the ETag and tries again after a conflicting write', async () => {
    kvs.on(PutKeyCommand).rejectsOnce(conflict()).rejectsOnce(conflict()).resolves({});
    await settle(setRoute(ARN, 'app.example.com', 'demo/d-1'));
    const etags = kvs.commandCalls(PutKeyCommand).map((c) => c.args[0].input.IfMatch);
    expect(etags).toEqual(['etag-1', 'etag-2', 'etag-3']);
  });

  it('gives up after 15 conflicting attempts', async () => {
    kvs.on(PutKeyCommand).rejects(conflict());
    await expect(settle(setRoute(ARN, 'app.example.com', 'demo/d-1'))).rejects.toThrow(/Pre-Condition/);
    expect(kvs.commandCalls(PutKeyCommand)).toHaveLength(15);
  });

  it('does not retry other errors', async () => {
    kvs.on(PutKeyCommand).rejects(Object.assign(new Error('denied'), { name: 'AccessDeniedException' }));
    await expect(settle(setRoute(ARN, 'app.example.com', 'demo/d-1'))).rejects.toThrow('denied');
    expect(kvs.commandCalls(PutKeyCommand)).toHaveLength(1);
  });
});

describe('getRoute', () => {
  it('returns the target of a routed host', async () => {
    kvs.on(GetKeyCommand, { Key: 'host:app.example.com' }).resolves({ Value: 'demo/d-1' });
    expect(await getRoute(ARN, 'APP.example.com')).toBe('demo/d-1');
  });

  it('returns undefined for a host with no route', async () => {
    kvs.on(GetKeyCommand).rejects(notFound());
    expect(await getRoute(ARN, 'nobody.example.com')).toBeUndefined();
  });
});

describe('listRoutes', () => {
  it('pages through the store and keeps only host keys', async () => {
    kvs
      .on(ListKeysCommand)
      .resolvesOnce({
        Items: [
          { Key: 'host:a.example.com', Value: 'a/d-1' },
          { Key: 'mode:a/d-1', Value: 'html' },
        ],
        NextToken: 'next',
      })
      .resolvesOnce({ Items: [{ Key: 'host:b.example.com', Value: 'b/d-2' }] });
    expect(await listRoutes(ARN)).toEqual([
      { host: 'a.example.com', target: 'a/d-1' },
      { host: 'b.example.com', target: 'b/d-2' },
    ]);
    expect(kvs.commandCalls(ListKeysCommand)[1]!.args[0].input.NextToken).toBe('next');
  });
});

describe('deleteMode', () => {
  it('is safe to repeat when the key is already gone', async () => {
    kvs.on(DeleteKeyCommand).rejects(notFound());
    await expect(settle(deleteMode(ARN, 'demo/d-1'))).resolves.toBeUndefined();
  });
});
