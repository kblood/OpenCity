// Compares two scratch-smoke `ab` runs (scratch system on vs --scratches=off) pixel by pixel: unscratched paint must be identical.
//   node scripts/scratch-ab.mjs test-results/scratch/ab-on test-results/scratch/ab-off
import { gpuGuard } from './gpu-guard.mjs';
gpuGuard(import.meta.url);
import { readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import puppeteer from 'puppeteer-core';
import './lib/polling-floor.mjs';

const [a, b] = process.argv.slice(2).map(dir => resolve(dir));
const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const names = readdirSync(a).filter(name => name.startsWith('ab-') && name.endsWith('.png') && !name.endsWith('-diff.png'));
assert.ok(names.length, 'No A/B screenshots found');
for (const name of names) assert.ok(existsSync(resolve(b, name)), 'Missing matching screenshot: ' + name);
const browser = await puppeteer.launch({ executablePath: chrome, headless: true });
try {
  const page = await browser.newPage();
  let worst = 0;
  for (const name of names) {
    const images = [a, b].map(dir => readFileSync(resolve(dir, name)).toString('base64'));
    const result = await page.evaluate(async images => {
      const load = async data => {
        const response = await fetch(`data:image/png;base64,${data}`);
        const bitmap = await createImageBitmap(await response.blob());
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const context = canvas.getContext('2d');
        context.drawImage(bitmap, 0, 0);
        return context.getImageData(0, 0, bitmap.width, bitmap.height);
      };
      const [x, y] = await Promise.all(images.map(load));
      if (x.width !== y.width || x.height !== y.height) throw new Error('Screenshot dimensions differ');
      let sum = 0, max = 0, over = 0, count = 0;
      for (let i = 0; i < x.data.length; i += 4) {
        const d = Math.max(Math.abs(x.data[i] - y.data[i]), Math.abs(x.data[i + 1] - y.data[i + 1]), Math.abs(x.data[i + 2] - y.data[i + 2]));
        sum += d; max = Math.max(max, d); if (d > 8) over++; count++;
      }
      const out = new OffscreenCanvas(x.width, x.height), octx = out.getContext('2d'), image = octx.createImageData(x.width, x.height);
      for (let i = 0; i < x.data.length; i += 4) { const d = Math.max(Math.abs(x.data[i] - y.data[i]), Math.abs(x.data[i + 1] - y.data[i + 1]), Math.abs(x.data[i + 2] - y.data[i + 2])); image.data.set([d > 8 ? 255 : x.data[i] / 3, d > 8 ? 0 : x.data[i + 1] / 3, d > 8 ? 0 : x.data[i + 2] / 3, 255], i); }
      octx.putImageData(image, 0, 0);
      const blob = await out.convertToBlob({ type: 'image/png' }), bytes = new Uint8Array(await blob.arrayBuffer());
      let text = ''; for (const byte of bytes) text += String.fromCharCode(byte);
      return { mean: sum / count, max, overPct: 100 * over / count, diff: btoa(text) };
    }, images);
    worst = Math.max(worst, result.overPct);
    writeFileSync(resolve(a, name.replace('.png', '-diff.png')), Buffer.from(result.diff, 'base64'));
    console.log(name.padEnd(34), `mean ${result.mean.toFixed(3)}  max ${result.max}  pixels >8: ${result.overPct.toFixed(3)}%`);
  }
  console.log(`worst: ${worst.toFixed(3)}% of pixels differ by more than 8/255`);
} finally {
  await browser.close();
}
