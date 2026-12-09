#!/usr/bin/env node
// Checks (or fixes) the `duration` of every radio clip in public/audio/radio/stations.json.
//
//   node tools/radio-durations.mjs           report clips whose duration is wrong or unreadable (exit 1 if any)
//   node tools/radio-durations.mjs --write   rewrite the manifest with the measured durations
//
// Reads Ogg Vorbis and Ogg Opus directly (the last page's granule position). Other formats (.mp3, .m4a)
// are skipped: give them a duration from ffprobe or list an .ogg/.opus source first, since the first
// source is the one measured.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Seconds in an Ogg Vorbis or Opus file, or null for anything else. */
export function oggDuration(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at, text) => [...text].every((letter, i) => bytes[at + i] === letter.charCodeAt(0));
  if (!tag(0, 'OggS')) return null;
  const segments = bytes[26];
  const body = 27 + segments;
  let rate, skip = 0;
  if (tag(body, '\x01vorbis')) rate = view.getUint32(body + 12, true);
  else if (tag(body, 'OpusHead')) { rate = 48000; skip = view.getUint16(body + 10, true); }
  else return null;
  for (let at = bytes.length - 14; at > 0; at--) {
    if (!tag(at, 'OggS')) continue;
    const granule = Number(view.getBigInt64(at + 6, true));
    if (granule < 0) continue;
    return (granule - skip) / rate;
  }
  return null;
}

function main() {
  const manifest = resolve(dirname(fileURLToPath(import.meta.url)), '../public/audio/radio/stations.json');
  const root = dirname(manifest), write = process.argv.includes('--write');
  const data = JSON.parse(readFileSync(manifest, 'utf8'));
  let bad = 0;
  for (const station of data.stations ?? []) {
    for (const key of ['tracks', 'dj', 'ads']) {
      for (const clip of station[key] ?? []) {
        const file = resolve(root, [].concat(clip.src)[0]);
        let seconds = null;
        try { seconds = oggDuration(readFileSync(file)); } catch (error) { console.error(file + ': ' + error.message); }
        if (seconds === null) { console.warn(`${station.id}/${key}: ${clip.title}: cannot measure ${file}`); bad++; continue; }
        const measured = Math.round(seconds * 1000) / 1000;
        if (Math.abs(measured - clip.duration) > .05) {
          console.log(`${station.id}/${key}: ${clip.title}: manifest ${clip.duration}s, file ${measured}s`);
          if (write) clip.duration = measured; else bad++;
        }
      }
    }
  }
  if (write) { writeFileSync(manifest, JSON.stringify(data, null, 2) + '\n'); console.log('manifest updated'); }
  else if (bad) process.exitCode = 1;
  else console.log('all durations match');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
