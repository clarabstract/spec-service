// A service entity's lifecycle as a state diagram: the `kind: states` map the
// review viewer draws (its map layout, unchanged), generated from
// `lifecycles.<name>` in an entity spec rather than written by hand.
//
// - Boxes are the states. Rows go by the longest path from `starts`, so
//   arrows run down; every final state is in the bottom row. A state nothing
//   reaches from `starts` goes in the top row.
// - One arrow per `from` -> `to` of each transition, labelled with its key; a
//   transition from a list of states gives one arrow per state. Two
//   transitions that are each other's reverse share one two-way arrow.
//   Transitions with the same ends share an arrow and list their keys. A
//   transition with `after` says "(on its own)".
// - A cycle that isn't a reverse pair draws one arrow upwards. That is left
//   as it is: the lifecycle says so, so it isn't a mistake in the diagram.
// - The caption says where a record starts, which states are final, and who
//   causes each change: the operations that perform it, with their roles,
//   or "on its own, after ..." for one with `after`.

const local = (ref, section) => {
  const s = String(ref ?? '');
  return s.startsWith(`${section}.`) ? s.slice(section.length + 1) : s;
};
const asList = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);

// `lifecycle` is the parsed YAML; `performers` maps a transition key to the
// operations that perform it: [{ name, roles }].
export function lifecycleDiagram(lifecycle, { name = 'lifecycle', performers = new Map() } = {}) {
  const states = Object.keys(lifecycle?.states ?? {});
  const known = new Set(states);
  const start = local(lifecycle?.starts, 'states');
  const finals = new Set(asList(lifecycle?.final).map((f) => local(f, 'states')).filter((s) => known.has(s)));
  const transitions = Object.entries(lifecycle?.transitions ?? {}).map(([key, t]) => ({
    key,
    from: asList(t?.from).map((f) => local(f, 'states')).filter((s) => known.has(s)),
    to: local(t?.to, 'states'),
    after: t?.after != null ? String(t.after) : null,
  })).filter((t) => known.has(t.to));

  // one edge per (from, to), with every transition on it
  const edges = new Map();
  for (const t of transitions) {
    for (const from of t.from) {
      const id = `${from}\u0000${t.to}`;
      if (!edges.has(id)) edges.set(id, { from, to: t.to, keys: [] });
      edges.get(id).keys.push(t.after ? `${t.key} (on its own)` : t.key);
    }
  }
  // a reverse pair becomes one two-way arrow, kept on the edge seen first
  const arrows = [];
  const merged = new Set();
  for (const [id, e] of edges) {
    if (merged.has(id)) continue;
    const back = `${e.to}\u0000${e.from}`;
    if (e.from !== e.to && edges.has(back) && !merged.has(back)) {
      merged.add(back);
      arrows.push({ from: e.from, to: e.to, label: `${e.keys.join(', ')} / ${edges.get(back).keys.join(', ')}`, both: true });
    } else {
      arrows.push({ from: e.from, to: e.to, label: e.keys.join(', '), both: false });
    }
  }

  // rows: the longest path from the start over the arrows that point forward
  // (a depth-first walk from the start drops the ones that close a cycle)
  const out = new Map(states.map((s) => [s, []]));
  for (const a of arrows) if (a.from !== a.to) out.get(a.from).push(a.to);
  const forward = new Map(states.map((s) => [s, []]));
  const seen = new Set();
  const onPath = new Set();
  const walk = (s) => {
    seen.add(s);
    onPath.add(s);
    for (const n of out.get(s)) {
      if (onPath.has(n)) continue; // closes a cycle
      forward.get(s).push(n);
      if (!seen.has(n)) walk(n);
    }
    onPath.delete(s);
  };
  if (known.has(start)) walk(start);
  const rank = new Map();
  const order = [];
  const visited = new Set();
  const topo = (s) => {
    if (visited.has(s)) return;
    visited.add(s);
    for (const n of forward.get(s)) topo(n);
    order.unshift(s);
  };
  if (known.has(start)) topo(start);
  for (const s of states) rank.set(s, 0);
  for (const s of order) for (const n of forward.get(s)) rank.set(n, Math.max(rank.get(n), rank.get(s) + 1));
  // finals at the bottom, below every state that isn't final
  if (finals.size) {
    const others = states.filter((s) => !finals.has(s)).map((s) => rank.get(s));
    const bottom = Math.max(others.length ? Math.max(...others) + 1 : 0, ...[...finals].map((s) => rank.get(s)));
    for (const s of finals) rank.set(s, bottom);
  }
  const rows = [];
  for (const s of states) {
    const r = rank.get(s);
    while (rows.length <= r) rows.push([]);
    rows[r].push({ id: `state:${s}`, name: s });
  }

  const conns = arrows.map((a, i) => ({ key: `t${i + 1}`, from: `state:${a.from}`, to: `state:${a.to}`, label: a.label, ...(a.both ? { both: true } : {}) }));
  const subtitles = new Map(states.map((s) => [`state:${s}`, oneLine(lifecycle.states[s])]));
  return {
    kind: 'states',
    label: `${name}: state diagram`,
    layers: rows.filter((r) => r.length),
    conns,
    subtitles,
    caption: caption({ start, finals, transitions, performers }),
  };
}

function oneLine(text, max = 60) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

function caption({ start, finals, transitions, performers }) {
  const parts = [];
  if (start) parts.push(`A record starts \`${start}\`.`);
  if (finals.size) parts.push(`${[...finals].map((f) => `\`${f}\``).join(' and ')} ${finals.size === 1 ? 'is' : 'are'} final.`);
  const who = transitions.map((t) => {
    if (t.after) return `\`${t.key}\` happens on its own, ${t.after}`;
    const ops = performers.get(t.key) ?? [];
    if (!ops.length) return `no operation performs \`${t.key}\``;
    return `\`${t.key}\` by ${ops.map((o) => `{${o.ref}}${o.roles.length ? ` (${o.roles.join(', ')})` : ''}`).join(' or ')}`;
  });
  if (who.length) parts.push(`${who.join('; ')}.`);
  return parts.join(' ');
}
