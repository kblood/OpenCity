// R5: the build label and the "What's new" list (tools/build-info.mjs, src/game/build-info.js).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { milestoneFor, parseMilestoneDoc, resolveBuildInfo } from '../tools/build-info.mjs';
import { buildInfoSection, buildLabel } from '../src/game/build-info.js';

const root = new URL('../', import.meta.url).pathname.replace(/^\/(\w:)/, '$1');

test('parseMilestoneDoc reads the heading and the bullets, with lane ids and landed marks', () => {
  const doc = parseMilestoneDoc('# 0.2 — Rettelser\n\nIntro\n\n- [x] **P1** Mindre lag\n- [ ] **B11** Biler i fart\n- Plain\n* [X] **M1-E** Maling\n');
  assert.equal(doc.title, '0.2 — Rettelser');
  assert.deepEqual(doc.items, [
    { id: 'P1', done: true, text: 'Mindre lag' },
    { id: 'B11', done: false, text: 'Biler i fart' },
    { id: null, done: null, text: 'Plain' },
    { id: 'M1-E', done: true, text: 'Maling' },
  ]);
  assert.deepEqual(parseMilestoneDoc(null), { title: '', items: [] });
});

test('every docs/milestones/<ver>.md parses into a non-empty list with lane ids', () => {
  for (const ver of ['0.2', '0.3', '0.4']) {
    const { title, items } = parseMilestoneDoc(readFileSync(`${root}docs/milestones/${ver}.md`, 'utf8'));
    assert.ok(title.startsWith(ver), `${ver}.md has a heading`);
    assert.ok(items.length >= 5, `${ver}.md lists lanes`);
    assert.ok(items.every(item => item.id), `${ver}.md: every bullet names its lane`);
  }
});

test('the milestone comes from the env, a milestone branch, or (on master) docs/milestones/master.txt', () => {
  assert.equal(milestoneFor({ env: { OPENCITY_MILESTONE: '0.9' }, branch: 'milestone/0.2' }), '0.9');
  assert.equal(milestoneFor({ branch: 'milestone/0.2' }), '0.2');
  assert.equal(milestoneFor({ branch: 'master', masterMilestone: '0.3' }), '0.3');
  assert.equal(milestoneFor({ branch: 'master' }), 'dev');
  assert.equal(milestoneFor({ branch: 'r5/work', masterMilestone: '0.3' }), 'dev');
  assert.equal(milestoneFor({ branch: '' }), 'dev');
});

test('resolveBuildInfo honours the env a clean export is built with', () => {
  const info = resolveBuildInfo({ root, env: { OPENCITY_MILESTONE: '0.2', OPENCITY_BUILD_SHA: '3f3d43c', OPENCITY_BUILD_DATE: '2026-12-05', OPENCITY_BRANCH: 'milestone/0.2' } });
  assert.equal(info.milestone, '0.2');
  assert.equal(info.sha, '3f3d43c');
  assert.equal(info.date, '2026-12-05');
  assert.ok(info.title.startsWith('0.2'));
  assert.ok(info.whatsNew.some(item => item.id === 'P1'));
  assert.equal(buildLabel(info), '0.2 · 3f3d43c · 2026-12-05');
});

test('the pause menu footer shows the label and the list, and marks lanes that have not landed', () => {
  const made = [];
  const doc = { createElement: tag => { const element = { tag, children: [], dataset: {}, append(...c) { this.children.push(...c); } }; made.push(element); return element; } };
  const info = { milestone: '0.2', sha: 'abc1234', date: '2026-12-05', title: '0.2 — x', whatsNew: [{ id: 'P1', done: true, text: 'a' }, { id: 'B11', done: false, text: 'b' }] };
  const footer = buildInfoSection(doc, info);
  assert.equal(footer.children[0].textContent, 'OpenCity 0.2 · abc1234 · 2026-12-05');
  const items = made.filter(element => element.tag === 'li');
  assert.deepEqual(items.map(item => item.textContent), ['P1 · a', '○ B11 · b']);
  assert.deepEqual(items.map(item => item.dataset.done), ['true', 'false']);
  assert.equal(buildInfoSection(doc, { ...info, whatsNew: [] }).children.length, 1);
});
