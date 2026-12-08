#!/usr/bin/env node
// C12: provenance of every character asset the game ships. Writes public/assets/characters/licences.json (machine
// readable) and public/assets/characters/CREDITS.md from the synced CharacterCreator catalogues (hair.json,
// clothing.json, asset_licenses.json), the files tools/sync.mjs copies (avatarAssetFiles), the hats
// (tools/character-hats.mjs) and the wardrobe accessories and facial hair (tools/character-accessories.mjs).
// Run after `npm run sync`: node tools/character-credits.mjs
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { avatarAssetFiles } from '../src/game/avatar-config.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const assets = join(root, 'public', 'avatar-assets');
const out = join(root, 'public', 'assets', 'characters');
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const MAKEHUMAN = { author: 'MakeHuman team (Data Collection AB, Joel Palmius, Jonas Hauquier)', url: 'http://www.makehumancommunity.org',
  repository: 'https://github.com/makehumancommunity/makehuman-assets' };
const CHARACTER_CREATOR = 'CharacterCreator (Kasper Olesen): output/ GLBs, CC0-1.0 per its LICENSE-NOTES.md "Generated files"';

const [hair, clothing, licences, hats, accessories] = await Promise.all([json(join(assets, 'hair.json')), json(join(assets, 'clothing.json')),
  json(join(assets, 'asset_licenses.json')), json(join(out, 'hats.json')), json(join(out, 'accessories.json'))]);
const files = avatarAssetFiles({ hair, clothing });
const entries = [];
const ccLicence = source => (/project-original/i.test(source) ? 'CC0-1.0 (MakeHuman CC0 source + CharacterCreator project-original extension)' : 'CC0-1.0');
entries.push({ file: 'avatar-assets/base_body.glb', kind: 'body', licence: 'CC0-1.0', source: 'MakeHuman hm08 base mesh, targets and game_engine rig',
  ...MAKEHUMAN, via: CHARACTER_CREATOR, modifications: 'Built by CharacterCreator with MPFB 2 in Blender: morph targets baked, skin regions and pore normal generated.',
  includes: licences.filter(item => ['skins', 'eyes', 'eyebrows', 'eyelashes', 'teeth', 'tongue'].includes(item.type))
    .map(item => `${item.type}/${item.asset} (${item.license})`) });
for (const style of hair.styles.filter(style => files.includes(style.file))) {
  entries.push({ file: `avatar-assets/${style.file}`, kind: 'hair', id: style.id, licence: style.license === 'CC0' ? 'CC0-1.0' : style.license,
    source: style.source, ...MAKEHUMAN, via: CHARACTER_CREATOR, modifications: 'Converted to a skinned GLB on the shared skeleton; recoloured at run time.' });
}
for (const item of clothing.items.filter(item => files.includes(item.file))) {
  entries.push({ file: `avatar-assets/${item.file}`, kind: 'clothing', id: item.id, licence: ccLicence(item.license), source: item.source,
    ...MAKEHUMAN, via: CHARACTER_CREATOR, modifications: item.projectOriginal ?? 'Converted to a skinned GLB with tint masks; recoloured at run time.' });
}
for (const [kind, hat] of Object.entries(hats.hats)) {
  const original = /OpenCity original/.test(hat.source);
  entries.push({ file: 'assets/characters/hats.json', kind: 'hat', id: kind, licence: 'CC0-1.0', source: hat.source,
    ...(original ? { author: 'OpenCity contributors', url: null, repository: null, sourceFiles: 'assets-src/characters/police_cap01/' } : MAKEHUMAN),
    modifications: original ? 'Authored by tools/character-hats.mjs in MakeHuman clothes format (.obj/.mhclo/.mhmat).'
      : 'Geometry only (no textures), converted to metres relative to the scalp top by tools/character-hats.mjs; tinted at run time.' });
}
const OPENCITY = { author: 'OpenCity contributors', url: null, repository: null };
for (const [id, item] of Object.entries(accessories.items)) {
  const original = /OpenCity original/.test(item.source);
  const folder = item.source.match(/assets-src\/characters\/[\w-]+/)?.[0];
  entries.push({ file: 'assets/characters/accessories.json', kind: item.slot, id, licence: item.license, source: item.source,
    ...(original ? { ...OPENCITY, sourceFiles: folder ? `${folder}/` : null } : MAKEHUMAN),
    modifications: original ? 'Procedural, by tools/character-accessories.mjs (exported as MakeHuman .obj/.mhclo/.mhmat).'
      : 'Geometry only, refitted to the crown by tools/character-accessories.mjs; tinted at run time.' });
}
entries.push({ file: 'src/vendor/extensions/character-cc/shell.js', kind: 'facial hair', licence: 'CC0-1.0',
  source: 'OpenCity/GameSystems original: skinned shells over the MakeHuman body, procedural strand texture', ...OPENCITY,
  sourceFiles: 'assets-src/characters/facial_hair/', modifications: 'Generated at run time; .obj/.mhmat/.png exports by tools/character-accessories.mjs.' });
entries.push({ file: 'src/vendor/extensions/character-cc/face.js', kind: 'makeup', licence: 'CC0-1.0',
  source: 'OpenCity/GameSystems original: face regions on the MakeHuman hm08 body, tinted at run time', ...OPENCITY, modifications: null });
entries.push({ file: 'src/game/combat/pedestrian-batch.js', kind: 'silhouette', licence: 'CC0-1.0', source: 'OpenCity original procedural far figures',
  author: 'OpenCity contributors', modifications: null });

const ccBy = entries.filter(entry => /CC-BY/i.test(entry.licence));
await writeFile(join(out, 'licences.json'), `${JSON.stringify({ version: 1, generated: 'tools/character-credits.mjs', ccBy: ccBy.length, assets: entries }, null, 1)}\n`);
const row = entry => `| \`${entry.file}\`${entry.id ? ` (${entry.id})` : ''} | ${entry.licence} | ${entry.source} | ${entry.author} | ${entry.modifications ?? '—'} |`;
await writeFile(join(out, 'CREDITS.md'), `# Character asset credits

Generated by \`tools/character-credits.mjs\`; the machine-readable list is [licences.json](licences.json).

Every character asset the game ships is **CC0-1.0**: MakeHuman system assets (body, skin, eyes, hair, clothes, hats),
CharacterCreator's generated GLBs (CC0 where all sources are CC0, see its LICENSE-NOTES.md) and OpenCity's own
procedural and authored work (helmets, caps, glasses, jewellery, facial hair and makeup; sources in MakeHuman format
under \`assets-src/characters/\`). ${ccBy.length ? `${ccBy.length} asset(s) are CC-BY and need the attributions below.` : 'No asset is CC-BY, so no attribution is required; the credits below are given anyway.'}

Thanks to the MakeHuman team and community: ${MAKEHUMAN.url}.

| File | Licence | Source | Author | Modifications |
|---|---|---|---|---|
${entries.map(row).join('\n')}
`);
console.log(`credits: ${entries.length} assets, ${ccBy.length} CC-BY`);
