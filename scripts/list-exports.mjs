#!/usr/bin/env node
// Lists a library contract's exports with the requirements each one
// serves, derived from the @spec markers written in the contract.
//
// Usage:
//   node list-exports.mjs <spec folder> [--json]
//
// The spec folder is the library's spec/ folder; the contract is
// api.d.ts or api.md, or its draft. Text output is one block per
// export: its name, kind and line, then one line per requirement
// ("partly" when it serves part of it), or the cited exports that need
// it when it is a helper with no marker of its own. --json prints the
// same as an array of { export, kind, file, line, requirements:
// [{ reference, partly, line }], neededBy: [names] }.
//
// Exit 0 on success, 2 on a usage error or an unreadable contract.

import path from 'node:path';
import { findContractFile, readLibraryApi, traceHelpers } from './library-api.mjs';

function usage(message) {
  console.error(`list-exports: ${message}`);
  console.error('usage: node list-exports.mjs <spec folder> [--json]');
  process.exit(2);
}

const args = process.argv.slice(2);
const json = args.includes('--json');
const folders = args.filter((arg) => arg !== '--json');
if (folders.length !== 1 || folders[0].startsWith('--')) usage('one spec folder is required');

const specDir = path.resolve(folders[0]);
const file = findContractFile(specDir);
if (!file) usage(`${folders[0]} holds no api.d.ts or api.md, nor a draft of one`);

const api = await readLibraryApi(file);
const neededBy = traceHelpers(api.exports);
const label = path.relative(process.cwd(), file).split(path.sep).join('/');

const listed = api.exports.map((entry) => ({
  export: entry.name,
  kind: entry.kind,
  file: label,
  line: entry.line,
  requirements: entry.markers.map(({ reference, partly, line }) => ({ reference, partly, line })),
  neededBy: neededBy.get(entry.name) ?? [],
}));

if (json) {
  console.log(JSON.stringify(listed, null, 2));
} else {
  for (const entry of listed) {
    console.log(`${entry.export} (${entry.kind}, ${entry.file}:${entry.line})`);
    for (const requirement of entry.requirements) {
      console.log(`  ${requirement.partly ? 'partly ' : ''}${requirement.reference}`);
    }
    if (entry.requirements.length === 0) {
      console.log(
        entry.neededBy.length
          ? `  needed by ${entry.neededBy.join(', ')}`
          : '  serves nothing',
      );
    }
  }
}
