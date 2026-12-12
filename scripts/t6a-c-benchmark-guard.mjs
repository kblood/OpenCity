import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { run, root, checkedHardware } from './t6a-runner.mjs';

await run('c', 'benchmark-guard', async ({ check }) => {
  await check('benchmark-rejects-swiftshader', () => {
    const result = spawnSync(process.execPath, ['scripts/opencity-gpu-bench.mjs', '--existing-dist', '--angles', 'swiftshader',
      '--tiers', 'high', '--scenarios', 'drive,firefight'], { windowsHide: true, cwd: root, encoding: 'utf8', timeout: 10_000 });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Choose from default, d3d11, vulkan \(got swiftshader\)/);
    const renderer = 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)';
    checkedHardware(renderer);
    return { requestedBackend: 'swiftshader', exitCode: result.status, rejectedRenderer: renderer };
  });
});
