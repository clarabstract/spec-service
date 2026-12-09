// The breaking-change checker, against the example service and a small
// library: each kind of change gets the verdict its kind reference gives it.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { folderReader } from 'review-viewer/readers.mjs';
import { classifyChanges, main } from '../breaking-changes.mjs';

const EXAMPLE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../references/example/room-booking-service');
const temps = [];
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

function copy(from = EXAMPLE) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'spec-breaking-'));
  temps.push(dir);
  cpSync(from, dir, { recursive: true });
  return dir;
}
const edit = (dir, rel, fn) => writeFileSync(path.join(dir, rel), fn(readFileSync(path.join(dir, rel), 'utf8')));
const editYaml = (dir, rel, fn) => edit(dir, rel, (t) => { const d = YAML.parse(t); fn(d); return YAML.stringify(d); });
const classify = (dir) => classifyChanges(folderReader(EXAMPLE), folderReader(dir), dir);
const verdictOf = (r, ref) => r.changes.filter((c) => c.ref === ref).map((c) => c.verdict);

test('no change: no verdicts, effect none', () => {
  const r = classify(copy());
  assert.deepEqual(r.changes, []);
  assert.equal(r.effect, 'none');
});

test('service schema: a removed operation is major, a new one minor, an optional argument minor, a required one major', () => {
  const dir = copy();
  edit(dir, 'spec/schema.graphql', (t) => t
    .replace('removeRoom(code: RoomCode!): RemoveRoomPayload!', 'retireRoom(code: RoomCode!): RemoveRoomPayload!')
    .replace('addRoom(input: AddRoomInput!): AddRoomPayload!', 'addRoom(input: AddRoomInput!, note: String): AddRoomPayload!'));
  const r = classify(dir);
  assert.deepEqual(verdictOf(r, 'schema.Mutation.removeRoom'), ['major']);
  assert.deepEqual(verdictOf(r, 'schema.Mutation.retireRoom'), ['minor']);
  assert.deepEqual(verdictOf(r, 'schema.Mutation.addRoom'), ['minor']);
  assert.equal(r.effect, 'major');
  assert.equal(r.changes[0].verdict, 'major', 'most severe first');

  const req = copy();
  edit(req, 'spec/schema.graphql', (t) => t.replace('addRoom(input: AddRoomInput!): AddRoomPayload!', 'addRoom(input: AddRoomInput!, note: String!): AddRoomPayload!'));
  assert.deepEqual(verdictOf(classify(req), 'schema.Mutation.addRoom'), ['major']);
});

test('service schema: who may call an operation changing is for a person to judge', () => {
  const dir = copy();
  edit(dir, 'spec/schema.graphql', (t) => t.replace('@effect(kind: WRITE)\n    @allow(roles: [FACILITIES])', '@effect(kind: WRITE)\n    @allow(roles: [FACILITIES, STAFF])'));
  const r = classify(dir);
  assert.deepEqual(verdictOf(r, 'schema.Mutation.addRoom'), ['check']);
  assert.match(r.changes.find((c) => c.ref === 'schema.Mutation.addRoom').why, /who may call it/);
});

test('entities: a new rule tightens (major), a removed one loosens (minor), a removed property is major, a new optional one minor', () => {
  const dir = copy();
  editYaml(dir, 'spec/entities/booking.yaml', (d) => {
    d.rules['short-enough'] = { rule: 'A booking lasts at most four hours.', scope: 'record' };
    delete d.properties.holder;
    d.properties.note = { type: 'short-text' };
  });
  const r = classify(dir);
  assert.deepEqual(verdictOf(r, 'entities.booking.rules.short-enough'), ['major']);
  const booking = r.changes.filter((c) => c.ref === 'entities.booking');
  assert.ok(booking.some((c) => c.verdict === 'major' && /holder was removed/.test(c.why)));
  assert.ok(booking.some((c) => c.verdict === 'minor' && /new property note/.test(c.why)));

  const loose = copy();
  editYaml(loose, 'spec/entities/booking.yaml', (d) => { delete d.rules['no-overlap']; });
  const rl = classify(loose);
  assert.deepEqual(verdictOf(rl, 'entities.booking.rules.no-overlap'), ['minor']);
});

test('lifecycles: a removed state is major, a new one minor', () => {
  const dir = copy();
  editYaml(dir, 'spec/entities/booking.yaml', (d) => { d.lifecycles.status.states.expired = 'it started without being confirmed'; });
  assert.deepEqual(verdictOf(classify(dir), 'entities.booking.lifecycles.status'), ['minor']);
  const gone = copy();
  editYaml(gone, 'spec/entities/booking.yaml', (d) => {
    delete d.lifecycles.status.states.confirmed;
    delete d.lifecycles.status.transitions.confirm;
  });
  assert.deepEqual(verdictOf(classify(gone), 'entities.booking.lifecycles.status'), ['major']);
});

function library(api) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'spec-breaking-lib-'));
  temps.push(dir);
  mkdirSync(path.join(dir, 'spec'));
  writeFileSync(path.join(dir, 'package.json'), '{"name":"lib"}');
  writeFileSync(path.join(dir, 'spec', 'api.d.ts'), api);
  return dir;
}

test('libraries: removed export and new required parameter are major; new optional parameter minor; a changed type needs a person', () => {
  const before = library('/** Formats a name. */\nexport declare function format(name: string): string;\n/** Parses. */\nexport declare function parse(text: string): string[];\nexport declare const LIMIT = 3;\n');
  const cases = [
    ['/** Formats a name. */\nexport declare function format(name: string, locale?: string): string;\n/** Parses. */\nexport declare function parse(text: string): string[];\nexport declare const LIMIT = 3;\n', { format: 'minor' }],
    ['/** Formats a name. */\nexport declare function format(name: string, locale: string): string;\n/** Parses. */\nexport declare function parse(text: string): string[];\nexport declare const LIMIT = 3;\n', { format: 'major' }],
    ['/** Formats a name. */\nexport declare function format(name: string): string;\nexport declare const LIMIT = 3;\n', { parse: 'major' }],
    ['/** Formats a name. */\nexport declare function format(name: string | null): string;\n/** Parses. */\nexport declare function parse(text: string): string[];\nexport declare const LIMIT = 3;\n', { format: 'check' }],
    ['/** Formats a name, in capitals. */\nexport declare function format(name: string): string;\n/** Parses. */\nexport declare function parse(text: string): string[];\nexport declare const LIMIT = 3;\n', { format: 'check' }],
    ['/** Formats a name. */\nexport declare function format(name: string): string;\n/** Parses. */\nexport declare function parse(text: string): string[];\nexport declare const LIMIT = 4;\n', { LIMIT: 'check' }],
    ['/** Formats a name. */\nexport declare function format(name: string): string;\n/** Parses. */\nexport declare function parse(text: string): string[];\nexport declare const LIMIT = 3;\n/** New. */\nexport declare function slug(s: string): string;\n', { slug: 'minor' }],
  ];
  for (const [api, want] of cases) {
    const r = classifyChanges(folderReader(before), folderReader(library(api)), before);
    for (const [ref, v] of Object.entries(want)) assert.deepEqual(r.changes.filter((c) => c.ref === ref).map((c) => c.verdict), [v], `${ref} in:\n${api}`);
    assert.equal(r.changes.length, Object.keys(want).length, JSON.stringify(r.changes));
  }
});

test('the command line compares the folder with a git commit and prints one line a change, then the effect', async () => {
  const dir = copy();
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  git('init', '-q');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'x');
  edit(dir, 'spec/schema.graphql', (t) => t.replace('removeRoom(code: RoomCode!): RemoveRoomPayload!', 'retireRoom(code: RoomCode!): RemoveRoomPayload!'));
  const out = [];
  const code = await main([dir], { out: (l) => out.push(l), err: (l) => out.push(`ERR ${l}`) });
  assert.equal(code, 0, out.join('\n'));
  assert.match(out[0], /^MAJOR: schema\.Mutation\.removeRoom: /);
  assert.ok(out.includes('EFFECT: major'));
  assert.ok(out.some((l) => /^MINOR: schema\.Mutation\.retireRoom: /.test(l)));
});
