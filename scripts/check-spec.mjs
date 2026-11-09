#!/usr/bin/env node
// Checks a service spec folder: the entity, scalar and value-type YAML
// files and the GraphQL schema, against the spec-service formats.
//
// Usage:
//   node check-spec.mjs <spec folder>
//     [--solution <solution folder> --component <key>] [--modify]
//
// Output: one line per finding, `CHECK: message (file:line)`, errors
// first, then notes, then a summary line. Exit 1 on any error, 2 on a
// usage error or unreadable input, 0 otherwise.
//
// Drafts: a file named x.draft.yaml (or schema.draft.graphql) is
// checked in place of x.yaml (schema.graphql) when both exist, and on
// its own when there is no final. An empty entity, scalar or value-type
// draft removes its final instead. Findings cite the draft's name; a
// closing note lists the drafts. framework.graphql is never drafted.
//
// It never opens requirements/. With --solution it reads the solution
// spec, and from it only the component's requirements; it looks at
// whether findings/ holds a file, and reads model-providers/<name>.yaml
// for every model provider the spec names (three fields of it). The
// solution spec is solution-spec.yaml; when the folder has none, it
// falls back to solution-excerpt.yaml, the name the skill's own
// example uses.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Kind,
  Source,
  parse,
  concatAST,
  buildASTSchema,
  validateSchema,
  getDirectiveValues,
  getLocation,
  getNamedType,
  getNullableType,
  isEnumType,
  isInputObjectType,
  isListType,
  isNonNullType,
  isObjectType,
  isUnionType,
} from 'graphql';
// buildASTSchema runs these same SDL rules but throws one plain Error
// with the messages joined and the positions lost. Running them here
// keeps a file and line on every finding.
import { validateSDL } from 'graphql/validation/validate.mjs';
import {
  parseDocument,
  LineCounter,
  isMap,
  isScalar,
  isSeq,
  visit as visitYaml,
} from 'yaml';

// ---------------------------------------------------------------------
// Tables. These mirror references/entity-spec-format.md: every YAML
// field name, default and allowed value the checker knows lives here,
// so a change to the format is a change to this block.
//
// Shapes: scalar (any YAML scalar), bool, list (a sequence of scalars),
// map, enum (a scalar from `values`), scalar-or-list, any.
// ---------------------------------------------------------------------

const BUILT_IN_TYPES = [
  'short-text', 'long-text', 'whole-number', 'decimal', 'yes-no',
  'date', 'date-time', 'one-of',
];

// Framework scalars and value types are opted into with a std. path.
// The starter set is std.email, std.url, std.duration and std.money;
// the checker accepts any std.<name> path, since the set grows with
// the framework.
const STD_PATH = /^std\.[a-z][a-z0-9-]*$/;

// A <prefix>.<name> path whose prefix is neither an entity, scalar nor
// value type of this service, nor std, names a type from a shared spec
// package. It's accepted like std. and noted as unchecked.
const SHARED_PATH = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/;

// The five sensitivity levels. A property set by AI has at least the
// level of its most sensitive input, in SENSITIVITY_ORDER; secret is
// never sent to a model, so it has no place in that order.
const SENSITIVITY_LEVELS = ['none', 'personal', 'sensitive', 'confidential', 'secret'];
const SENSITIVITY_ORDER = ['none', 'confidential', 'personal', 'sensitive'];
const NEEDS_CATEGORY = ['personal', 'sensitive'];

// A draft file's name carries this before its extension.
const DRAFT = '.draft';

const ENTITY_FILE = {
  format: { required: true, shape: 'scalar' },
  entity: { required: true, shape: 'scalar' },
  description: { required: true, shape: 'scalar' },
  synonyms: { shape: 'list' },
  identity: { required: true, shape: 'map' },
  // tenant | global | <entity>
  'belongs-to': { shape: 'scalar', default: 'tenant' },
  properties: { required: true, shape: 'map' },
  boundary: { shape: 'map' },
  lifecycles: { shape: 'map' },
  rules: { shape: 'map' },
  definitions: { shape: 'map' },
  history: { shape: 'map' },
};

const IDENTITY = {
  'same-when': { required: true, shape: 'scalar' },
  judgement: { shape: 'scalar' },
  'referred-to-as': { required: true, shape: 'scalar' },
  serves: { shape: 'list' },
};

const PROPERTY = {
  meaning: { shape: 'scalar' },
  type: { required: true, shape: 'scalar' },
  values: { shape: 'list' },
  required: { shape: 'bool', default: false },
  default: { shape: 'any' },
  'set-by': {
    shape: 'enum',
    values: ['user', 'system', 'ai', 'outside', 'calculated'],
    default: 'user',
  },
  calculated: { shape: 'map' },
  // only with set-by: ai: the model provider, and the keys of this
  // entity's properties sent to it
  provider: { shape: 'scalar' },
  inputs: { shape: 'list' },
  'on-delete': { shape: 'scalar' },
  'on-merge': { shape: 'scalar' },
  changeable: { shape: 'bool', default: true },
  limits: { shape: 'map' },
  sensitivity: { shape: 'enum', values: SENSITIVITY_LEVELS, default: 'none' },
  // only with sensitivity personal or sensitive
  'sensitivity-category': { shape: 'scalar' },
  untrusted: { shape: 'bool', default: false },
};

// Fields a property has only when set-by: ai, and then always.
const AI_FIELDS = ['provider', 'inputs'];

const CALCULATED = {
  rule: { required: true, shape: 'scalar' },
  examples: { shape: 'any' },
  // always | at <business event>
  when: { shape: 'scalar', default: 'always' },
};

const LIMITS = {
  range: { shape: 'scalar' },
  format: { shape: 'scalar' },
};

// The section exists only when the entity owns parts, so owns and
// on-delete are required once it does.
const BOUNDARY = {
  owns: { required: true, shape: 'list' },
  together: { shape: 'list' },
  'on-delete': { required: true, shape: 'scalar' },
};

const LIFECYCLE = {
  starts: { required: true, shape: 'scalar' },
  states: { required: true, shape: 'map' },
  transitions: { required: true, shape: 'map' },
  // default: none
  final: { shape: 'list' },
  serves: { shape: 'list' },
};

const TRANSITION = {
  from: { required: true, shape: 'scalar-or-list' },
  to: { required: true, shape: 'scalar' },
  after: { shape: 'scalar' },
  serves: { required: true, shape: 'list' },
};

const RULE = {
  rule: { required: true, shape: 'scalar' },
  scope: {
    shape: 'enum',
    values: ['record', 'records', 'entities'],
    default: 'record',
  },
  strictness: { shape: 'enum', values: ['never', 'warning'], default: 'never' },
  certainty: {
    shape: 'enum',
    values: ['exact', 'judgement'],
    default: 'exact',
  },
  // There is no enforced-by: an entity spec holds only rules the
  // service itself makes true.
  holds: { shape: 'scalar' },
  breaks: { shape: 'scalar' },
  serves: { required: true, shape: 'list' },
};

const DEFINITION = {
  kind: { required: true, shape: 'enum', values: ['condition', 'measure'] },
  definition: { required: true, shape: 'scalar' },
  examples: { shape: 'any' },
  'as-of': { shape: 'bool', default: false },
  serves: { required: true, shape: 'list' },
};

const HISTORY = {
  changes: { shape: 'bool', default: false },
  // default: kept until removed
  retention: { shape: 'scalar' },
  erasure: { shape: 'enum', values: ['delete', 'anonymize'], default: 'delete' },
  'erasure-properties': { shape: 'list' },
  // one line, only when a stakes question led to keeping history or
  // a retention period
  why: { shape: 'scalar' },
};

const SCALAR_FILE = {
  format: { required: true, shape: 'scalar' },
  scalar: { required: true, shape: 'scalar' },
  base: {
    required: true,
    shape: 'enum',
    values: BUILT_IN_TYPES.filter((type) => type !== 'one-of'),
  },
  description: { required: true, shape: 'scalar' },
  // A scalar with no rule would be an alias of its base, and there
  // are no aliases: rules is required and holds at least one.
  rules: { required: true, shape: 'map' },
};

// Value-type rules have the same fields.
const SCALAR_RULE = {
  rule: { required: true, shape: 'scalar' },
  holds: { shape: 'scalar' },
  breaks: { shape: 'scalar' },
  serves: { required: true, shape: 'list' },
};

// A compound type defined like a scalar: its parts, and rules that
// span them. How a value is used (who sets it, sensitivity, trust)
// belongs to the entity property holding it, so a part has none of
// that. Each becomes `type <Name>` and `input <Name>Input`.
const VALUE_TYPE_FILE = {
  format: { required: true, shape: 'scalar' },
  'value-type': { required: true, shape: 'scalar' },
  description: { required: true, shape: 'scalar' },
  properties: { required: true, shape: 'map' },
  rules: { shape: 'map' },
};

const PART = {
  meaning: { shape: 'scalar' },
  // a built-in other than one-of, a scalar or another value type;
  // never an entity (a link) or a lifecycle
  type: { required: true, shape: 'scalar' },
  required: { shape: 'bool', default: false },
  limits: { shape: 'map' },
};

// The sections a path can enter: <entity>.<section>.<key>.
const ENTITY_SECTIONS = [
  'description', 'synonyms', 'identity', 'belongs-to', 'properties',
  'boundary', 'lifecycles', 'rules', 'definitions', 'history',
];
const VALUE_TYPE_SECTIONS = ['description', 'properties', 'rules'];

// A lifecycle-typed property is always required, starts in the
// lifecycle's starting state and is set by the service, so it never
// declares these.
const NOT_ON_LIFECYCLE_PROPERTY = ['required', 'default', 'set-by'];

// Which reference each kind of file links to, and the shape of a
// fixed-version link: a GitHub blob URL whose ref segment is a tag.
const FORMAT_REFERENCE = {
  entity: 'entity-spec-format.md',
  scalar: 'entity-spec-format.md',
  'value-type': 'entity-spec-format.md',
  schema: 'operation-spec-format.md',
};
const FORMAT_LINK =
  /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/blob\/([^/\s]+)\/references\/([^/\s]+)$/;
const TAG_SHAPE = /^v\d+(\.\d+)*$/;

// What each @spec argument may point at. `path` may point anywhere, and
// `serves` holds requirement keys, not paths.
const SPEC_TARGETS = {
  creates: ['entity'],
  performs: ['transition'],
  changes: ['property'],
  removes: ['entity'],
  enforces: ['rule', 'identity'],
  requires: ['rule', 'identity'],
  applies: ['definition'],
};
const ERROR_TYPE_TARGETS = ['identity', 'rule', 'transition'];

// A Query field reads; these @spec arguments describe a write.
const WRITE_ARGUMENTS = ['creates', 'performs', 'changes', 'removes', 'enforces', 'requires'];

// GraphQL names no entity, scalar, value type or section may produce,
// plus the suffixes kept for generated types.
const RESERVED_NAMES = [
  'Query', 'Mutation', 'Role', 'Error', 'Effect', 'NotFound',
  'Date', 'DateTime', 'Decimal', 'Cursor',
];
const RESERVED_SUFFIXES = ['Page', 'Payload', 'Error', 'Input'];

// What the checker reads from a solution's model-providers/<name>.yaml.
// The format is the solution's, not this skill's.
const DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

const KEBAB = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const WIDTH = 70;

// ---------------------------------------------------------------------
// Findings and small helpers
// ---------------------------------------------------------------------

const findings = [];

function error(check, message, file, line) {
  findings.push({ check, message, file, line, note: false });
}

function note(check, message, file, line) {
  findings.push({ check, message, file, line, note: true });
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

function usage(message) {
  fail(
    `${message}\nUsage: node check-spec.mjs <spec folder>` +
      ' [--solution <solution folder> --component <key>] [--modify]',
  );
}

const pascal = (kebab) =>
  kebab
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');

const camel = (kebab) => {
  const name = pascal(kebab);
  return name.charAt(0).toLowerCase() + name.slice(1);
};

const screaming = (kebab) => kebab.toUpperCase().replace(/-/g, '_');

const KIND_WORDS = {
  entity: 'an entity',
  scalar: 'a scalar',
  'value-type': 'a value type',
  part: 'a part of a value type',
  'value-type-rule': 'a value type rule',
  std: 'a framework type',
  shared: 'a shared package type',
  identity: 'an identity',
  property: 'a property',
  lifecycle: 'a lifecycle',
  state: 'a state',
  transition: 'a transition',
  rule: 'a rule',
  'scalar-rule': 'a scalar rule',
  definition: 'a definition',
  section: 'a section',
};

const kindWords = (kinds) => kinds.map((kind) => KIND_WORDS[kind]).join(' or ');

// ---------------------------------------------------------------------
// Arguments and files
// ---------------------------------------------------------------------

function parseArguments(argv) {
  const options = { specDir: null, solutionDir: null, component: null, modify: false };
  for (let i = 0; i < argv.length; i += 1) {
    const argument = argv[i];
    if (argument === '--solution') {
      options.solutionDir = argv[i + 1];
      i += 1;
    } else if (argument === '--component') {
      options.component = argv[i + 1];
      i += 1;
    } else if (argument === '--modify') {
      options.modify = true;
    } else if (argument.startsWith('--')) {
      usage(`Unknown option ${argument}`);
    } else if (options.specDir) {
      usage('Only one spec folder is allowed');
    } else {
      options.specDir = argument;
    }
  }
  if (!options.specDir) usage('A spec folder is required');
  if (options.solutionDir === undefined || options.component === undefined) {
    usage('--solution and --component each take a value');
  }
  if (Boolean(options.solutionDir) !== Boolean(options.component)) {
    usage('--solution and --component go together');
  }
  return options;
}

// A leading byte-order mark, which some editors write, is dropped so
// line 1 and the column counts see the text itself.
const stripBom = (text) => text.replace(/^﻿/, '');

function readText(file, label) {
  try {
    return stripBom(fs.readFileSync(file, 'utf8'));
  } catch (cause) {
    return fail(`Cannot read ${label}: ${cause.message}`);
  }
}

function readBytes(file, label) {
  try {
    return fs.readFileSync(file);
  } catch (cause) {
    return fail(`Cannot read ${label}: ${cause.message}`);
  }
}

// The draft files found, for the closing note: `${folder}/${name}` and
// what each shadows, if anything.
const drafts = [];

// Whether a file holds nothing but whitespace and a byte-order mark.
const isBlank = (file) => fs.readFileSync(file, 'utf8').replace(/^﻿/, '').trim() === '';

// The files of one folder to check: a draft shadows its final namesake
// when both exist, and stands on its own when there is no final.
// Each is { name, base, draft }, where base is the name without
// `.draft` and the extension, which entity/scalar/value-type must say.
// With `only`, files of any other base are left out: unlisted and not
// recorded as drafts. With `removable`, an empty draft marks its final
// as removed: both are left out, and the draft is recorded as a
// removal. An empty draft with no final to remove is an error.
function listSpecFiles(dir, folder, extension, only, removable = false) {
  if (!fs.existsSync(dir)) return [];
  const draftOf = (name) =>
    name.endsWith(DRAFT + extension) ? name.slice(0, -(DRAFT + extension).length) : null;
  const baseOf = (name) => draftOf(name) ?? name.slice(0, -extension.length);
  const names = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(extension))
    .filter((name) => only === undefined || baseOf(name) === only)
    .sort();
  const drafted = new Set(names.map(draftOf).filter((base) => base !== null));
  const files = [];
  for (const name of names) {
    const base = draftOf(name);
    if (base !== null) {
      const final = `${base}${extension}`;
      const label = folder ? `${folder}/${name}` : name;
      const finalLabel = folder ? `${folder}/${final}` : final;
      const hasFinal = names.includes(final);
      if (removable && isBlank(path.join(dir, name))) {
        if (hasFinal) {
          drafts.push(`${label} (removes ${finalLabel})`);
        } else {
          error(
            'Drafts',
            `${label} is empty, which marks a removal, but there's no ${finalLabel} to remove`,
            label,
            1,
          );
        }
        continue;
      }
      drafts.push(hasFinal ? `${label} (shadows ${finalLabel})` : `${label} (no final)`);
      files.push({ name, base, draft: true });
    } else if (!drafted.has(name.slice(0, -extension.length))) {
      files.push({ name, base: name.slice(0, -extension.length), draft: false });
    }
  }
  return files;
}

// A parsed YAML file: `file` is the label used in findings, `draft`
// whether the file is a draft (its name carries .draft).
function loadYaml(absolute, file, draft = false) {
  const text = readText(absolute, file);
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter });
  return { file, text, doc, lineCounter, draft };
}

const lineOf = (yf, node) =>
  node && node.range ? yf.lineCounter.linePos(node.range[0]).line : 1;

// ---------------------------------------------------------------------
// YAML node helpers
// ---------------------------------------------------------------------

function entriesOf(node) {
  if (!isMap(node)) return [];
  return node.items.map((pair) => ({
    key: String(isScalar(pair.key) ? pair.key.value : pair.key),
    keyNode: pair.key,
    value: pair.value,
  }));
}

const get = (node, key) => entriesOf(node).find((entry) => entry.key === key)?.value;

function textOf(node) {
  if (!isScalar(node) || node.value === null || node.value === undefined) return undefined;
  return String(node.value);
}

// A list of scalars, or a single scalar, as [{ value, node }].
function itemsOf(node) {
  if (isSeq(node)) {
    return node.items
      .filter((item) => isScalar(item) && item.value !== null)
      .map((item) => ({ value: String(item.value), node: item }));
  }
  if (isScalar(node) && node.value !== null && node.value !== undefined) {
    return [{ value: String(node.value), node }];
  }
  return [];
}

const isFilledScalar = (node) =>
  isScalar(node) && node.value !== null && node.value !== undefined;

const isScalarList = (node) => isSeq(node) && node.items.every(isScalar);

function shapeOk(node, field) {
  switch (field.shape) {
    case 'scalar':
      return isFilledScalar(node);
    case 'bool':
      return isScalar(node) && typeof node.value === 'boolean';
    case 'list':
      return isScalarList(node);
    case 'map':
      return isMap(node);
    case 'enum':
      return isScalar(node) && field.values.includes(node.value);
    case 'scalar-or-list':
      return isFilledScalar(node) || isScalarList(node);
    default:
      return true;
  }
}

function shapeWords(field) {
  switch (field.shape) {
    case 'scalar':
      return 'a value';
    case 'bool':
      return 'true or false';
    case 'list':
      return 'a list';
    case 'map':
      return 'a mapping';
    case 'enum':
      return `one of ${field.values.join(', ')}`;
    case 'scalar-or-list':
      return 'a value or a list';
    default:
      return 'anything';
  }
}

// Checks a mapping against a field table: only allowed fields, all the
// required ones, each with its shape. Returns false when `node` isn't
// a mapping at all, so callers can stop there.
function checkFields(yf, node, table, label, atNode) {
  if (!isMap(node)) {
    error('Fields', `${label} must be a mapping`, yf.file, lineOf(yf, atNode ?? node));
    return false;
  }
  const present = new Set();
  for (const { key, keyNode, value } of entriesOf(node)) {
    const field = table[key];
    if (!field) {
      error('Fields', `unknown field ${key} on ${label}`, yf.file, lineOf(yf, keyNode));
      continue;
    }
    present.add(key);
    if (!shapeOk(value, field)) {
      error(
        'Fields',
        `${label}.${key} must be ${shapeWords(field)}`,
        yf.file,
        lineOf(yf, keyNode),
      );
    }
  }
  for (const [key, field] of Object.entries(table)) {
    if (field.required && !present.has(key)) {
      error('Fields', `${label} is missing ${key}`, yf.file, lineOf(yf, atNode ?? node));
    }
  }
  return true;
}

function checkKebab(yf, name, node, what) {
  if (!KEBAB.test(name)) {
    error('Names', `${what} isn't kebab-case`, yf.file, lineOf(yf, node));
  }
}

// The entity/scalar/value-type field says the file's name, without
// .draft when the file is a draft.
function checkFileName(yf, field, node, expectedName) {
  const value = textOf(node);
  if (value === undefined || value === expectedName) return;
  const fileName = yf.file.slice(yf.file.lastIndexOf('/') + 1);
  error(
    'Fields',
    `${field} is ${value} but the file is ${fileName}` +
      (yf.draft ? `; a draft keeps the final name ${expectedName}` : ''),
    yf.file,
    lineOf(yf, node),
  );
}

function checkFormatLink(file, url, kind, line) {
  const reference = FORMAT_REFERENCE[kind];
  const match = FORMAT_LINK.exec(url ?? '');
  if (!match) {
    error(
      'Format links',
      `format isn't a GitHub blob link to a version of ${reference}`,
      file,
      line,
    );
  } else if (match[2] !== reference) {
    error('Format links', `format points at ${match[2]}, not ${reference}`, file, line);
  } else if (!TAG_SHAPE.test(match[1])) {
    error(
      'Format links',
      `format points at ${match[1]}, which isn't a tag such as v0.1`,
      file,
      line,
    );
  }
}

// Every serves key found, for the coverage checks: { key, file, line }.
const servesEntries = [];

function recordServes(yf, node, atNode, what, mustBeNonEmpty) {
  const items = itemsOf(node);
  for (const item of items) {
    servesEntries.push({ key: item.value, file: yf.file, line: lineOf(yf, item.node) });
  }
  if (mustBeNonEmpty && items.length === 0) {
    error('Nothing extra', `${what} has no serves`, yf.file, lineOf(yf, atNode));
  }
}

// Every place a model provider is named, for the Model calls check:
// { provider, file, line, sends: [{ path, level, file, line }] }, where
// sends are the properties whose values reach the model.
const providerUses = [];

const sensitivityOf = (property) => property.sensitivity ?? 'none';

// ---------------------------------------------------------------------
// Indexing the YAML files
// ---------------------------------------------------------------------

const entities = new Map();
const scalars = new Map();
const valueTypes = new Map();

function indexEntity(yf, expectedName) {
  const root = yf.doc.contents;
  const entity = {
    name: expectedName,
    file: yf.file,
    yf,
    root,
    identity: undefined,
    belongsTo: ENTITY_FILE['belongs-to'].default,
    belongsToNode: undefined,
    owns: [],
    properties: new Map(),
    lifecycles: new Map(),
    rules: new Map(),
    definitions: new Map(),
  };
  checkKebab(yf, expectedName, root, `entity file name ${expectedName}`);
  if (!checkFields(yf, root, ENTITY_FILE, 'top level', root)) return entity;

  checkFileName(yf, 'entity', get(root, 'entity'), expectedName);
  const format = get(root, 'format');
  if (format !== undefined) {
    checkFormatLink(yf.file, textOf(format), 'entity', lineOf(yf, format));
  }

  entity.identity = get(root, 'identity');
  if (entity.identity !== undefined) {
    const identityKey = entriesOf(root).find((entry) => entry.key === 'identity').keyNode;
    if (checkFields(yf, entity.identity, IDENTITY, 'identity', identityKey)) {
      recordServes(yf, get(entity.identity, 'serves'), identityKey, 'identity', false);
    }
  }

  const belongsTo = get(root, 'belongs-to');
  if (textOf(belongsTo) !== undefined) {
    entity.belongsTo = textOf(belongsTo);
    entity.belongsToNode = belongsTo;
  }

  for (const property of entriesOf(get(root, 'properties'))) {
    const label = `property ${property.key}`;
    checkKebab(yf, property.key, property.keyNode, label);
    // {history} would name the section, not the property.
    if (Object.keys(ENTITY_FILE).includes(property.key)) {
      error(
        'Names',
        `${label} shares its name with a top-level field, so {${property.key}} would be ambiguous`,
        yf.file,
        lineOf(yf, property.keyNode),
      );
    }
    const record = {
      keyNode: property.keyNode,
      node: property.value,
      type: undefined,
      typeNode: undefined,
      setBy: PROPERTY['set-by'].default,
      sensitivity: PROPERTY.sensitivity.default,
      values: [],
    };
    entity.properties.set(property.key, record);
    if (!checkFields(yf, property.value, PROPERTY, label, property.keyNode)) continue;

    record.typeNode = get(property.value, 'type');
    record.type = textOf(record.typeNode);
    record.setBy = textOf(get(property.value, 'set-by')) ?? record.setBy;
    record.sensitivity = textOf(get(property.value, 'sensitivity')) ?? record.sensitivity;
    const values = get(property.value, 'values');
    record.values = itemsOf(values).map((item) => item.value);

    if (values !== undefined && record.type !== 'one-of') {
      error(
        'Fields',
        `${label} has values but its type isn't one-of`,
        yf.file,
        lineOf(yf, property.keyNode),
      );
    }
    if (record.type === 'one-of' && record.values.length === 0) {
      error('Fields', `${label} is one-of but has no values`, yf.file, lineOf(yf, property.keyNode));
    }
    for (const item of itemsOf(values)) {
      checkKebab(yf, item.value, item.node, `value ${item.value} of ${label}`);
    }

    const calculated = get(property.value, 'calculated');
    if (calculated !== undefined) {
      if (record.setBy !== 'calculated') {
        error(
          'Fields',
          `${label} has calculated but its set-by isn't calculated`,
          yf.file,
          lineOf(yf, property.keyNode),
        );
      }
      checkFields(yf, calculated, CALCULATED, `${label}.calculated`, property.keyNode);
    }

    const limits = get(property.value, 'limits');
    if (limits !== undefined) {
      checkFields(yf, limits, LIMITS, `${label}.limits`, property.keyNode);
    }

    // sensitivity-category says what kind of personal data it is, so
    // it goes with personal or sensitive and nothing else.
    const hasCategory = get(property.value, 'sensitivity-category') !== undefined;
    if (hasCategory && get(property.value, 'sensitivity') === undefined) {
      error(
        'Fields',
        `${label} has sensitivity-category but no sensitivity`,
        yf.file,
        lineOf(yf, property.keyNode),
      );
    } else if (hasCategory && !NEEDS_CATEGORY.includes(record.sensitivity)) {
      error(
        'Fields',
        `${label} has sensitivity-category but its sensitivity is ` +
          `${record.sensitivity}, not ${NEEDS_CATEGORY.join(' or ')}`,
        yf.file,
        lineOf(yf, property.keyNode),
      );
    } else if (!hasCategory && NEEDS_CATEGORY.includes(record.sensitivity)) {
      error(
        'Fields',
        `${label} is ${record.sensitivity} but has no sensitivity-category`,
        yf.file,
        lineOf(yf, property.keyNode),
      );
    }

    for (const field of AI_FIELDS) {
      if (get(property.value, field) !== undefined && record.setBy !== 'ai') {
        error(
          'Fields',
          `${label} has ${field} but its set-by isn't ai`,
          yf.file,
          lineOf(yf, property.keyNode),
        );
      }
    }

    if (record.type !== undefined && record.type.startsWith('lifecycles.')) {
      for (const field of NOT_ON_LIFECYCLE_PROPERTY) {
        if (get(property.value, field) !== undefined) {
          error(
            'Fields',
            `${label} is lifecycle-typed and must not declare ${field}`,
            yf.file,
            lineOf(yf, property.keyNode),
          );
        }
      }
    }
  }

  // A property set by AI, once every property is known: it names its
  // provider and the sibling properties it sends, is untrusted text,
  // and is at least as sensitive as the most sensitive input. A secret
  // never reaches a model.
  for (const [key, record] of entity.properties) {
    if (record.setBy !== 'ai' || !isMap(record.node)) continue;
    const label = `property ${key}`;
    const line = lineOf(yf, record.keyNode);
    const providerNode = get(record.node, 'provider');
    const inputsNode = get(record.node, 'inputs');
    for (const field of AI_FIELDS) {
      if (get(record.node, field) === undefined) {
        error('Fields', `${label} is set-by: ai but has no ${field}`, yf.file, line);
      }
    }
    if (get(record.node, 'untrusted')?.value !== true) {
      error('Fields', `${label} is set-by: ai and must be untrusted: true`, yf.file, line);
    }

    const sends = [];
    let highest = 0;
    for (const item of itemsOf(inputsNode)) {
      const input = entity.properties.get(item.value);
      const itemLine = lineOf(yf, item.node);
      if (item.value === key) {
        error('Fields', `${label} lists itself in inputs`, yf.file, itemLine);
        continue;
      }
      if (!input) {
        error(
          'Fields',
          `${label} has input ${item.value}, which isn't a property of ${entity.name}`,
          yf.file,
          itemLine,
        );
        continue;
      }
      const level = sensitivityOf(input);
      if (level === 'secret') {
        error(
          'Fields',
          `${label} has input ${item.value}, which is secret and can never be sent to a model`,
          yf.file,
          itemLine,
        );
        continue;
      }
      highest = Math.max(highest, SENSITIVITY_ORDER.indexOf(level));
      sends.push({
        path: `${entity.name}.properties.${item.value}`,
        level,
        file: yf.file,
        line: itemLine,
      });
    }
    const own = SENSITIVITY_ORDER.indexOf(sensitivityOf(record));
    if (own !== -1 && own < highest) {
      error(
        'Fields',
        `${label} is set-by: ai with a ${SENSITIVITY_ORDER[highest]} input, ` +
          `so its sensitivity must be at least ${SENSITIVITY_ORDER[highest]}`,
        yf.file,
        line,
      );
    }
    const provider = textOf(providerNode);
    if (provider !== undefined) {
      providerUses.push({ provider, file: yf.file, line: lineOf(yf, providerNode), sends });
    }
  }

  const boundary = get(root, 'boundary');
  if (boundary !== undefined) {
    const boundaryKey = entriesOf(root).find((entry) => entry.key === 'boundary').keyNode;
    if (checkFields(yf, boundary, BOUNDARY, 'boundary', boundaryKey)) {
      entity.owns = itemsOf(get(boundary, 'owns'));
    }
  }

  for (const lifecycle of entriesOf(get(root, 'lifecycles'))) {
    const label = `lifecycle ${lifecycle.key}`;
    checkKebab(yf, lifecycle.key, lifecycle.keyNode, label);
    const record = {
      keyNode: lifecycle.keyNode,
      node: lifecycle.value,
      states: new Map(),
      transitions: new Map(),
    };
    entity.lifecycles.set(lifecycle.key, record);
    if (!checkFields(yf, lifecycle.value, LIFECYCLE, label, lifecycle.keyNode)) continue;

    for (const state of entriesOf(get(lifecycle.value, 'states'))) {
      checkKebab(yf, state.key, state.keyNode, `state ${state.key} of ${label}`);
      record.states.set(state.key, state);
    }
    const isState = (name) => record.states.has(name);

    const starts = textOf(get(lifecycle.value, 'starts'));
    if (starts !== undefined && !isState(starts)) {
      error(
        'Fields',
        `${label} starts in ${starts}, which isn't one of its states`,
        yf.file,
        lineOf(yf, get(lifecycle.value, 'starts')),
      );
    }
    for (const item of itemsOf(get(lifecycle.value, 'final'))) {
      if (!isState(item.value)) {
        error(
          'Fields',
          `${label} has final state ${item.value}, which isn't one of its states`,
          yf.file,
          lineOf(yf, item.node),
        );
      }
    }
    recordServes(yf, get(lifecycle.value, 'serves'), lifecycle.keyNode, label, false);

    for (const transition of entriesOf(get(lifecycle.value, 'transitions'))) {
      const transitionLabel = `transition ${lifecycle.key}.${transition.key}`;
      checkKebab(yf, transition.key, transition.keyNode, transitionLabel);
      record.transitions.set(transition.key, transition);
      if (!checkFields(yf, transition.value, TRANSITION, transitionLabel, transition.keyNode)) {
        continue;
      }
      for (const item of itemsOf(get(transition.value, 'from'))) {
        if (!isState(item.value)) {
          error(
            'Fields',
            `${transitionLabel} is from ${item.value}, which isn't a state`,
            yf.file,
            lineOf(yf, item.node),
          );
        }
      }
      const to = textOf(get(transition.value, 'to'));
      if (to !== undefined && !isState(to)) {
        error(
          'Fields',
          `${transitionLabel} goes to ${to}, which isn't a state`,
          yf.file,
          lineOf(yf, get(transition.value, 'to')),
        );
      }
      recordServes(
        yf,
        get(transition.value, 'serves'),
        transition.keyNode,
        transitionLabel,
        true,
      );
    }
  }

  for (const rule of entriesOf(get(root, 'rules'))) {
    const label = `rule ${rule.key}`;
    checkKebab(yf, rule.key, rule.keyNode, label);
    entity.rules.set(rule.key, rule);
    if (checkFields(yf, rule.value, RULE, label, rule.keyNode)) {
      recordServes(yf, get(rule.value, 'serves'), rule.keyNode, label, true);
    }
  }

  for (const definition of entriesOf(get(root, 'definitions'))) {
    const label = `definition ${definition.key}`;
    checkKebab(yf, definition.key, definition.keyNode, label);
    entity.definitions.set(definition.key, definition);
    if (checkFields(yf, definition.value, DEFINITION, label, definition.keyNode)) {
      recordServes(yf, get(definition.value, 'serves'), definition.keyNode, label, true);
    }
  }

  const history = get(root, 'history');
  if (history !== undefined) {
    const historyKey = entriesOf(root).find((entry) => entry.key === 'history').keyNode;
    if (checkFields(yf, history, HISTORY, 'history', historyKey)) {
      if (
        get(history, 'erasure-properties') !== undefined &&
        textOf(get(history, 'erasure')) !== 'anonymize'
      ) {
        error(
          'Fields',
          "history has erasure-properties but its erasure isn't anonymize",
          yf.file,
          lineOf(yf, historyKey),
        );
      }
      // why explains a decision to keep history or a retention period,
      // so it needs one of them; changes: false is no such decision.
      if (
        get(history, 'why') !== undefined &&
        get(history, 'changes')?.value !== true &&
        get(history, 'retention') === undefined
      ) {
        error(
          'Fields',
          'history has why but neither changes: true nor retention',
          yf.file,
          lineOf(yf, historyKey),
        );
      }
    }
  }

  return entity;
}

function indexScalar(yf, expectedName) {
  const root = yf.doc.contents;
  const scalar = { name: expectedName, file: yf.file, yf, root, rules: new Map() };
  checkKebab(yf, expectedName, root, `scalar file name ${expectedName}`);
  if (!checkFields(yf, root, SCALAR_FILE, 'top level', root)) return scalar;

  checkFileName(yf, 'scalar', get(root, 'scalar'), expectedName);
  const format = get(root, 'format');
  if (format !== undefined) {
    checkFormatLink(yf.file, textOf(format), 'scalar', lineOf(yf, format));
  }

  const rules = get(root, 'rules');
  if (isMap(rules) && rules.items.length === 0) {
    error('Fields', 'rules must hold at least one rule', yf.file, lineOf(yf, rules));
  }

  for (const rule of entriesOf(rules)) {
    const label = `rule ${rule.key}`;
    checkKebab(yf, rule.key, rule.keyNode, label);
    scalar.rules.set(rule.key, rule);
    if (checkFields(yf, rule.value, SCALAR_RULE, label, rule.keyNode)) {
      recordServes(yf, get(rule.value, 'serves'), rule.keyNode, `scalar ${label}`, true);
    }
  }
  return scalar;
}

function indexValueType(yf, expectedName) {
  const root = yf.doc.contents;
  const valueType = {
    name: expectedName,
    file: yf.file,
    yf,
    root,
    parts: new Map(),
    rules: new Map(),
  };
  checkKebab(yf, expectedName, root, `value type file name ${expectedName}`);
  if (!checkFields(yf, root, VALUE_TYPE_FILE, 'top level', root)) return valueType;

  checkFileName(yf, 'value-type', get(root, 'value-type'), expectedName);
  const format = get(root, 'format');
  if (format !== undefined) {
    checkFormatLink(yf.file, textOf(format), 'value-type', lineOf(yf, format));
  }

  const properties = get(root, 'properties');
  if (isMap(properties) && properties.items.length === 0) {
    error('Fields', 'properties must hold at least one part', yf.file, lineOf(yf, properties));
  }
  for (const part of entriesOf(properties)) {
    const label = `part ${part.key}`;
    checkKebab(yf, part.key, part.keyNode, label);
    if (Object.keys(VALUE_TYPE_FILE).includes(part.key)) {
      error(
        'Names',
        `${label} shares its name with a top-level field, so {${part.key}} would be ambiguous`,
        yf.file,
        lineOf(yf, part.keyNode),
      );
    }
    const record = {
      keyNode: part.keyNode,
      node: part.value,
      type: undefined,
      typeNode: undefined,
      required: PART.required.default,
    };
    valueType.parts.set(part.key, record);
    if (!checkFields(yf, part.value, PART, label, part.keyNode)) continue;
    record.typeNode = get(part.value, 'type');
    record.type = textOf(record.typeNode);
    record.required = get(part.value, 'required')?.value === true;
    const limits = get(part.value, 'limits');
    if (limits !== undefined) {
      checkFields(yf, limits, LIMITS, `${label}.limits`, part.keyNode);
    }
  }

  for (const rule of entriesOf(get(root, 'rules'))) {
    const label = `rule ${rule.key}`;
    checkKebab(yf, rule.key, rule.keyNode, label);
    valueType.rules.set(rule.key, rule);
    if (checkFields(yf, rule.value, SCALAR_RULE, label, rule.keyNode)) {
      recordServes(yf, get(rule.value, 'serves'), rule.keyNode, `value type ${label}`, true);
    }
  }
  return valueType;
}

// ---------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------

// True when a <prefix>.<name> path names a type from a shared spec
// package: its prefix is nothing of this service's and not std.
function isSharedPath(reference) {
  if (!SHARED_PATH.test(reference)) return false;
  const [prefix] = reference.split('.');
  return (
    prefix !== 'std' &&
    prefix !== 'lifecycles' &&
    !entities.has(prefix) &&
    !scalars.has(prefix) &&
    !valueTypes.has(prefix) &&
    !ENTITY_SECTIONS.includes(prefix) &&
    !VALUE_TYPE_SECTIONS.includes(prefix)
  );
}

// Resolves a path such as booking.rules.no-overlap to what it names:
// { kind, ... } or null. Short forms: <entity>.<property> and
// <value-type>.<part>, marked `short: true` because @spec paths must
// be written in full, and, given the entity, scalar or value type the
// text sits in, anything relative to it ({start}, {rules.no-overlap}).
// A std. or shared package path resolves without being looked up.
function resolvePath(reference, context) {
  const parts = reference.split('.');
  if (parts[0] === 'std' && parts.length === 2) return { kind: 'std' };
  let found = null;
  if (entities.has(parts[0])) {
    found = resolveInEntity(entities.get(parts[0]), parts.slice(1));
  } else if (scalars.has(parts[0])) {
    found = resolveInScalar(scalars.get(parts[0]), parts.slice(1));
  } else if (valueTypes.has(parts[0])) {
    found = resolveInValueType(valueTypes.get(parts[0]), parts.slice(1));
  }
  if (!found && context) found = resolvePath(`${context}.${reference}`, null);
  if (!found && isSharedPath(reference)) return { kind: 'shared' };
  return found;
}

function resolveInValueType(valueType, rest) {
  if (rest.length === 0) return { kind: 'value-type', valueType };
  const [section, key] = rest;
  if (!VALUE_TYPE_SECTIONS.includes(section)) {
    const part = valueType.parts.get(section);
    if (rest.length === 1 && part) {
      return { kind: 'part', valueType, key: section, part, short: true };
    }
    return null;
  }
  if (rest.length === 1) {
    return get(valueType.root, section) === undefined ? null : { kind: 'section', valueType };
  }
  if (rest.length !== 2) return null;
  if (section === 'properties' && valueType.parts.has(key)) {
    return { kind: 'part', valueType, key, part: valueType.parts.get(key) };
  }
  if (section === 'rules' && valueType.rules.has(key)) {
    return { kind: 'value-type-rule', valueType, key };
  }
  return null;
}

function resolveInEntity(entity, rest) {
  if (rest.length === 0) return { kind: 'entity', entity };
  const [section, key, sub, subKey] = rest;
  if (!ENTITY_SECTIONS.includes(section)) {
    const property = entity.properties.get(section);
    if (rest.length === 1 && property) {
      return { kind: 'property', entity, key: section, property, short: true };
    }
    return null;
  }
  if (rest.length === 1) {
    if (get(entity.root, section) === undefined) return null;
    return { kind: section === 'identity' ? 'identity' : 'section', entity };
  }
  switch (section) {
    case 'properties': {
      const property = entity.properties.get(key);
      return rest.length === 2 && property ? { kind: 'property', entity, key, property } : null;
    }
    case 'lifecycles': {
      const lifecycle = entity.lifecycles.get(key);
      if (!lifecycle) return null;
      if (rest.length === 2) return { kind: 'lifecycle', entity, key, lifecycle };
      if (rest.length === 4 && sub === 'transitions' && lifecycle.transitions.has(subKey)) {
        return { kind: 'transition', entity, key: subKey, lifecycle };
      }
      if (rest.length === 4 && sub === 'states' && lifecycle.states.has(subKey)) {
        return { kind: 'state', entity, key: subKey, lifecycle };
      }
      if (rest.length === 3 && get(lifecycle.node, sub) !== undefined) {
        return { kind: 'section', entity };
      }
      return null;
    }
    case 'rules':
      return rest.length === 2 && entity.rules.has(key) ? { kind: 'rule', entity, key } : null;
    case 'definitions':
      return rest.length === 2 && entity.definitions.has(key)
        ? { kind: 'definition', entity, key }
        : null;
    default:
      return null;
  }
}

function resolveInScalar(scalar, rest) {
  if (rest.length === 0) return { kind: 'scalar', scalar };
  if (rest.length === 2 && rest[0] === 'rules' && scalar.rules.has(rest[1])) {
    return { kind: 'scalar-rule', scalar, key: rest[1] };
  }
  if (rest.length === 1 && get(scalar.root, rest[0]) !== undefined) {
    return { kind: 'section', scalar };
  }
  return null;
}

// ---------------------------------------------------------------------
// Checks across the YAML files
// ---------------------------------------------------------------------

// What a `type:` names: built-in, lifecycle, entity, scalar,
// value-type, std, shared, or null when nothing. A lifecycle is looked
// up in the entity the property belongs to.
function classifyType(entity, type) {
  if (BUILT_IN_TYPES.includes(type)) return 'built-in';
  if (type.startsWith('lifecycles.')) {
    return entity?.lifecycles.has(type.slice('lifecycles.'.length)) ? 'lifecycle' : null;
  }
  if (entities.has(type)) return 'entity';
  if (scalars.has(type)) return 'scalar';
  if (valueTypes.has(type)) return 'value-type';
  if (STD_PATH.test(type)) return 'std';
  if (isSharedPath(type)) return 'shared';
  return null;
}

const sharedNote = (type, file, line) =>
  note('References', `${type} is a shared package reference and isn't checked`, file, line);

function checkTypes() {
  for (const entity of entities.values()) {
    for (const [key, property] of entity.properties) {
      if (property.type === undefined) continue;
      const path = `${entity.name}.properties.${key}`;
      const kind = classifyType(entity, property.type);
      const typeLine = lineOf(entity.yf, property.typeNode);
      if (kind === null) {
        error('References', `type ${property.type} of ${path} doesn't exist`, entity.file, typeLine);
        continue;
      }
      if (kind === 'shared') sharedNote(property.type, entity.file, typeLine);
      // on-delete and on-merge say what happens when the linked record
      // goes, so a link always has on-delete and nothing else has either.
      const isLink = kind === 'entity';
      const onDelete = get(property.node, 'on-delete');
      const onMerge = get(property.node, 'on-merge');
      const line = lineOf(entity.yf, property.keyNode);
      if (isLink && onDelete === undefined) {
        error('Fields', `${path} links to ${property.type} but has no on-delete`, entity.file, line);
      }
      if (!isLink && (onDelete !== undefined || onMerge !== undefined)) {
        error(
          'Fields',
          `${path} has on-delete or on-merge but its type isn't a link`,
          entity.file,
          line,
        );
      }
    }
  }

  // A part holds a value, never a record: no links, no lifecycles, and
  // no one-of, since a part has no values list to mirror.
  for (const valueType of valueTypes.values()) {
    for (const [key, part] of valueType.parts) {
      if (part.type === undefined) continue;
      const path = `${valueType.name}.properties.${key}`;
      const line = lineOf(valueType.yf, part.typeNode);
      const kind = part.type.startsWith('lifecycles.') ? 'lifecycle' : classifyType(null, part.type);
      if (kind === null) {
        error('References', `type ${part.type} of ${path} doesn't exist`, valueType.file, line);
      } else if (kind === 'entity') {
        error(
          'Fields',
          `type ${part.type} of ${path} is an entity; a part is never a link`,
          valueType.file,
          line,
        );
      } else if (kind === 'lifecycle') {
        error(
          'Fields',
          `type ${part.type} of ${path} is a lifecycle, which a part never holds`,
          valueType.file,
          line,
        );
      } else if (part.type === 'one-of') {
        error(
          'Fields',
          `type one-of of ${path} needs values, which a part can't have; use a scalar`,
          valueType.file,
          line,
        );
      } else if (kind === 'shared') {
        sharedNote(part.type, valueType.file, line);
      }
    }
  }
}

// Every {reference} inside a string value must resolve. The raw source
// of the scalar is scanned, so a folded block reports the right line.
function checkBraces(yf, context) {
  visitYaml(yf.doc, {
    Scalar(key, node) {
      if (typeof node.value !== 'string' || !node.range) return;
      const raw = yf.text.slice(node.range[0], node.range[1]);
      for (const match of raw.matchAll(/\{([^{}]+)\}/g)) {
        if (!resolvePath(match[1], context)) {
          error(
            'References',
            `{${match[1]}} doesn't resolve`,
            yf.file,
            yf.lineCounter.linePos(node.range[0] + match.index).line,
          );
        }
      }
    },
  });
}

function checkBoundaries() {
  for (const entity of entities.values()) {
    const parentName = entity.belongsTo;
    if (parentName !== 'tenant' && parentName !== 'global') {
      const parent = entities.get(parentName);
      const line = lineOf(entity.yf, entity.belongsToNode);
      if (!parent) {
        error(
          'Names',
          `${entity.name} belongs to ${parentName}, which isn't an entity`,
          entity.file,
          line,
        );
      } else if (!parent.owns.some((item) => item.value === entity.name)) {
        error(
          'Names',
          `${entity.name} belongs to ${parentName} but ${parentName}.boundary.owns doesn't list it`,
          entity.file,
          line,
        );
      }
    }
    for (const item of entity.owns) {
      const part = entities.get(item.value);
      const line = lineOf(entity.yf, item.node);
      if (!part) {
        error(
          'Names',
          `${entity.name}.boundary.owns lists ${item.value}, which isn't an entity`,
          entity.file,
          line,
        );
      } else if (part.belongsTo !== entity.name) {
        error(
          'Names',
          `${entity.name}.boundary.owns lists ${item.value} but its belongs-to is ${part.belongsTo}`,
          entity.file,
          line,
        );
      }
    }
  }
}

// One namespace: the GraphQL type names generated from entities,
// scalars, value types, one-of properties and lifecycles clash with
// nothing, including the reserved names. Returns the generated Page
// and Input type names so the schema side can tell them from stray
// ones.
function checkNames() {
  const generated = [];
  for (const entity of entities.values()) {
    const typeName = pascal(entity.name);
    generated.push({
      name: typeName,
      from: `entity ${entity.name}`,
      file: entity.file,
      line: 1,
    });
    generated.push({
      name: `${typeName}Page`,
      from: `the page type of ${entity.name}`,
      file: entity.file,
      line: 1,
      suffixed: true,
    });
    for (const [key, property] of entity.properties) {
      if (property.type !== 'one-of') continue;
      generated.push({
        name: typeName + pascal(key),
        from: `one-of property ${entity.name}.${key}`,
        file: entity.file,
        line: lineOf(entity.yf, property.keyNode),
      });
    }
    for (const [key, lifecycle] of entity.lifecycles) {
      generated.push({
        name: typeName + pascal(key),
        from: `lifecycle ${entity.name}.${key}`,
        file: entity.file,
        line: lineOf(entity.yf, lifecycle.keyNode),
      });
    }
  }
  for (const scalar of scalars.values()) {
    generated.push({
      name: pascal(scalar.name),
      from: `scalar ${scalar.name}`,
      file: scalar.file,
      line: 1,
    });
  }
  for (const valueType of valueTypes.values()) {
    const typeName = pascal(valueType.name);
    generated.push({
      name: typeName,
      from: `value type ${valueType.name}`,
      file: valueType.file,
      line: 1,
    });
    generated.push({
      name: `${typeName}Input`,
      from: `the input type of ${valueType.name}`,
      file: valueType.file,
      line: 1,
      suffixed: true,
    });
  }

  const seen = new Map();
  for (const item of generated) {
    if (!item.suffixed) {
      if (RESERVED_NAMES.includes(item.name)) {
        error(
          'Names',
          `${item.from} would produce the reserved GraphQL name ${item.name}`,
          item.file,
          item.line,
        );
        continue;
      }
      if (RESERVED_SUFFIXES.some((suffix) => item.name.endsWith(suffix))) {
        error(
          'Names',
          `${item.from} would produce ${item.name}; names ending in ` +
            `${RESERVED_SUFFIXES.join(', ')} are kept for generated types`,
          item.file,
          item.line,
        );
        continue;
      }
    }
    const other = seen.get(item.name);
    if (other) {
      error(
        'Names',
        `${item.from} and ${other.from} both produce the GraphQL name ${item.name}`,
        item.file,
        item.line,
      );
    } else {
      seen.set(item.name, item);
    }
  }
  const suffixed = generated.filter((item) => item.suffixed).map((item) => item.name);
  return {
    pageNames: new Set(suffixed.filter((name) => name.endsWith('Page'))),
    inputNames: new Set(suffixed.filter((name) => name.endsWith('Input'))),
  };
}

// ---------------------------------------------------------------------
// GraphQL
// ---------------------------------------------------------------------

const SCHEMA_EXTENSION = '.graphql';
const SCHEMA_BASE = 'schema';
const FRAMEWORK_FILE = 'framework.graphql';

// The schema file checked: schema.graphql, or schema.draft.graphql
// when that exists. Set in main before the schema is read.
let schemaFile = `${SCHEMA_BASE}${SCHEMA_EXTENSION}`;

// [file, line] of an AST node: its name where it has one, so a field
// with a description is reported where it's declared.
function locOf(node) {
  const target = node?.name?.loc ? node.name : node;
  if (!target || !target.loc) return [schemaFile, 1];
  return [target.loc.source.name, getLocation(target.loc.source, target.loc.start).line];
}

const inApp = (node) => node?.loc?.source?.name === schemaFile;

const directiveNode = (node, name) =>
  node?.directives?.find((directive) => directive.name.value === name);

function reportGraphqlError(graphqlError, fallbackFile) {
  const file = graphqlError.source?.name ?? fallbackFile;
  const line = graphqlError.locations?.[0]?.line ?? 1;
  error('Valid GraphQL', graphqlError.message, file, line);
}

// Every AST node that can carry directives, in document order.
function* nodesWithDirectives(node) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) yield* nodesWithDirectives(item);
    return;
  }
  if (Array.isArray(node.directives)) yield node;
  for (const [key, value] of Object.entries(node)) {
    if (key !== 'loc' && value && typeof value === 'object') yield* nodesWithDirectives(value);
  }
}

// Returns true when the schema built, so coverage can trust the serves
// keys collected from it.
function checkGraphql(specDir, referenceBytes, { pageNames, inputNames }) {
  const schemaText = readText(path.join(specDir, schemaFile), schemaFile);
  const frameworkBytes = readBytes(path.join(specDir, FRAMEWORK_FILE), FRAMEWORK_FILE);

  // The framework file is copied as is, never drafted.
  const frameworkDraft = `framework${DRAFT}${SCHEMA_EXTENSION}`;
  if (fs.existsSync(path.join(specDir, frameworkDraft))) {
    error(
      'Framework copy',
      `${frameworkDraft} isn't allowed; ${FRAMEWORK_FILE} is copied from the skill, never drafted`,
      frameworkDraft,
      1,
    );
  }

  // The copy must say what the reference says. A checkout may have
  // given it CRLF line endings or an editor a byte-order mark; neither
  // changes the declarations.
  const normalize = (bytes) => stripBom(bytes.toString('utf8')).replace(/\r\n/g, '\n');
  const frameworkText = normalize(frameworkBytes);
  if (frameworkText !== normalize(referenceBytes)) {
    error(
      'Framework copy',
      `${FRAMEWORK_FILE} doesn't match the skill's references/framework-declarations.graphql ` +
        '(line endings and a byte-order mark aside)',
      FRAMEWORK_FILE,
      1,
    );
  }

  const firstLine = schemaText.split(/\r?\n/, 1)[0];
  const formatLine = /^# format: (\S+)$/.exec(firstLine);
  if (!formatLine) {
    error(
      'Format links',
      'line 1 must be `# format: <operation-spec-format url>`',
      schemaFile,
      1,
    );
  } else {
    checkFormatLink(schemaFile, formatLine[1], 'schema', 1);
  }

  checkWidth(schemaFile, schemaText);

  const documents = [];
  const sources = [
    [FRAMEWORK_FILE, frameworkText],
    [schemaFile, schemaText],
  ];
  for (const [name, text] of sources) {
    try {
      documents.push(parse(new Source(text, name)));
    } catch (cause) {
      reportGraphqlError(cause, name);
    }
  }
  if (documents.length < sources.length) return false;

  const ast = concatAST(documents);
  const sdlErrors = validateSDL(ast);
  for (const sdlError of sdlErrors) reportGraphqlError(sdlError, schemaFile);
  if (sdlErrors.length > 0) return false;

  let schema;
  try {
    schema = buildASTSchema(ast, { assumeValidSDL: true });
  } catch (cause) {
    error('Valid GraphQL', cause.message, schemaFile, 1);
    return false;
  }
  for (const validationError of validateSchema(schema)) {
    reportGraphqlError(validationError, schemaFile);
  }

  // Coerced directive arguments, or undefined when the directive isn't
  // there. A value GraphQL can't coerce (an unknown Role or Effect
  // value, a list where a string belongs) is reported here.
  function directiveValues(name, node) {
    const directive = directiveNode(node, name);
    if (!directive) return undefined;
    try {
      return getDirectiveValues(schema.getDirective(name), node);
    } catch (cause) {
      const [file, line] = locOf(directive);
      error('Valid GraphQL', cause.message, file, line);
      return undefined;
    }
  }

  const appDocument = documents[sources.findIndex(([name]) => name === schemaFile)];

  // The value nodes of one directive argument, so each finding can
  // point at its own item: a list's items, or the bare value itself.
  const itemNodesOf = (directive, name) => {
    const argument = (directive.arguments ?? []).find((arg) => arg.name.value === name);
    if (!argument) return [];
    return argument.value.kind === Kind.LIST ? argument.value.values : [argument.value];
  };

  // The items of one list argument, each once: a repeat is reported at
  // its own line and dropped, so it counts for nothing after.
  const distinctItemsOf = (directive, name, directiveName) => {
    const seen = new Set();
    const items = [];
    for (const item of itemNodesOf(directive, name)) {
      const value = String(item.value);
      if (seen.has(value)) {
        error(
          'References',
          `@${directiveName} ${name} lists ${value} more than once`,
          ...locOf(item),
        );
        continue;
      }
      seen.add(value);
      items.push(item);
    }
    return items;
  };

  // A path in the schema is written in full: the <entity>.<property>
  // short form that braces in YAML text may use is refused here. A
  // shared package path is accepted with a note.
  const resolveSpecPath = (target, label, file, line) => {
    const resolved = resolvePath(target, null);
    if (!resolved) {
      error('References', `${label} ${target} doesn't resolve`, file, line);
      return null;
    }
    if (resolved.short) {
      const owner = resolved.entity ?? resolved.valueType;
      error(
        'References',
        `${label} ${target} is the short form; write ` +
          `${owner.name}.properties.${resolved.key}`,
        file,
        line,
      );
      return null;
    }
    if (resolved.kind === 'shared') sharedNote(target, file, line);
    return resolved;
  };

  // Every list-typed directive argument is written as a list literal,
  // even with one item. @calls(sends:) is a non-null list, so the
  // wrapper is taken off before asking.
  const checkListLiterals = (directive) => {
    const definition = schema.getDirective(directive.name.value);
    for (const argument of directive.arguments ?? []) {
      const argumentDefinition = definition?.args.find((arg) => arg.name === argument.name.value);
      if (
        argumentDefinition &&
        isListType(getNullableType(argumentDefinition.type)) &&
        argument.value.kind !== Kind.LIST
      ) {
        error(
          'Operations',
          `@${directive.name.value} ${argument.name.value} must be written as a list literal`,
          ...locOf(argument),
        );
      }
    }
  };

  // References: every @spec path, in every argument, resolves to the
  // right kind of thing. Also the list-literal rule and serves keys.
  for (const node of nodesWithDirectives(appDocument.definitions)) {
    const calls = directiveNode(node, 'calls');
    if (calls) checkListLiterals(calls);
    const spec = directiveNode(node, 'spec');
    if (!spec) continue;
    checkListLiterals(spec);
    const values = directiveValues('spec', node);
    if (!values) continue;
    if (values.path !== undefined) {
      const [pathNode] = itemNodesOf(spec, 'path');
      resolveSpecPath(values.path, '@spec path', ...locOf(pathNode ?? spec));
    }
    for (const [argument, kinds] of Object.entries(SPEC_TARGETS)) {
      for (const item of distinctItemsOf(spec, argument, 'spec')) {
        const target = String(item.value);
        const [file, line] = locOf(item);
        const resolved = resolveSpecPath(target, `@spec ${argument} path`, file, line);
        if (resolved && !kinds.includes(resolved.kind)) {
          error(
            'References',
            `@spec ${argument} path ${target} is ${KIND_WORDS[resolved.kind]}, ` +
              `not ${kindWords(kinds)}`,
            file,
            line,
          );
        }
      }
    }
    for (const item of distinctItemsOf(spec, 'serves', 'spec')) {
      const [file, line] = locOf(item);
      servesEntries.push({ key: String(item.value), file, line });
    }
  }

  // @calls: the operation sends these properties' values to a model
  // provider. Each is a full property path; a secret never goes.
  const checkCalls = (node, what) => {
    const calls = directiveNode(node, 'calls');
    const values = calls ? directiveValues('calls', node) : undefined;
    if (!values) return;
    const sends = [];
    for (const item of distinctItemsOf(calls, 'sends', 'calls')) {
      const target = String(item.value);
      const [file, line] = locOf(item);
      const resolved = resolveSpecPath(target, '@calls sends path', file, line);
      if (!resolved) continue;
      if (resolved.kind !== 'property') {
        error(
          'References',
          `@calls sends path ${target} is ${KIND_WORDS[resolved.kind]}, not a property`,
          file,
          line,
        );
        continue;
      }
      const level = sensitivityOf(resolved.property);
      if (level === 'secret') {
        error(
          'Operations',
          `${what} sends ${target}, which is secret and can never be sent to a model`,
          file,
          line,
        );
        continue;
      }
      sends.push({ path: target, level, file, line });
    }
    const [file, line] = locOf(calls);
    providerUses.push({ provider: values.provider, file, line, sends });
  };

  // Transitions and the mutations that perform them: a transition with
  // `after` happens on its own; every other one is performed by exactly
  // one mutation. Looked up by path, so a wrong path counts for none.
  const performed = new Map();
  const finalStateOf = (transitionPath) => {
    const resolved = resolvePath(transitionPath, null);
    if (resolved?.kind !== 'transition') return undefined;
    const transition = resolved.lifecycle.transitions.get(resolved.key);
    const to = textOf(get(transition.value, 'to'));
    const finals = itemsOf(get(resolved.lifecycle.node, 'final')).map((item) => item.value);
    return finals.includes(to) ? to : undefined;
  };

  const appTypes = Object.values(schema.getTypeMap()).filter((type) => inApp(type.astNode));

  // Operations: every root field has what the format asks of it, and
  // no input maps to a property the service sets itself.
  const rootFieldNames = new Set();
  const roots = [
    [schema.getQueryType(), false],
    [schema.getMutationType(), true],
  ];
  for (const [root, isMutation] of roots) {
    if (!root) continue;
    for (const field of Object.values(root.getFields())) {
      rootFieldNames.add(field.name);
      const node = field.astNode;
      const [file, line] = locOf(node);
      const what = `${root.name}.${field.name}`;

      if (!field.description || !field.description.trim()) {
        error('Operations', `${what} has no description`, file, line);
      }

      const allow = directiveValues('allow', node);
      if (!directiveNode(node, 'allow')) {
        error('Operations', `${what} has no @allow`, file, line);
      } else if (allow && allow.roles.length === 0) {
        error('Valid GraphQL', `${what} has an empty @allow roles list`, file, line);
      }

      const spec = directiveValues('spec', node);
      if (!directiveNode(node, 'spec')) {
        error('Operations', `${what} has no @spec`, file, line);
      } else if (spec && !(spec.serves && spec.serves.length > 0)) {
        error('Operations', `${what} has a @spec without serves`, file, line);
      }

      const effect = directiveNode(node, 'effect');
      const effectValues = effect ? directiveValues('effect', node) : undefined;
      if (isMutation && !effect) {
        error('Operations', `${what} is a mutation without @effect`, file, line);
      }
      if (!isMutation && effect) {
        error('Operations', `${what} is a query and carries @effect`, ...locOf(effect));
      }

      // A query reads: it describes no write.
      if (!isMutation && spec) {
        const specNode = directiveNode(node, 'spec');
        for (const argument of WRITE_ARGUMENTS) {
          if (spec[argument] === undefined) continue;
          const argumentNode = specNode.arguments.find((arg) => arg.name.value === argument);
          error(
            'Operations',
            `${what} is a query and carries @spec ${argument}`,
            ...locOf(argumentNode ?? specNode),
          );
        }
      }

      checkCalls(node, what);

      // DESTRUCTIVE: the mutation deletes a record or moves one into a
      // final state. A mutation whose @effect is missing or didn't
      // coerce was reported above. A transition listed twice in one
      // mutation was reported at its line and counts once here.
      if (isMutation && spec) {
        for (const transitionPath of new Set(spec.performs ?? [])) {
          performed.set(transitionPath, (performed.get(transitionPath) ?? 0) + 1);
        }
        if (effectValues && effectValues.kind !== 'DESTRUCTIVE') {
          for (const entityPath of spec.removes ?? []) {
            error(
              'Operations',
              `${what} removes ${entityPath} but isn't DESTRUCTIVE`,
              file,
              line,
            );
          }
          for (const transitionPath of spec.performs ?? []) {
            const finalState = finalStateOf(transitionPath);
            if (finalState !== undefined) {
              error(
                'Operations',
                `${what} moves a record into final state ${finalState} ` +
                  `(${transitionPath}) but isn't DESTRUCTIVE`,
                file,
                line,
              );
            }
          }
        }
      }

      if (spec) checkInputs(field, spec, what);
    }
  }

  for (const entity of entities.values()) {
    for (const [lifecycleKey, lifecycle] of entity.lifecycles) {
      for (const [transitionKey, transition] of lifecycle.transitions) {
        if (get(transition.value, 'after') !== undefined) continue;
        const transitionPath =
          `${entity.name}.lifecycles.${lifecycleKey}.transitions.${transitionKey}`;
        const count = performed.get(transitionPath) ?? 0;
        if (count !== 1) {
          error(
            'Operations',
            count === 0
              ? `no mutation performs ${transitionPath}`
              : `${count} mutations perform ${transitionPath}`,
            entity.file,
            lineOf(entity.yf, transition.keyNode),
          );
        }
      }
    }
  }

  // An argument or input field maps to a property through its own
  // @spec(path:), or by name against an entity the operation creates
  // or changes. A property set by the system or calculated, or one
  // holding a lifecycle (set by the service), can't be an input.
  function checkInputs(field, spec, what) {
    const entityNames = new Set([
      ...(spec.creates ?? []),
      ...(spec.changes ?? []).map((target) => target.split('.')[0]),
    ]);
    const visited = new Set();

    const propertyFor = (name, node) => {
      const own = directiveValues('spec', node);
      if (own?.path !== undefined) {
        const resolved = resolvePath(own.path, null);
        return resolved?.kind === 'property' ? resolved : null;
      }
      for (const entityName of entityNames) {
        const entity = entities.get(entityName);
        if (!entity) continue;
        for (const [key, property] of entity.properties) {
          if (key === name || camel(key) === name) return { entity, key, property };
        }
      }
      return null;
    };

    const checkOne = (name, node, type, label) => {
      const found = propertyFor(name, node);
      let reason = null;
      if (found && ['system', 'calculated'].includes(found.property.setBy)) {
        reason = `set-by: ${found.property.setBy}`;
      } else if (found && found.property.type?.startsWith('lifecycles.')) {
        reason = 'lifecycle-typed';
      }
      if (reason) {
        const [file, line] = locOf(node);
        error(
          'Operations',
          `${label} maps to ${found.entity.name}.properties.${found.key}, ` +
            `which is ${reason} and can't be an input`,
          file,
          line,
        );
      }
      const named = getNamedType(type);
      if (isInputObjectType(named) && !visited.has(named)) {
        visited.add(named);
        for (const inputField of Object.values(named.getFields())) {
          checkOne(
            inputField.name,
            inputField.astNode,
            inputField.type,
            `input field ${named.name}.${inputField.name}`,
          );
        }
      }
    };

    for (const argument of field.args) {
      checkOne(argument.name, argument.astNode, argument.type, `argument ${argument.name} of ${what}`);
    }
  }

  for (const type of appTypes) {
    const [file, line] = locOf(type.astNode);

    // Mirrors: an enum pointing at a lifecycle has its states, one
    // pointing at a one-of property has its values. Every app enum
    // but Role points at one or the other.
    if (isEnumType(type)) {
      const spec = directiveValues('spec', type.astNode);
      if (spec?.path === undefined) {
        if (type.name !== 'Role') {
          error(
            'Mirrors',
            `enum ${type.name} has no @spec(path:) to a lifecycle or one-of property`,
            file,
            line,
          );
        }
      } else {
        const resolved = resolvePath(spec.path, null);
        let expected = null;
        if (resolved?.kind === 'lifecycle') expected = [...resolved.lifecycle.states.keys()];
        if (resolved?.kind === 'property' && resolved.property.type === 'one-of') {
          expected = resolved.property.values;
        }
        if (resolved && !expected) {
          error(
            'Mirrors',
            `enum ${type.name} points at ${spec.path}, which isn't a lifecycle or a one-of property`,
            file,
            line,
          );
        } else if (expected) {
          const wanted = new Set(expected.map(screaming));
          const actual = new Set(type.getValues().map((value) => value.name));
          const missing = [...wanted].filter((value) => !actual.has(value));
          const extra = [...actual].filter((value) => !wanted.has(value));
          if (missing.length > 0 || extra.length > 0) {
            const parts = [];
            if (missing.length > 0) parts.push(`missing ${missing.join(', ')}`);
            if (extra.length > 0) parts.push(`extra ${extra.join(', ')}`);
            error(
              'Mirrors',
              `enum ${type.name} doesn't mirror ${spec.path}: ${parts.join('; ')}`,
              file,
              line,
            );
          }
        }
      }
    }

    // Error types point at the identity, rule or transition they report.
    if (isObjectType(type) && type.getInterfaces().some((i) => i.name === 'Error')) {
      const spec = directiveValues('spec', type.astNode);
      if (!directiveNode(type.astNode, 'spec') || spec?.path === undefined) {
        error('References', `error type ${type.name} has no @spec(path:)`, file, line);
      } else {
        const resolved = resolvePath(spec.path, null);
        if (resolved && !ERROR_TYPE_TARGETS.includes(resolved.kind)) {
          error(
            'References',
            `error type ${type.name} points at ${spec.path}, which is ` +
              `${KIND_WORDS[resolved.kind]}, not ${kindWords(ERROR_TYPE_TARGETS)}`,
            file,
            line,
          );
        }
      }
    }

    // Error unions hold only error types.
    if (isUnionType(type) && type.name.endsWith('Error')) {
      for (const member of type.getTypes()) {
        if (!member.getInterfaces().some((i) => i.name === 'Error')) {
          error(
            'Valid GraphQL',
            `${member.name} in union ${type.name} doesn't implement Error`,
            file,
            line,
          );
        }
      }
    }

    // @calls describes an operation, so it sits on a root field only.
    if (isObjectType(type) && type !== schema.getQueryType() && type !== schema.getMutationType()) {
      for (const field of Object.values(type.getFields())) {
        const calls = directiveNode(field.astNode, 'calls');
        if (calls) {
          error(
            'Operations',
            `@calls on ${type.name}.${field.name} belongs on a Query or Mutation field`,
            ...locOf(calls),
          );
        }
      }
    }

    // Names: the reserved suffixes belong to generated types only.
    if (type.name.endsWith('Page') && !pageNames.has(type.name)) {
      error('Names', `${type.name} ends in Page but no entity produces it`, file, line);
    }
    for (const suffix of ['Payload', 'Error', 'Input']) {
      if (!type.name.endsWith(suffix) || type.name === suffix) continue;
      if (suffix === 'Input' && inputNames.has(type.name)) continue;
      const operation = type.name.slice(0, -suffix.length);
      const matches = [...rootFieldNames].some(
        (name) => name.charAt(0).toUpperCase() + name.slice(1) === operation,
      );
      if (!matches) {
        error(
          'Names',
          `${type.name} ends in ${suffix} but no operation is named ${operation}` +
            (suffix === 'Input' ? ' and no value type produces it' : ''),
          file,
          line,
        );
      }
    }
  }

  // Mirrors: each value type has `type <Name>` and `input <Name>Input`
  // carrying @spec(path:) to it, with one field per part, non-null
  // when the part is required.
  for (const valueType of valueTypes.values()) {
    const typeName = pascal(valueType.name);
    const wanted = new Map(
      [...valueType.parts].map(([key, part]) => [camel(key), { key, required: part.required }]),
    );
    const shapes = [
      ['object type', typeName, isObjectType],
      ['input type', `${typeName}Input`, isInputObjectType],
    ];
    for (const [words, name, isShape] of shapes) {
      const type = schema.getType(name);
      if (!type || !inApp(type.astNode) || !isShape(type)) {
        error(
          'Mirrors',
          `no ${words} ${name} mirrors value type ${valueType.name}`,
          valueType.file,
          1,
        );
        continue;
      }
      const [file, line] = locOf(type.astNode);
      const spec = directiveValues('spec', type.astNode);
      if (spec?.path !== valueType.name) {
        error(
          'Mirrors',
          `${words} ${name} must carry @spec(path: "${valueType.name}")`,
          file,
          line,
        );
      }
      const fields = type.getFields();
      const missing = [...wanted.keys()].filter((field) => !fields[field]);
      const extra = Object.keys(fields).filter((field) => !wanted.has(field));
      if (missing.length > 0 || extra.length > 0) {
        const parts = [];
        if (missing.length > 0) parts.push(`missing ${missing.join(', ')}`);
        if (extra.length > 0) parts.push(`extra ${extra.join(', ')}`);
        error(
          'Mirrors',
          `${words} ${name} doesn't mirror ${valueType.name}: ${parts.join('; ')}`,
          file,
          line,
        );
      }
      for (const [fieldName, { key, required }] of wanted) {
        const field = fields[fieldName];
        if (!field || isNonNullType(field.type) === required) continue;
        error(
          'Mirrors',
          `${words} ${name}.${fieldName} must be ` +
            (required ? `non-null, as part ${key} is required` : `nullable, as part ${key} isn't required`),
          ...locOf(field.astNode),
        );
      }
    }
  }
  return true;
}

// ---------------------------------------------------------------------
// The solution folder: findings, coverage against the component's
// requirements, model providers
// ---------------------------------------------------------------------

// The solution spec's file name, then the name the skill's own example
// uses for its excerpt, which is read only when the first is absent.
const SOLUTION_FILES = ['solution-spec.yaml', 'solution-excerpt.yaml'];

// Reads the solution spec and finds the component before the spec is
// checked, so a wrong --component is one finding among the spec's own
// rather than the end of the run. Returns null without --solution;
// otherwise { dir, file, component, required }, where component is
// null when it isn't in the file.
function loadSolution(options) {
  if (!options.solutionDir) return null;
  const dir = path.resolve(options.solutionDir);
  const file = SOLUTION_FILES.find((name) => fs.existsSync(path.join(dir, name)));
  if (!file) {
    fail(`Cannot read ${SOLUTION_FILES.join(' or ')} in ${options.solutionDir}`);
  }
  const yf = loadYaml(path.join(dir, file), file);
  if (yf.doc.errors.length > 0) {
    fail(`${file} doesn't parse: ${yf.doc.errors[0].message.split('\n')[0]}`);
  }
  const solution = { dir, file, yf, component: null, required: new Map() };
  const components = get(yf.doc.contents, 'components');
  const component = get(components, options.component);
  if (component === undefined) {
    error(
      'Coverage',
      `component ${options.component} isn't in ${file}`,
      file,
      lineOf(yf, components ?? yf.doc.contents),
    );
    return solution;
  }
  solution.component = component;
  solution.required = new Map(
    itemsOf(get(component, 'requirements')).map((item) => [item.value, item.node]),
  );
  return solution;
}

// The planner's rule: a plan with an open finding isn't usable, so
// findings/ is absent or empty. Only the names are read.
function checkFindings(solution) {
  const dir = path.join(solution.dir, 'findings');
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return;
  for (const name of fs.readdirSync(dir).sort()) {
    if (!fs.statSync(path.join(dir, name)).isFile()) continue;
    const file = `findings/${name}`;
    error(
      'Findings',
      `${file} is an open finding, so the plan isn't usable until the planner resolves it`,
      file,
      1,
    );
  }
}

function checkCoverage(options, solution, schemaBuilt) {
  if (!solution || !solution.component) return;
  const { file, yf, required } = solution;
  const served = new Set(servesEntries.map((entry) => entry.key));

  // Without a built schema its serves keys are unknown, so a missing
  // requirement would be noise under the GraphQL errors.
  if (schemaBuilt) {
    for (const [key, node] of required) {
      if (!served.has(key)) {
        error('Coverage', `requirement ${key} isn't in any serves`, file, lineOf(yf, node));
      }
    }
  }
  for (const entry of servesEntries) {
    if (required.has(entry.key)) continue;
    const message = `serves key ${entry.key} isn't on component ${options.component}`;
    if (options.modify) {
      note('Nothing extra', `${message}; kept as a note under --modify`, entry.file, entry.line);
    } else {
      error('Nothing extra', message, entry.file, entry.line);
    }
  }
}

// Today as YYYY-MM-DD in local time, for the review-by comparison.
function today() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

// Reads <solution>/model-providers/<name>.yaml: model-provider matches
// the file name, approved-for lists sensitivity levels, and
// approval.review-by isn't past. Returns { approvedFor } or null when
// the file can't be used; the use site is where a missing file is
// reported.
function loadProvider(solution, use) {
  const file = `model-providers/${use.provider}.yaml`;
  const absolute = path.join(solution.dir, file);
  if (!fs.existsSync(absolute)) {
    error(
      'Model calls',
      `provider ${use.provider} has no ${file} in the solution folder`,
      use.file,
      use.line,
    );
    return null;
  }
  const yf = loadYaml(absolute, file);
  if (yf.doc.errors.length > 0) {
    const [first] = yf.doc.errors;
    error('Model calls', first.message.split('\n')[0], file, first.linePos?.[0]?.line ?? 1);
    return null;
  }
  const root = yf.doc.contents;
  const declaredNode = get(root, 'model-provider');
  const declared = textOf(declaredNode);
  if (declared !== use.provider) {
    error(
      'Model calls',
      `${file} says model-provider: ${declared ?? 'nothing'}, not ${use.provider}`,
      file,
      lineOf(yf, declaredNode ?? root),
    );
  }
  const reviewByNode = get(get(root, 'approval'), 'review-by');
  const reviewBy =
    isScalar(reviewByNode) && reviewByNode.value instanceof Date
      ? reviewByNode.value.toISOString().slice(0, 10)
      : textOf(reviewByNode);
  if (reviewBy === undefined) {
    error('Model calls', `${file} has no approval.review-by`, file, lineOf(yf, root));
  } else if (!DATE_SHAPE.test(reviewBy)) {
    error(
      'Model calls',
      `${file} has approval.review-by ${reviewBy}, which isn't a date (YYYY-MM-DD)`,
      file,
      lineOf(yf, reviewByNode),
    );
  } else if (reviewBy < today()) {
    error(
      'Model calls',
      `provider ${use.provider} was to be reviewed by ${reviewBy}, which is past`,
      file,
      lineOf(yf, reviewByNode),
    );
  }
  return { approvedFor: itemsOf(get(root, 'approved-for')).map((item) => item.value) };
}

// Model calls: every provider the spec names is approved for what it
// is sent. A <package>.<name> provider is a shared set, noted as
// unchecked. Without --solution the check is skipped with a note, only
// when there is something to check.
function checkModelCalls(solution) {
  if (providerUses.length === 0) return;
  if (!solution) {
    const [first] = providerUses;
    note('Model calls', 'check skipped without --solution', first.file, first.line);
    return;
  }
  const loaded = new Map();
  for (const use of providerUses) {
    if (use.provider.includes('.')) {
      note(
        'Model calls',
        `provider ${use.provider} is a shared set and isn't checked`,
        use.file,
        use.line,
      );
      continue;
    }
    // A provider file is read once; a missing one is reported at every
    // use, since each names it.
    let provider = loaded.get(use.provider);
    if (provider === undefined || provider === null) {
      provider = loadProvider(solution, use);
      loaded.set(use.provider, provider);
    }
    if (!provider) continue;
    for (const sent of use.sends) {
      if (sent.level === 'none' || sent.level === 'secret') continue;
      if (!provider.approvedFor.includes(sent.level)) {
        error(
          'Model calls',
          `${sent.path} is ${sent.level} but provider ${use.provider} ` +
            `isn't approved for ${sent.level}`,
          sent.file,
          sent.line,
        );
      }
    }
  }
}

// ---------------------------------------------------------------------
// Width
// ---------------------------------------------------------------------

function checkWidth(file, text) {
  text.split(/\r?\n/).forEach((line, index) => {
    const columns = [...line].length;
    if (columns > WIDTH && !/https?:\/\//.test(line)) {
      error('Width', `line is ${columns} columns, over ${WIDTH}`, file, index + 1);
    }
  });
}

// ---------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------

function main() {
  const options = parseArguments(process.argv.slice(2));
  const specDir = path.resolve(options.specDir);
  if (!fs.existsSync(specDir) || !fs.statSync(specDir).isDirectory()) {
    fail(`${options.specDir} isn't a folder`);
  }
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const referenceBytes = readBytes(
    path.join(scriptDir, '..', 'references', 'framework-declarations.graphql'),
    'the skill\'s references/framework-declarations.graphql',
  );

  // The solution first, so a wrong --component is reported beside the
  // spec's own findings rather than instead of them.
  const solution = loadSolution(options);
  if (solution) checkFindings(solution);

  const yamlFiles = [];
  const folders = [
    ['entities', indexEntity, entities],
    ['scalars', indexScalar, scalars],
    ['value-types', indexValueType, valueTypes],
  ];
  for (const [folder, index, store] of folders) {
    const listed = listSpecFiles(path.join(specDir, folder), folder, '.yaml', undefined, true);
    for (const { name, base, draft } of listed) {
      const file = `${folder}/${name}`;
      const yf = loadYaml(path.join(specDir, folder, name), file, draft);
      checkWidth(file, yf.text);
      if (yf.doc.errors.length > 0) {
        for (const yamlError of yf.doc.errors) {
          error(
            'Valid YAML',
            yamlError.message.split('\n')[0],
            file,
            yamlError.linePos?.[0]?.line ?? 1,
          );
        }
        continue;
      }
      store.set(base, index(yf, base));
      yamlFiles.push({ yf, context: base });
    }
  }

  checkTypes();
  for (const { yf, context } of yamlFiles) checkBraces(yf, context);
  checkBoundaries();
  const generatedNames = checkNames();

  // schema.draft.graphql shadows schema.graphql. Only the schema's own
  // files are listed, so a stray framework.draft.graphql is reported by
  // the Framework copy check and never as a draft.
  const schemaFiles = listSpecFiles(specDir, '', SCHEMA_EXTENSION, SCHEMA_BASE);
  if (schemaFiles.length > 0) schemaFile = schemaFiles[0].name;

  const schemaBuilt = checkGraphql(specDir, referenceBytes, generatedNames);
  checkCoverage(options, solution, schemaBuilt);
  checkModelCalls(solution);

  if (drafts.length > 0) {
    const firstDraft = drafts[0].split(' ')[0];
    note(
      'Drafts',
      `${plural(drafts.length, 'draft')} present: ${drafts.join(', ')}`,
      firstDraft,
      1,
    );
  }

  const errors = findings.filter((finding) => !finding.note);
  const notes = findings.filter((finding) => finding.note);
  for (const finding of [...errors, ...notes]) {
    console.log(`${finding.check}: ${finding.message} (${finding.file}:${finding.line})`);
  }
  console.log(`check-spec: ${plural(errors.length, 'error')}, ${plural(notes.length, 'note')}`);
  process.exit(errors.length > 0 ? 1 : 0);
}

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

main();
