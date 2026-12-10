import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JavaScript release script without type declarations
import { channelOf } from '../../../scripts/release/channel.mjs';

describe('release channels', () => {
  it('maps a version to its npm dist-tag', () => {
    expect(channelOf('0.1.0-beta.2')).toBe('beta');
    expect(channelOf('0.2.0-rc.1')).toBe('rc');
    expect(channelOf('1.0.0')).toBe('latest');
  });

  it('refuses versions that are not on a channel', () => {
    expect(() => channelOf('1.0.0-alpha.1')).toThrow(/not a release version/);
    expect(() => channelOf('1.0')).toThrow();
  });
});
