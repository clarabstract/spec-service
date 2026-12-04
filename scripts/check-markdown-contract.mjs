#!/usr/bin/env node
// Checks a script's or a skill's contract: a Markdown file of fixed
// sections, against references/script.md or references/skill.md.
//
// Usage:
//   node check-markdown-contract.mjs <spec folder> [--modify]
//
// The kind follows from the file: spec/cli.md is a script's contract,
// spec/contract.md a skill's; a draft is checked in place of its
// final. The component is checked against every slice in
// spec/plan/<solution>/.
//
// Each table row and each list line in a section is one item, named by
// its first cell or by the backticked name that opens the line, and
// keyed `<section>.<name>` in the provenance record, such as
// `exit-codes.2` or `promises.confirms-title`. Every item carries a
// @spec marker. A name starting `contracts.` names a service operation
// and must resolve in spec/contracts/.
//
// Checks: Format link, Sections, Items, References, Coverage, Nothing
// extra, Slices, Findings, Width, Provenance, and for a skill, Skill
// (SKILL.md's frontmatter has the contract's name and a description)
// and Outputs (each output links to a format reference at a tag).
//
// Output: one line per finding, `CHECK: message (file:line)`, errors
// first, then notes, then a summary line. Exit 1 on any error, 2 on a
// usage error or unreadable input, 0 otherwise.

import fs from 'node:fs';
import path from 'node:path';
import { parseDocument } from 'yaml';
import { findSpecMarkers, withoutByteOrderMark } from 'spec-links';
import { lineAt, readMarkers, startChecks } from './contract-checks.mjs';

const KINDS = {
  script: {
    files: ['cli.draft.md', 'cli.md'],
    reference: 'script.md',
    sections: ['Usage', 'Arguments and options', 'Environment', 'Reads', 'Writes', 'Exit codes'],
    itemless: ['Usage'],
    callsOnly: [],
  },
  skill: {
    files: ['contract.draft.md', 'contract.md'],
    reference: 'skill.md',
    sections: ['Arguments', 'Outputs', 'Calls', 'Promises'],
    itemless: [],
    callsOnly: ['Calls'],
  },
};

const checks = startChecks('check-markdown-contract');
const { specDir, packageRoot, label, error, extra, usage, folders, resolver } = checks;

let kind = null;
let contract = null;
for (const [name, spec] of Object.entries(KINDS)) {
  const found = spec.files.map((base) => path.join(specDir, base)).find((file) => fs.existsSync(file));
  if (found) {
    if (contract) usage('spec/ holds both cli.md and contract.md; a component has one kind');
    kind = name;
    contract = found;
  }
}
if (!contract) usage(`${folders[0]} holds no cli.md or contract.md, nor a draft of one`);

const spec = KINDS[kind];
const file = label(contract);
const text = withoutByteOrderMark(fs.readFileSync(contract, 'utf8'));
const lines = text.split(/\r?\n/);
const slug = (heading) => heading.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// ---------------------------------------------------------------------
// Reading the contract: the title, the sections, and their items
// ---------------------------------------------------------------------

// Where each line starts in the text, counting CRLF endings as they are.
const offsets = [0];
for (let i = 0; i < text.length; i += 1) if (text[i] === '\n') offsets.push(i + 1);

let title = null;
const sections = [];
let fence = false;
lines.forEach((line, index) => {
  if (/^\s*(```|~~~)/.test(line)) fence = !fence;
  if (fence) return;
  const h1 = /^# +(.+?)\s*$/.exec(line);
  if (h1 && title === null) title = { text: h1[1].replace(/`/g, ''), line: index + 1 };
  const h2 = /^## +(.+?)\s*$/.exec(line);
  if (h2) sections.push({ heading: h2[1], line: index + 1, start: index + 1, end: lines.length });
});
sections.forEach((section, index) => {
  if (index + 1 < sections.length) section.end = sections[index + 1].line - 1;
});

if (!title) error('Sections', 'the contract has no `# <name>` title', file, 1);

// The sections the kind's reference lists, all present, in order.
const headings = sections.map((section) => section.heading);
for (const expected of spec.sections) {
  if (!headings.includes(expected)) error('Sections', `section "## ${expected}" is missing`, file, 1);
}
for (const section of sections) {
  if (!spec.sections.includes(section.heading)) {
    error('Sections', `"## ${section.heading}" isn't a section of a ${kind} contract`, file, section.line);
  }
}
const order = headings.filter((heading) => spec.sections.includes(heading));
if (order.join('\n') !== spec.sections.filter((heading) => headings.includes(heading)).join('\n')) {
  error('Sections', `sections are out of order; they go ${spec.sections.join(', ')}`, file, 1);
}

/** Markers in lines [from, to) of the file, with file line numbers. */
function markersIn(from, to) {
  const start = offsets[from];
  const body = text.slice(start, to < offsets.length ? offsets[to] : text.length);
  return readMarkers(body, findSpecMarkers).map((marker) => ({
    ...marker,
    line: lineAt(text, start + marker.start),
  }));
}

const items = [];
const claimedLines = new Set();
for (const section of sections) {
  if (!spec.sections.includes(section.heading) || spec.itemless.includes(section.heading)) continue;
  const key = slug(section.heading);
  let content = 0;
  let header = true;
  for (let index = section.start; index < section.end; index += 1) {
    const line = lines[index];
    if (line.trim() === '') continue;
    content += 1;
    if (/^\s*\|/.test(line)) {
      // The header row and the separator row aren't items.
      if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) {
        header = false;
        continue;
      }
      if (header) continue;
      const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());
      const name = cells[0].replace(/`/g, '');
      items.push({ name: `${key}.${name}`, plain: name, section: section.heading, line: index + 1, end: index + 1, markers: markersIn(index, index + 1) });
      claimedLines.add(index);
      continue;
    }
    header = true;
    const listed = /^[-*] +`([^`]+)`\s*:/.exec(line);
    if (listed) {
      let last = index + 1;
      while (last < section.end && /^\s{2,}\S/.test(lines[last])) last += 1;
      items.push({ name: `${key}.${listed[1]}`, plain: listed[1], section: section.heading, line: index + 1, end: last, markers: markersIn(index, last) });
      for (let at = index; at < last; at += 1) claimedLines.add(at);
      index = last - 1;
      continue;
    }
    if (/^None\.?$/.test(line.trim())) continue;
    if (/^[-*] /.test(line)) {
      error('Items', 'a list line opens with its name in backticks and a colon: - `name`: ...', file, index + 1);
    }
  }
  if (content === 0) error('Sections', `"## ${section.heading}" is empty; write "None" if it has nothing`, file, section.line);
}

// ---------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------

checks.checkFindings();
const required = checks.readSlices();
checks.checkFormatLink(text, file, spec.reference);

const exempt = (line) => {
  const content = line.trim().replace(/^[-*]\s*/, '');
  return /^\s*\|/.test(line) || /https?:\/\//.test(line) || /^@spec\([^()]*\)$/.test(content) || !/\s/.test(content);
};
checks.checkWidth(text, file, exempt);

// Markers outside any item.
lines.forEach((line, index) => {
  if (claimedLines.has(index)) return;
  for (const marker of markersIn(index, index + 1)) {
    error('References', `@spec(${marker.reference}) isn't on an item`, file, marker.line);
  }
});

for (const item of items) {
  if (!item.markers.length) extra(`${item.name} serves no requirement`, file, item.line);
  const isCall = item.plain.startsWith('contracts.');
  if (spec.callsOnly.includes(item.section) && !isCall) {
    error('Items', `${item.name}: a call is named by its operation, contracts.<callee>.<file>.<type>.<field>`, file, item.line);
  }
  if (isCall) {
    const target = resolver.resolve(item.plain, { file: contract, line: item.line, column: 1 });
    if (!target.ok) error('References', `${item.plain} doesn't resolve: ${target.message}`, file, item.line);
  }
  if (kind === 'skill' && item.section === 'Outputs') {
    const body = lines.slice(item.line - 1, item.end).join(" ");
    if (!/https:\/\/github\.com\/\S+\/blob\/v\d+(\.\d+)*\/\S+\.md/.test(body)) {
      error('Outputs', `${item.name} doesn't link to a format reference at a tag`, file, item.line);
    }
  }
}

checks.checkMarkers(items, required, contract, 'item');
checks.checkProvenance(items, required, contract, 'item');

if (kind === 'skill') {
  const skillFile = ['SKILL.md'].map((base) => path.join(packageRoot, base)).find((f) => fs.existsSync(f));
  if (!skillFile) {
    error('Skill', 'SKILL.md is missing; its frontmatter holds the name and description', 'SKILL.md', 1);
  } else {
    const skillText = withoutByteOrderMark(fs.readFileSync(skillFile, 'utf8'));
    const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(skillText);
    const data = front ? parseDocument(front[1]).toJSON() ?? {} : {};
    if (!front) error('Skill', 'SKILL.md has no frontmatter', 'SKILL.md', 1);
    else {
      if (title && data.name !== title.text) {
        error('Skill', `SKILL.md's name is ${data.name}, but the contract's title is ${title.text}`, 'SKILL.md', 2);
      }
      if (!data.description || !String(data.description).trim()) {
        error('Skill', 'SKILL.md has no description', 'SKILL.md', 2);
      }
    }
  }
}

checks.finish(contract);
