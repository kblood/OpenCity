// R3 GPU farm: Unity editor jobs (OpenCityUnity). A unity-editor step runs that repo's tools/unity-run.mjs with the farm
// job id as its job id, so its record is test-results/unity-run/<id>.json in the checkout. When the step built a player
// (Ci.BuildWindows -- --out Builds/<x>), unity-run zipped it to Builds/<x>-<sha10>.zip; publishBuild() hashes that zip,
// puts it in the broker's artifact store (content-addressed; uploads are accepted from the broker host only, which is
// the one PC with the Unity licence) and writes test-results/unity-run/<id>.artifact.json, so a later unity-player job
// runs exactly that build (gpu-run --artifact=<zip>). Used by gpu-run (local editor jobs) and runner.mjs.
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

export const sha256File = file => new Promise((done, fail) => {
  const hash = createHash('sha256');
  createReadStream(file).on('data', chunk => hash.update(chunk)).on('error', fail).on('end', () => done(hash.digest('hex')));
});

/** Uploads an artifact to the broker (content-addressed; a known one is not stored twice). */
export async function uploadArtifact(config, zip, artifact) {
  const response = await fetch(`${config.broker}/artifacts/${artifact.sha256}`, { method: 'PUT', body: createReadStream(zip), duplex: 'half',
    headers: { 'content-type': 'application/zip', 'content-length': String(artifact.bytes), ...(config.secret ? { 'x-farm-secret': config.secret } : {}) },
    signal: AbortSignal.timeout(20 * 60_000) });
  if (!response.ok) throw new Error(`artifact upload: ${response.status} ${(await response.text()).slice(0, 200)}`);
}

/** The player platform a unity-editor step builds (from -buildTarget; Windows by default). */
export const buildPlatform = step => {
  const at = step?.argv?.indexOf('-buildTarget') ?? -1;
  return at >= 0 && step.argv[at + 1] === 'StandaloneLinux64' ? 'linux64' : 'win64';
};

/** unity-run's record of job `id` in checkout `root`, or null. */
export function unityRunRecord(root, id) {
  try { return JSON.parse(readFileSync(join(root, 'test-results', 'unity-run', `${id}.json`), 'utf8')); } catch { return null; }
}

/**
 * Publishes the player that unity-run job `id` built, if it built one: { sha256, name, platform, bytes, uploaded, error,
 * playerBytes, report } (also written to test-results/unity-run/<id>.artifact.json), or null when the job built nothing.
 * A failed upload is reported, not thrown: the build itself succeeded and its zip stays in the checkout's Builds/.
 */
export async function publishBuild({ root, id, config, platform = 'win64', upload = uploadArtifact }) {
  const record = unityRunRecord(root, id);
  const zip = record?.build?.zip;
  if (!zip || !existsSync(zip)) return null;
  const artifact = { sha256: await sha256File(zip), name: basename(zip).replace(/[^\w.-]/g, '_'), platform, bytes: statSync(zip).size };
  let uploaded = false;
  let error = null;
  try { await upload(config, zip, artifact); uploaded = true; } catch (caught) { error = caught.message; }
  const out = { ...artifact, uploaded, error, playerBytes: record.build.playerBytes ?? null, report: record.build.report ?? null };
  mkdirSync(join(root, 'test-results', 'unity-run'), { recursive: true });
  writeFileSync(join(root, 'test-results', 'unity-run', `${id}.artifact.json`), JSON.stringify(out, null, 2));
  return out;
}
