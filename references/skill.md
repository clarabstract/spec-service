# Skill contracts

**This version's link:** `https://github.com/clarabstract/spec-component/blob/v0.3/references/skill.md`

How [SKILL.md](../SKILL.md)'s flow applies to a component of kind `skill`. A skill's procedure isn't a contract: it can be rewritten freely as long as the skill keeps its promises. What others depend on is narrower:

- **How it's invoked:** its `name`, its `description` (which decides when it's used), and any arguments it takes.
- **The formats of the files it writes,** when anything else reads them.
- **What it does to services,** by operation, from `spec/contracts/`.
- **What it promises the person:** the outcomes its statements require, such as "never saves an item without confirming the title". These are checked by holdout tests and a model acting as judge, not by a schema.

## Files

In the skill's folder:

- `SKILL.md` frontmatter: `name` and `description`. They're part of the contract, so the description is drafted here and the procedure is written at build time.
- `spec/contract.md`: the rest, laid out like this. Drafts are `contract.draft.md`.

```markdown
<!-- format: <link to this reference at its tag> -->
# <skill name>

## Arguments

| Name | Required | Meaning | Serves |
| --- | --- | --- | --- |

## Outputs

One line per file or format it writes that something else reads:
- `<name>`: what it is, a link to its format reference at a tag, and
  @spec(<requirement>)

## Calls

One line per service operation it calls:
- `contracts.<callee>.schema.<Query|Mutation>.<operation>`: why
  @spec(<requirement>)

## Promises

One line per outcome the person can rely on:
- `<short-name>`: the outcome @spec(<requirement>)
```

The first line holds this version's link, above. Every table row and list line is one item, marked the way [script.md](script.md#file) describes, with provenance keys `<section>.<name>`, such as `promises.confirms-title`.

- `references/<format>.md`: one per output format, versioned by tag, linked from `format` fields in the files the skill writes. solution-planner's `solution-spec-format.md` is the model to follow.

## Step 3: find what the contract needs

Each statement on the component is either a promise, an output, or a call. A statement about how the skill goes about its work, such as asking one question at a time, is a promise only if a requirement makes it one. Otherwise it's procedure, and it goes to the build.

## Breaking changes

Major: renaming the skill, narrowing its description so it no longer triggers where it used to, removing or renaming an argument, changing an output format in a way that existing readers can't read (that's a new format version, and the old one stays readable), or dropping a promise. Minor: new arguments, new outputs, a new format version that old readers still accept, new promises.

## Checks

Run `npm ci` once in `scripts/`, then `node <skill>/scripts/check-markdown-contract.mjs <spec folder>` (add `--modify` for a change). Beyond the shared checks in SKILL.md, it checks what it checks for a script (see [script.md](script.md#checks)), and that every output links to a format reference at a tag, every call resolves to an operation in `spec/contracts/`, and `SKILL.md`'s frontmatter has the contract's name and a description.

## Fake

Callers of a skill are rare. A component that reads its output is tested against example files in the format reference, so each format reference includes at least one example.
