import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { detectProject, detectRouting, findOutputDir, hintForBuildFailure } from '../src/framework.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'shipzy-framework-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function files(entries: Record<string, string>) {
  for (const [name, content] of Object.entries(entries)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
}
const pkg = (deps: Record<string, string>, dev: Record<string, string> = {}) =>
  JSON.stringify({ name: 'app', scripts: { build: 'x' }, dependencies: deps, devDependencies: dev });

describe('detectProject', () => {
  it('recognises Vite, even as a dev dependency', () => {
    files({ 'package.json': pkg({ react: '19' }, { vite: '7' }) });
    expect(detectProject(dir)).toMatchObject({ framework: 'vite', outputDirs: ['dist', 'build'] });
  });

  it('recognises Create React App', () => {
    files({ 'package.json': pkg({ react: '19', 'react-scripts': '5' }) });
    expect(detectProject(dir)).toMatchObject({ framework: 'create-react-app', outputDirs: ['build', 'dist'] });
  });

  it('falls back to plain React', () => {
    files({ 'package.json': pkg({ react: '19' }) });
    expect(detectProject(dir).framework).toBe('react');
  });

  it('refuses a project without React', () => {
    files({ 'package.json': pkg({ vue: '3' }) });
    expect(() => detectProject(dir)).toThrow(/no "react" dependency/);
  });

  it('refuses a folder without package.json', () => {
    expect(() => detectProject(dir)).toThrow(/No package.json/);
  });

  describe('Next.js', () => {
    it.each(['next.config.mjs', 'next.config.ts', 'next.config.js'])('accepts a static export in %s', (config) => {
      files({
        'package.json': pkg({ next: '16', react: '19' }),
        [config]: "export default { output: 'export', images: { unoptimized: true } };",
      });
      expect(detectProject(dir)).toMatchObject({ framework: 'next-static', outputDirs: ['out'] });
    });

    it('refuses a project with no next.config', () => {
      files({ 'package.json': pkg({ next: '16', react: '19' }) });
      expect(() => detectProject(dir)).toThrow(/not set up for a static export \(no next.config file\)/);
    });

    it('refuses a config whose output: export is commented out', () => {
      files({
        'package.json': pkg({ next: '16', react: '19' }),
        'next.config.mjs': 'export default {\n  // output: \'export\',\n  /* output: "export" */\n};',
      });
      expect(() => detectProject(dir)).toThrow(/has no output: 'export'/);
    });

    it('is not fooled by a URL in the config', () => {
      files({
        'package.json': pkg({ next: '16', react: '19' }),
        'next.config.mjs': "export default { output: 'export', basePath: '', assetPrefix: 'https://cdn.example.com' };",
      });
      expect(detectProject(dir).framework).toBe('next-static');
    });

    it.each([
      ['middleware.ts', /middleware does not run/],
      ['src/proxy.js', /middleware does not run/],
      ['pages/api/hello.ts', /API routes need a server/],
      ['src/pages/api/hello.ts', /API routes need a server/],
    ])('refuses a static export that has %s', (file, message) => {
      files({ 'package.json': pkg({ next: '16', react: '19' }), 'next.config.mjs': "export default { output: 'export' };", [file]: '' });
      expect(() => detectProject(dir)).toThrow(message);
    });
  });
});

describe('findOutputDir', () => {
  it('picks the first folder in order that holds an index.html', () => {
    files({ 'package.json': pkg({ react: '19' }, { vite: '7' }), 'dist/other.html': '', 'build/index.html': '' });
    expect(findOutputDir(dir, detectProject(dir))).toBe(join(dir, 'build'));
  });

  it('says what it expected when nothing was built', () => {
    files({ 'package.json': pkg({ react: '19' }, { vite: '7' }) });
    expect(() => findOutputDir(dir, detectProject(dir))).toThrow('expected dist/index.html or build/index.html');
  });
});

describe('detectRouting', () => {
  const next = { framework: 'next-static', label: 'Next.js', outputDirs: ['out'] } as const;

  it('is a single-page app for anything but a Next.js export', () => {
    expect(detectRouting(dir, { framework: 'vite', label: 'Vite', outputDirs: ['dist'] })).toBeUndefined();
  });

  it('is "html" for an export with one file per route', () => {
    files({ 'index.html': '', 'about.html': '', '_next/static/index.html': '' });
    expect(detectRouting(dir, next)).toBe('html');
  });

  it('is "dir" for an export with trailingSlash', () => {
    files({ 'index.html': '', 'about/index.html': '' });
    expect(detectRouting(dir, next)).toBe('dir');
  });
});

describe('hintForBuildFailure', () => {
  it('suggests a looser install for ERESOLVE', () => {
    expect(hintForBuildFailure('npm ERR! code ERESOLVE')).toContain('--legacy-peer-deps');
  });

  it('explains unoptimized images', () => {
    expect(hintForBuildFailure('Image Optimization using the default loader is not compatible with export')).toContain('unoptimized: true');
  });

  it('adds nothing for an unknown failure', () => {
    expect(hintForBuildFailure('SyntaxError: Unexpected token')).toBe('');
  });
});
