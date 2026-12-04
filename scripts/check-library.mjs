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
import { pathKey } from 'spec-links';
import { startChecks } from './contract-checks.mjs';
import { findContractFile, readLibraryApi, traceHelpers } from './library-api.mjs';

const checks = startChecks('check-library');
const { specDir, label, error, note, extra, usage, folders } = checks;

/** A marker, a URL or a lone reference: wrapping can't shorten it. */
const exempt = (line) => {
  const content = line.trim().replace(/^(\*|\/\/|-)\s*/, '');
  return /https?:\/\//.test(line) || /^@spec\([^()]*\)$/.test(content) || !/\s/.test(content);
};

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

// ---------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------

const contract = findContractFile(specDir);
if (!contract) usage(`${folders[0]} holds no api.d.ts or api.md, nor a draft of one`);
const file = label(contract);
const api = await readLibraryApi(contract);

checks.checkFindings();
const required = checks.readSlices();
checks.checkFormatLink(api.text, file, 'library.md');
for (const problem of api.problems) error('Parses', problem.message, file, problem.line);
if (api.language === 'typescript' && api.problems.length === 0) await checkTypes(contract, file);
checks.checkWidth(api.text, file, exempt);

for (const marker of api.strayMarkers) {
  error('References', `@spec(${marker.reference}) isn't on an export`, file, marker.line);
}
for (const entry of api.exports) {
  if (!entry.documented) error('Documented', `export ${entry.name} has no doc comment`, file, entry.line);
}
checks.checkMarkers(api.exports, required, contract, 'export');

const neededBy = traceHelpers(api.exports);
for (const entry of api.exports) {
  if (entry.markers.length || neededBy.has(entry.name)) continue;
  extra(`export ${entry.name} serves no requirement and no cited export needs it`, file, entry.line);
}
const helpers = new Set(api.exports.filter((entry) => !entry.markers.length && neededBy.has(entry.name)).map((entry) => entry.name));
checks.checkProvenance(api.exports, required, contract, 'export', helpers);

checks.finish(contract);
