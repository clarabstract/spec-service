// The review page's pieces, against the skill's own example service.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { readFileSync } from 'node:fs';
import { lifecycleDiagram } from '../lifecycle-diagram.mjs';
import adapter from '../review-adapter.mjs';

const EXAMPLE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../references/example/room-booking-service');

test('the booking lifecycle: held, then confirmed, then cancelled at the bottom', () => {
  const booking = YAML.parse(readFileSync(path.join(EXAMPLE, 'spec/entities/booking.yaml'), 'utf8'));
  const d = lifecycleDiagram(booking.lifecycles.status, { performers: new Map([['confirm', [{ ref: 'schema.Mutation.confirmBooking', roles: ['STAFF'] }]]]) });
  assert.equal(d.kind, 'states');
  assert.deepEqual(d.layers.map((r) => r.map((c) => c.name)), [['held'], ['confirmed'], ['cancelled']]);
  assert.deepEqual(d.conns.map((c) => [c.from, c.to, c.label]), [
    ['state:held', 'state:confirmed', 'confirm'],
    ['state:held', 'state:cancelled', 'cancel'],
    ['state:confirmed', 'state:cancelled', 'cancel'],
  ]);
  assert.match(d.caption, /`confirm` by \{schema\.Mutation\.confirmBooking\} \(STAFF\); no operation performs `cancel`/);
});

test('reverse pairs share a two-way arrow; on-its-own transitions say so', () => {
  const d = lifecycleDiagram({
    starts: 'states.a',
    states: { a: '', b: '', c: '' },
    transitions: { pause: { from: 'states.a', to: 'states.b' }, resume: { from: 'states.b', to: 'states.a' }, expire: { from: 'states.b', to: 'states.c', after: '1 day' } },
    final: ['states.c'],
  });
  assert.deepEqual(d.conns.map((c) => [c.label, Boolean(c.both)]), [['pause / resume', true], ['expire (on its own)', false]]);
  assert.match(d.caption, /`expire` happens on its own, 1 day/);
});

test('the example service as a page: operations, entities, a state diagram', () => {
  const { model } = adapter.load(EXAMPLE);
  assert.equal(model.kind, 'service');
  const t = adapter.targets(model);
  assert.ok(t.items.some((i) => i.on === 'schema.Mutation.confirmBooking'));
  assert.ok(t.items.some((i) => i.on === 'entities.booking.lifecycles.status'));
  assert.ok(t.items.some((i) => i.on === 'room-booking:requirements.book.confirm'));
  const html = adapter.render(model, {});
  assert.match(html, /aria-label="booking status: state diagram"/);
  assert.match(html, /data-target="on:entities\.booking\.rules\.no-overlap"/);
});
