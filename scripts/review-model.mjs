// Reads a component's contract for its review page: a library's exports with
// their @spec markers, or a service's operations, entities and lifecycles,
// plus the provenance record (review/provenance.yaml) and the requirement
// statements of each slice. Everything is read through a reader (the review
// viewer's readers.mjs), so a revision in progress or a git commit reads
// like the disk. Nothing outside the package folder is read.

import path from 'node:path';
import { parse as parseGraphql, print, valueFromASTUntyped } from 'graphql';
import YAML from 'yaml';
import { parseLibraryApi, traceHelpers } from './library-api.mjs';

const ts = (await import('typescript')).default;

export class SpecLoadError extends Error {}

const LIBRARY_CONTRACTS = ['spec/api.draft.d.ts', 'spec/api.d.ts', 'spec/api.draft.md', 'spec/api.md'];
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const asList = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);

function readYaml(reader, rel, lines) {
  try {
    return YAML.parse(reader.read(rel)) ?? null;
  } catch (e) {
    lines.push(`${rel}: not valid YAML (${String(e.message).split('\n')[0]})`);
    return null;
  }
}

// The files a page reads: every file under spec/, the provenance record and
// the two files that name the package and its slices.
export function contractFiles(reader) {
  const out = [];
  const walk = (rel) => {
    for (const entry of reader.list(rel)) {
      const child = `${rel}/${entry.name}`;
      if (entry.dir) walk(child);
      else out.push(child);
    }
  };
  walk('spec');
  for (const rel of ['review/provenance.yaml', 'spec-locations.yaml', 'package.json']) if (reader.exists(rel)) out.push(rel);
  return out;
}

export function kindOf(reader) {
  if (LIBRARY_CONTRACTS.some((rel) => reader.exists(rel))) return 'library';
  if (reader.exists('spec/schema.graphql') || reader.exists('spec/schema.draft.graphql') || reader.list('spec/entities').length) return 'service';
  return null;
}

// ---- Shared parts ------------------------------------------------------------

function packageName(reader, dir) {
  if (reader.exists('package.json')) {
    try {
      const name = JSON.parse(reader.read('package.json')).name;
      if (typeof name === 'string' && name) return name;
    } catch {
      // the folder's name will do
    }
  }
  return path.basename(dir);
}

// key -> { origin, requirements, quote? }
function readProvenance(reader, lines) {
  const rel = 'review/provenance.yaml';
  if (!reader.exists(rel)) {
    lines.push(`${rel} is missing, so choices made here can't be told from those a solution made`);
    return new Map();
  }
  const raw = readYaml(reader, rel, lines);
  if (!isObject(raw)) return new Map();
  return new Map(Object.entries(raw).filter(([, v]) => isObject(v)).map(([k, v]) => [k, { origin: String(v.origin ?? ''), requirements: asList(v.requirements).map(String), quote: v.quote ?? null }]));
}

// The slices' requirement statements: reference -> { slice, key, statement }.
// Only slices inside the package (spec/plan/...) are read.
function readRequirements(reader, lines) {
  const out = new Map();
  const slices = [];
  if (!reader.exists('spec-locations.yaml')) return { requirements: out, slices };
  const locations = readYaml(reader, 'spec-locations.yaml', lines);
  if (!isObject(locations)) return { requirements: out, slices };
  for (const [name, loc] of Object.entries(locations)) {
    const rel = path.posix.normalize(String(loc).replace(/\\/g, '/'));
    if (rel.startsWith('..') || path.posix.isAbsolute(rel)) continue; // another package, not a slice
    const file = `${rel}/spec/requirements.yaml`;
    if (!reader.exists(file)) continue;
    const slice = { name, folder: rel, purpose: null };
    slices.push(slice);
    const solution = reader.exists(`${rel}/spec/solution-spec.yaml`) ? readYaml(reader, `${rel}/spec/solution-spec.yaml`, lines) : null;
    if (isObject(solution?.components)) {
      const own = Object.values(solution.components).find((c) => isObject(c) && c.purpose);
      if (own) slice.purpose = String(own.purpose);
    }
    const walk = (node, keys) => {
      if (!isObject(node)) {
        if (keys.length) out.set(`${name}:requirements.${keys.join('.')}`, { slice: name, key: keys.join('.'), statement: String(node ?? '').trim() });
        return;
      }
      for (const [k, v] of Object.entries(node)) walk(v, [...keys, k]);
    };
    walk(readYaml(reader, file, lines), []);
  }
  return { requirements: out, slices };
}

// ---- Libraries ---------------------------------------------------------------

function loadLibrary(reader, lines) {
  const rel = LIBRARY_CONTRACTS.find((r) => reader.exists(r));
  const text = reader.read(rel);
  const api = parseLibraryApi(rel, text, rel.endsWith('.md') ? null : ts);
  for (const p of api.problems) lines.push(`${rel}:${p.line}: ${p.message}`);
  for (const m of api.strayMarkers) lines.push(`${rel}:${m.line}: @spec(${m.reference}) is on no export`);
  const textLines = api.text.split(/\r?\n/);
  const neededBy = traceHelpers(api.exports);
  const exports = api.exports.map((e) => ({
    name: e.name,
    kind: e.kind,
    line: e.line,
    declaration: e.span ? textLines.slice(e.span[0] - 1, e.span[1]).join('\n') : '',
    serves: e.markers.map((m) => ({ reference: m.reference, partly: m.partly })),
    neededBy: neededBy.get(e.name) ?? [],
  }));
  return { contract: rel, draft: rel.includes('.draft.'), exports };
}

// ---- Services ----------------------------------------------------------------

const draftOr = (reader, draft, final) => (reader.exists(draft) ? draft : reader.exists(final) ? final : null);

function directiveArgs(node, name) {
  const d = (node.directives ?? []).find((x) => x.name.value === name);
  if (!d) return null;
  return Object.fromEntries((d.arguments ?? []).map((a) => [a.name.value, valueFromASTUntyped(a.value)]));
}

function loadSchema(reader, lines) {
  const rel = draftOr(reader, 'spec/schema.draft.graphql', 'spec/schema.graphql');
  if (!rel) return { schemaFile: null, operations: [], schemaServes: [], description: null };
  let doc;
  try {
    doc = parseGraphql(reader.read(rel));
  } catch (e) {
    lines.push(`${rel}: not valid GraphQL (${e.message})`);
    return { schemaFile: rel, operations: [], schemaServes: [], description: null };
  }
  const operations = [];
  let schemaServes = [];
  let description = null;
  for (const def of doc.definitions) {
    if (def.kind === 'SchemaDefinition') {
      description = def.description?.value ?? null;
      schemaServes = asList(directiveArgs(def, 'spec')?.serves).map(String);
    }
    if ((def.kind === 'ObjectTypeDefinition' || def.kind === 'ObjectTypeExtension') && ['Query', 'Mutation'].includes(def.name.value)) {
      for (const f of def.fields ?? []) {
        const spec = directiveArgs(f, 'spec') ?? {};
        operations.push({
          ref: `schema.${def.name.value}.${f.name.value}`,
          name: f.name.value,
          type: def.name.value,
          line: f.loc ? f.loc.startToken.line : null,
          description: f.description?.value ?? '',
          args: (f.arguments ?? []).map((a) => `${a.name.value}: ${print(a.type)}`),
          returns: print(f.type),
          roles: asList(directiveArgs(f, 'allow')?.roles).map(String),
          effect: directiveArgs(f, 'effect')?.kind ?? null,
          serves: asList(spec.serves).map(String),
          performs: asList(spec.performs).map(String),
          applies: asList(spec.applies).map(String),
          requires: asList(spec.requires).map(String),
        });
      }
    }
  }
  return { schemaFile: rel, operations, schemaServes, description };
}

// Each YAML file in a folder of spec/, a draft shadowing its final and an
// empty draft removing it: [{ key, rel, data }].
function readFolder(reader, folder, lines) {
  const names = reader.list(`spec/${folder}`).filter((e) => !e.dir && e.name.endsWith('.yaml')).map((e) => e.name);
  const keys = [...new Set(names.map((n) => n.replace(/(\.draft)?\.yaml$/, '')))].sort();
  const out = [];
  for (const key of keys) {
    const draft = `spec/${folder}/${key}.draft.yaml`;
    const rel = reader.exists(draft) ? draft : `spec/${folder}/${key}.yaml`;
    if (rel === draft && !reader.read(draft).trim()) continue; // removed
    const data = readYaml(reader, rel, lines);
    if (isObject(data)) out.push({ key, rel, data, draft: rel === draft });
  }
  return out;
}

function loadService(reader, lines) {
  const schema = loadSchema(reader, lines);
  const entities = readFolder(reader, 'entities', lines);
  const scalars = readFolder(reader, 'scalars', lines);
  const valueTypes = readFolder(reader, 'value-types', lines);
  const draft = Boolean(schema.schemaFile?.includes('.draft.')) || [...entities, ...scalars, ...valueTypes].some((x) => x.draft);
  return { ...schema, entities, scalars, valueTypes, draft };
}

// ---- The model ---------------------------------------------------------------

export function loadContract(dir, reader) {
  const lines = [];
  if (!reader.exists('spec') && !reader.list('spec').length) throw new SpecLoadError(`${reader.describe('spec')} is missing`);
  const kind = kindOf(reader);
  if (!kind) {
    throw new SpecLoadError(`${reader.describe('spec')} holds neither a library contract (api.d.ts or api.md, or a draft of one) nor a service's schema.graphql or entities/. This page shows libraries and services only.`);
  }
  const provenance = readProvenance(reader, lines);
  const { requirements, slices } = readRequirements(reader, lines);
  const model = { dir, name: packageName(reader, dir), kind, provenance, requirements, slices };
  Object.assign(model, kind === 'library' ? loadLibrary(reader, lines) : loadService(reader, lines));
  return { model, lines };
}
