#!/usr/bin/env node
// Checks a library contract against references/library.md.
//
// Usage:
//   node check-library.mjs <spec folder> [--modify]
//
// The spec folder is the library's spec/ folder. The contract is
// api.d.ts or api.md there, or its draft, which is checked in place of
// the final when both exist. The library is checked against every
// slice in spec/plan/<solution>/, as service specs are.
//
// Checks: Format link, Parses, Types (TypeScript only: the contract
// type-checks with the callee contracts in spec/contracts/<callee>/
// standing in for those packages; an import with no contract is a
// note), Documented, References (every marker resolves to a
// requirement of this component in some slice), Coverage, Nothing
// extra (an export with no marker that no cited export needs; a note
// under --modify), Slices, Findings, Width, and Provenance (the
// record in review/provenance.yaml at the package root names every
// export, and only exports).
//
// Output: one line per finding, `CHECK: message (file:line)`, errors
// first, then notes, then a summary line. Exit 1 on any error, 2 on a
// usage error or unreadable input, 0 otherwise. Nothing of a
// requirement is printed but its reference.

import fs from 'node:fs';
import path from 'node:path';
import { isMap, isSeq, parseDocument } from 'yaml';
import { createResolver, pathKey } from 'spec-links';
import { findContractFile, readLibraryApi, traceHelpers } from './library-api.mjs';

const WIDTH = 70;
const SPEC_FOLDER = 'spec';
const PLAN_FOLDER = 'plan';
const FORMAT_LINK =
  /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/blob\/(v\d+(?:\.\d+)*)\/references\/library\.md$/;
const ORIGINS = ['told', 'built-on', 'own', 'from-solution'];
const PROVENANCE = path.join('review', 'provenance.yaml');

const findings = [];
const error = (check, message, file, line) =>
  findings.push({ check, message, file, line, note: false });
const note = (check, message, file, line) =>
  findings.push({ check, message, file, line, note: true });
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

function usage(message) {
  console.error(`check-library: ${message}`);
  console.error('usage: node check-library.mjs <spec folder> [--modify]');
  process.exit(2);
}

const args = process.argv.slice(2);
const modify = args.includes('--modify');
const folders = args.filter((arg) => arg !== '--modify');
if (folders.length !== 1 || folders[0].startsWith('--')) usage('one spec folder is required');
const specDir = path.resolve(folders[0]);
if (!fs.existsSync(specDir) || path.basename(specDir) !== SPEC_FOLDER) {
  usage(`${folders[0]} isn't a folder named ${SPEC_FOLDER}`);
}
const packageRoot = path.dirname(specDir);
const label = (file) => path.relative(packageRoot, file).split(path.sep).join('/');
const resolver = createResolver();
const identity = (target) => `${pathKey(target.file)}#${(target.path ?? []).join('.')}`;

// ---------------------------------------------------------------------
// Slices: each names its solution and only this component, and
// resolves to itself. Returns the requirements by identity.
// ---------------------------------------------------------------------

function readSlices() {
  const planDir = path.join(specDir, PLAN_FOLDER);
  if (!fs.existsSync(planDir)) usage(`${SPEC_FOLDER}/${PLAN_FOLDER}/ holds no slices`);
  const required = new Map();
  let count = 0;
  for (const name of fs.readdirSync(planDir).sort()) {
    const dir = path.join(planDir, name);
    if (name.startsWith('.') || !fs.statSync(dir).isDirectory()) continue;
    count += 1;
    const file = path.join(dir, SPEC_FOLDER, 'solution-spec.yaml');
    if (!fs.existsSync(file)) {
      error('Slices', `slice ${name} has no ${SPEC_FOLDER}/solution-spec.yaml`, label(dir), 1);
      continue;
    }
    const text = fs.readFileSync(file, 'utf8');
    const doc = parseDocument(text);
    if (doc.errors.length) {
      error('Slices', doc.errors[0].message.split('\n')[0], label(file), 1);
      continue;
    }
    const solution = doc.get('solution');
    if (solution !== name) {
      error('Slices', `slice folder ${name} says solution: ${solution}; they must match`, label(file), 1);
      continue;
    }
    const components = doc.get('components');
    const keys = isMap(components) ? components.items.map((pair) => String(pair.key.value)) : [];
    if (keys.length !== 1) {
      error('Slices', `slice ${name} has ${plural(keys.length, 'component')}; it holds only this one`, label(file), 1);
      continue;
    }
    const self = resolver.resolve(`${solution}:solution-spec`, { file: path.join(specDir, 'api') });
    if (!self.ok || pathKey(self.root) !== pathKey(dir)) {
      error(
        'Slices',
        `${solution} resolves to ${self.ok ? self.root : 'nothing'}, not to its slice; ` +
          `point spec-locations.yaml at ${label(dir)}`,
        label(file),
        1,
      );
      continue;
    }
    const list = doc.getIn(['components', keys[0], 'requirements'], true);
    for (const item of isSeq(list) ? list.items : []) {
      const line = text.slice(0, item.range[0]).split('\n').length;
      const target = resolver.resolve(String(item.value), { file, line, column: 1 });
      if (!target.ok) {
        error('Coverage', `requirement ${item.value} doesn't resolve: ${target.message}`, label(file), line);
        continue;
      }
      required.set(identity(target), {
        text: `${solution}:${String(item.value)}`,
        file: label(file),
        line,
      });
    }
  }
  if (count === 0) usage(`${SPEC_FOLDER}/${PLAN_FOLDER}/ holds no slices`);
  return required;
}

// ---------------------------------------------------------------------
// The contract
// ---------------------------------------------------------------------

function checkFormatLink(api, file) {
  const first = api.text.split(/\r?\n/)[0] ?? '';
  const url = first.replace(/^\s*(\/\/|<!--|#)?\s*/, '').replace(/\s*-->\s*$/, '');
  if (!FORMAT_LINK.test(url)) {
    error('Format link', 'line 1 isn\'t a link to a tagged version of references/library.md', file, 1);
  }
}

/** A marker, a URL or a lone reference: wrapping can't shorten it. */
const exempt = (line) => {
  const content = line.trim().replace(/^(\*|\/\/|-)\s*/, '');
  return /https?:\/\//.test(line) || /^@spec\([^()]*\)$/.test(content) || !/\s/.test(content);
};

function checkWidth(api, file) {
  api.text.split(/\r?\n/).forEach((line, index) => {
    const columns = [...line].length;
    if (columns > WIDTH && !exempt(line)) {
      error('Width', `line is ${columns} columns, over ${WIDTH}`, file, index + 1);
    }
  });
}

async function checkTypes(contract, file) {
  const ts = (await import('typescript')).default;
  const contractsDir = path.join(specDir, 'contracts');
  const paths = {};
  if (fs.existsSync(contractsDir)) {
    for (const callee of fs.readdirSync(contractsDir)) {
      const dir = path.join(contractsDir, callee);
      if (!fs.statSync(dir).isDirectory()) continue;
      const entry = ['api.d.ts', 'index.d.ts'].map((name) => path.join(dir, name)).find(fs.existsSync);
      if (entry) {
        paths[callee] = [entry];
        paths[`${callee}/*`] = [path.join(dir, '*')];
      }
    }
  }
  const program = ts.createProgram([contract], {
    strict: true,
    noEmit: true,
    skipLibCheck: false,
    allowImportingTsExtensions: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: [],
    paths,
  });
  for (const diagnostic of ts.getPreEmitDiagnostics(program)) {
    const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n').split('\n')[0];
    const where = diagnostic.file;
    const at = where ? label(where.fileName) : file;
    const line = where ? where.getLineAndCharacterOfPosition(diagnostic.start ?? 0).line + 1 : 1;
    if (diagnostic.code === 2307) {
      note(
        'Types',
        `${message}; it has no contract in spec/contracts/, so every type taken from it is unchecked; say so in the summary`,
        at,
        line,
      );
    } else if (where && pathKey(where.fileName) !== pathKey(contract)) {
      note('Types', `in a callee contract: ${message}`, at, line);
    } else {
      error('Types', message, at, line);
    }
  }
}

function checkProvenance(exports, required, neededBy) {
  const file = path.join(packageRoot, PROVENANCE);
  const shown = PROVENANCE.split(path.sep).join('/');
  if (!fs.existsSync(file)) {
    error('Provenance', `${shown} is missing; it records each export's origin`, shown, 1);
    return;
  }
  const text = fs.readFileSync(file, 'utf8');
  const doc = parseDocument(text);
  if (doc.errors.length || (doc.contents && !isMap(doc.contents))) {
    error('Provenance', `${shown} isn't a mapping of export names`, shown, 1);
    return;
  }
  const lineOf = (node) => text.slice(0, node?.range?.[0] ?? 0).split('\n').length;
  const names = new Set(exports.map((entry) => entry.name));
  const exportsByName = new Map(exports.map((entry) => [entry.name, entry]));
  const recorded = new Set();
  for (const pair of doc.contents?.items ?? []) {
    const key = String(pair.key.value);
    const line = lineOf(pair.key);
    recorded.add(key);
    if (!names.has(key)) error('Provenance', `${key} isn't an export of the contract`, shown, line);
    const entry = pair.value?.toJSON?.() ?? {};
    if (!ORIGINS.includes(entry.origin)) {
      error('Provenance', `${key}: origin must be one of ${ORIGINS.join(', ')}`, shown, line);
      continue;
    }
    if (entry.origin === 'told' && !(entry.quote && entry.date)) {
      error('Provenance', `${key}: told needs the person's quote and the date`, shown, line);
    }
    if (entry.origin === 'built-on' && !(entry.on && entry.added)) {
      error('Provenance', `${key}: built-on needs on (the told entry) and added`, shown, line);
    }
    if (entry.origin === 'built-on' && entry.on && !doc.get(entry.on)) {
      error('Provenance', `${key}: built-on names ${entry.on}, which has no entry`, shown, line);
    }
    if (entry.origin === 'from-solution') {
      const list = Array.isArray(entry.requirements) ? entry.requirements : [];
      if (!list.length) {
        error('Provenance', `${key}: from-solution lists its requirements`, shown, line);
      }
      for (const reference of list) {
        const target = resolver.resolve(String(reference), { file });
        if (!target.ok || !required.has(identity(target))) {
          error('Provenance', `${key}: ${reference} isn't a requirement in any slice`, shown, line);
          continue;
        }
        const own = exportsByName.get(key)?.markers ?? [];
        const marked = own.some((marker) => {
          const at = resolver.resolve(marker.reference, { file: contractFile, line: marker.line, column: 1 });
          return at.ok && identity(at) === identity(target);
        });
        if (!marked && own.length) {
          error('Provenance', `${key}: ${reference} isn't one of the export's @spec markers`, shown, line);
        }
      }
    }
  }
  for (const entry of exports) {
    if (!recorded.has(entry.name) && !(entry.markers.length === 0 && neededBy.has(entry.name))) {
      error('Provenance', `export ${entry.name} has no entry`, shown, 1);
    }
  }
}

// ---------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------

const contract = findContractFile(specDir);
if (!contract) usage(`${folders[0]} holds no api.d.ts or api.md, nor a draft of one`);
const file = label(contract);
const contractFile = contract;
const api = await readLibraryApi(contract);

const findingsDir = path.join(packageRoot, 'findings');
if (fs.existsSync(findingsDir)) {
  for (const name of fs.readdirSync(findingsDir).sort()) {
    error('Findings', `findings/${name} is open, so the component isn't ready to spec`, `findings/${name}`, 1);
  }
}

const required = readSlices();
checkFormatLink(api, file);
for (const problem of api.problems) error('Parses', problem.message, file, problem.line);
if (api.language === 'typescript' && api.problems.length === 0) await checkTypes(contract, file);
checkWidth(api, file);

for (const marker of api.strayMarkers) {
  error('References', `@spec(${marker.reference}) isn't on an export`, file, marker.line);
}

const served = new Map();
for (const entry of api.exports) {
  if (!entry.documented) error('Documented', `export ${entry.name} has no doc comment`, file, entry.line);
  for (const marker of entry.markers) {
    const target = resolver.resolve(marker.reference, { file: contract, line: marker.line, column: 1 });
    if (!target.ok) {
      error('References', `${marker.reference} doesn't resolve: ${target.message}`, file, marker.line);
      continue;
    }
    const id = identity(target);
    if (!required.has(id)) {
      const message = `${marker.reference} isn't a requirement of this component in any slice`;
      if (modify) note('Nothing extra', `${message}; kept as a note under --modify`, file, marker.line);
      else error('Nothing extra', message, file, marker.line);
      continue;
    }
    if (!served.has(id)) served.set(id, { fully: false });
    if (!marker.partly) served.get(id).fully = true;
  }
}

for (const [id, requirement] of required) {
  if (!served.has(id)) {
    error('Coverage', `requirement ${requirement.text} isn't served by any export`, requirement.file, requirement.line);
  } else if (!served.get(id).fully) {
    note('Coverage', `requirement ${requirement.text} is only partly served here`, requirement.file, requirement.line);
  }
}

const neededBy = traceHelpers(api.exports);
for (const entry of api.exports) {
  if (entry.markers.length || neededBy.has(entry.name)) continue;
  const message = `export ${entry.name} serves no requirement and no cited export needs it`;
  if (modify) note('Nothing extra', `${message}; kept as a note under --modify`, file, entry.line);
  else error('Nothing extra', message, file, entry.line);
}

checkProvenance(api.exports, required, neededBy);

if (path.basename(contract).includes('.draft.')) note('Drafts', `${file} is a draft`, file, 1);

const errors = findings.filter((finding) => !finding.note);
const notes = findings.filter((finding) => finding.note);
for (const finding of [...errors, ...notes]) {
  console.log(`${finding.check}: ${finding.message} (${finding.file}:${finding.line})`);
}
console.log(`check-library: ${plural(errors.length, 'error')}, ${plural(notes.length, 'note')}`);
process.exit(errors.length ? 1 : 0);
