// Which npm dist-tag a version is published under. Prereleases never move `latest`, so `npm install -g shipzy`
// only ever gets a stable release, while `shipzy@beta` and `shipzy@rc` follow their channels.

/** @param {string} version */
export function channelOf(version) {
  const m = /^\d+\.\d+\.\d+(?:-(beta|rc)\.\d+)?$/.exec(version);
  if (!m) throw new Error(`Version ${version} is not a release version (x.y.z, x.y.z-beta.n or x.y.z-rc.n).`);
  return m[1] ?? 'latest';
}
