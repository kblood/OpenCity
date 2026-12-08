import assert from 'node:assert/strict';
import test from 'node:test';
import { createQualityGovernor, GOVERNOR, initialTier, pixelRatioFor } from '../src/game/auto-quality.js';

test('AUTO starts discrete GPUs at MEDIUM, integrated at LOW, software at MINIMAL, never HIGH', () => {
  assert.equal(initialTier({ renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3080 Ti (0x00002208) Direct3D11 vs_5_0 ps_5_0, D3D11)' }), 2);
  assert.equal(initialTier({ renderer: 'ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00005917) Direct3D11 vs_5_0 ps_5_0, D3D11)' }), 1);
  assert.equal(initialTier({ renderer: 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x00009A49) Direct3D11 vs_5_0 ps_5_0, D3D11)' }), 1);
  assert.equal(initialTier({ renderer: 'ANGLE (AMD, AMD Radeon(TM) Graphics (0x00001638) Direct3D11 vs_5_0 ps_5_0, D3D11)' }), 1);
  assert.equal(initialTier({ renderer: 'ANGLE (AMD, AMD Radeon RX 6600 (0x000073FF) Direct3D11 vs_5_0 ps_5_0, D3D11)' }), 2);
  assert.equal(initialTier({ renderer: 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)' }), 0);
  assert.equal(initialTier({ renderer: 'NVIDIA GeForce RTX 4060', cores: 4 }), 1, 'a 4-thread CPU starts low');
  assert.equal(initialTier({ renderer: 'NVIDIA GeForce RTX 4060', remembered: 1 }), 1, 'a tier the governor settled on is reused');
  assert.equal(initialTier({ renderer: 'Intel(R) UHD Graphics', remembered: 3 }), 1, 'a remembered tier never raises the start');
});

function play(governor, { ms, interval, from = 0 }) {
  let stepped = null;
  for (let t = from; t < from + ms; t += interval) stepped = governor.frame(t) ?? stepped;
  return stepped;
}

test('the governor steps down one tier after ~3 s of sustained slow frames, and not for a short hitch', () => {
  const steps = [];
  const governor = createQualityGovernor({ tier: 2, onStep: tier => steps.push(tier) });
  governor.setEnabled(true, 0);
  assert.equal(play(governor, { ms: 20_000, interval: 16.7 }), null, '60 fps stays');
  // A one-second hitch at 20 fps inside smooth play: no step.
  play(governor, { from: 20_000, ms: 1000, interval: 50 });
  assert.equal(play(governor, { from: 21_000, ms: 5000, interval: 16.7 }), null, 'a short hitch does not step');
  // Sustained 30 fps: one step down, then a grace period, then another if it is still slow.
  const started = 26_000;
  play(governor, { from: started, ms: 6000, interval: 33.3 });
  assert.deepEqual(steps, [1]);
  assert.equal(governor.tier, 1);
  play(governor, { from: started + 6000, ms: 4000, interval: 33.3 });
  assert.deepEqual(steps, [1], 'grace after a step');
  play(governor, { from: started + 10_000, ms: 6000, interval: 33.3 });
  assert.deepEqual(steps, [1, 0]);
  play(governor, { from: started + 16_000, ms: 20_000, interval: 33.3 });
  assert.deepEqual(steps, [1, 0], 'never below MINIMAL');
});

test('idle gaps and pauses are not slow frames, and a disabled governor never steps', () => {
  const governor = createQualityGovernor({ tier: 2 });
  governor.setEnabled(true, 0);
  // The game renders a frame every 400 ms while idle (render-on-demand): not counted.
  assert.equal(play(governor, { ms: 30_000, interval: 400 }), null);
  const off = createQualityGovernor({ tier: 2 });
  off.setEnabled(false, 0);
  assert.equal(play(off, { ms: 30_000, interval: 40 }), null);
  assert.ok(GOVERNOR.budgetMs > 1000 / 60 && GOVERNOR.budgetMs < 1000 / 30);
});

test('pixel ratio keeps 1080p untouched and caps big windows to the tier budget', () => {
  assert.equal(pixelRatioFor({ width: 1920, height: 1080, deviceRatio: 1, tierRatio: 1.15, budgetPixels: 3e6 }), 1);
  assert.equal(pixelRatioFor({ width: 1920, height: 1080, deviceRatio: 1.25, tierRatio: 1.15, budgetPixels: 3e6 }), 1.15);
  const r = pixelRatioFor({ width: 3840, height: 2160, deviceRatio: 1, tierRatio: 1.15, budgetPixels: 3e6 });
  assert.ok(Math.abs(3840 * 2160 * r * r - 3e6) < 1e3, `4K MEDIUM shades ~3 Mpx (ratio ${r.toFixed(3)})`);
  assert.equal(pixelRatioFor({ width: 3840, height: 2160, deviceRatio: 1.5, tierRatio: 1.6, budgetPixels: Infinity }), 1.5);
});
