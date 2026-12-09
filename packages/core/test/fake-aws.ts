import {
  CloudFrontKeyValueStoreClient,
  DeleteKeyCommand,
  DescribeKeyValueStoreCommand,
  ListKeysCommand,
} from '@aws-sdk/client-cloudfront-keyvaluestore';
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { mockClient } from 'aws-sdk-client-mock';

const s3Mock = mockClient(S3Client);
const kvsMock = mockClient(CloudFrontKeyValueStoreClient);

const s3Error = (name: string, status: number) => Object.assign(new Error(name), { name, $metadata: { httpStatusCode: status } });

/**
 * A small in-memory S3 bucket and KeyValueStore, enough for the manifest, object and prune code: conditional writes
 * (IfMatch / IfNoneMatch) behave as S3's do, and listing supports prefixes and a "/" delimiter.
 */
export function fakeAws() {
  const objects = new Map<string, { body: string; etag: string }>();
  const kvs = new Map<string, string>();
  let version = 0;
  /** Called before every conditional write; lets a test slip in a competing write. */
  let beforePut: ((key: string) => void) | undefined;

  const put = (key: string, body: string) => objects.set(key, { body, etag: `"v${++version}"` });

  s3Mock.reset();
  kvsMock.reset();

  s3Mock.on(GetObjectCommand).callsFake(async ({ Key }) => {
    const o = objects.get(Key);
    if (!o) throw s3Error('NoSuchKey', 404);
    return { ETag: o.etag, Body: { transformToString: async () => o.body } };
  });

  s3Mock.on(PutObjectCommand).callsFake(async ({ Key, Body, IfMatch, IfNoneMatch }) => {
    beforePut?.(Key);
    const current = objects.get(Key);
    if (IfNoneMatch === '*' && current) throw s3Error('PreconditionFailed', 412);
    if (IfMatch !== undefined && current?.etag !== IfMatch) throw s3Error('PreconditionFailed', 412);
    put(Key, String(Body));
    return {};
  });

  s3Mock.on(ListObjectsV2Command).callsFake(async ({ Prefix = '', Delimiter }) => {
    const keys = [...objects.keys()].filter((k) => k.startsWith(Prefix)).sort();
    if (!Delimiter) return { Contents: keys.map((Key) => ({ Key })) };
    const prefixes = new Set<string>();
    const contents: { Key: string }[] = [];
    for (const k of keys) {
      const rest = k.slice(Prefix.length);
      const cut = rest.indexOf(Delimiter);
      if (cut === -1) contents.push({ Key: k });
      else prefixes.add(Prefix + rest.slice(0, cut + 1));
    }
    return { Contents: contents, CommonPrefixes: [...prefixes].map((p) => ({ Prefix: p })) };
  });

  s3Mock.on(DeleteObjectsCommand).callsFake(async ({ Delete }) => {
    for (const { Key } of Delete.Objects) objects.delete(Key);
    return {};
  });

  kvsMock.on(DescribeKeyValueStoreCommand).resolves({ ETag: 'etag' });
  kvsMock.on(ListKeysCommand).callsFake(async () => ({ Items: [...kvs].map(([Key, Value]) => ({ Key, Value })) }));
  kvsMock.on(DeleteKeyCommand).callsFake(async ({ Key }) => {
    kvs.delete(Key);
    return {};
  });

  return {
    objects,
    kvs,
    s3: s3Mock,
    put,
    /** keys of the objects stored under a prefix */
    keys: (prefix = '') => [...objects.keys()].filter((k) => k.startsWith(prefix)).sort(),
    onBeforePut(fn: ((key: string) => void) | undefined) {
      beforePut = fn;
    },
  };
}
