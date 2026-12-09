# Script contracts

**This version's link:** `https://github.com/clarabstract/spec-component/blob/v0.3/references/script.md`

How [SKILL.md](../SKILL.md)'s flow applies to a component of kind `script`. The contract is how the script is run and what it does to the world: its command line, what it reads, what it writes, and how it ends. Nothing about how it's written.

## File

`spec/cli.md`, with this layout. Drafts are `cli.draft.md`. The first line is a comment linking to the tagged version of this reference.

```markdown
<!-- format: <link to this reference at its tag> -->
# <command>

<One or two sentences: what it's for, in a caller's terms.>

## Usage

    <command> [options] <arguments>

## Arguments and options

| Name | Required | Default | Meaning | Serves |
| --- | --- | --- | --- | --- |

## Environment

| Variable | Required | Meaning | Serves |
| --- | --- | --- | --- |

## Reads

What it reads besides arguments and environment: files, stdin, services
(by the operation it calls, from spec/contracts/). One line each:
- `<name>`: what and how @spec(<requirement>)

## Writes

stdout and stderr (the format, exactly enough to parse if anything
parses it), files, and services (by operation). One line each:
- `<name>`: what and how @spec(<requirement>)

## Exit codes

| Code | Meaning | Serves |
| --- | --- | --- |
```

The first line holds this version's link, above. Every table row and list line is one item. A `Serves` cell, or the end of a list line, holds a `@spec(<solution>:requirements.<group>.<name>)` marker for each requirement the item serves, or `@spec(partly: "...")` for one it serves only in part. A list line opens with the item's name in backticks and a colon, such as `` - `stdout`: ``, and may run on over indented lines. A service the script calls is named by its operation as a reference into `spec/contracts/`, such as `` - `contracts.room-booking-service.schema.Mutation.bookRoom`: ``. A section with nothing in it says "None".

Provenance keys are `<section>.<name>`, with the section's heading in lower case and hyphens: `arguments-and-options.--dry-run`, `exit-codes.2`, `writes.stdout`.

## Step 3: find what the contract needs

Start from the statements on the component and the connections. Outgoing connections say which services it calls and with what. Incoming ones, which are rare for a script, say what reads its output or exit codes. That's the part of the contract someone depends on, so it's exact. Output nobody parses can be described loosely. Say so in its line, and changing it isn't breaking.

A script that seems to need business rules of its own is a breakdown problem, not a contract problem. Write a finding: the rules belong in a library or service.

## Breaking changes

Major: removing or renaming an argument, option or variable, making an optional one required, changing a default, changing the meaning of an exit code, or changing the format of output that something parses. Minor: new optional arguments, options or variables, new exit codes for cases that used to be errors with no specific code, and more output that existing parsers ignore.

## Checks

Run `npm ci` once in `scripts/`, then `node <skill>/scripts/check-markdown-contract.mjs <spec folder>` (add `--modify` for a change). Beyond the shared checks in SKILL.md, it checks that every section is there and in order, that every item has a name and a `@spec` marker that resolves to a requirement of this component, that every service operation named resolves in `spec/contracts/`, and that the provenance record names every item, and only items.

## Fake

A caller's tests run against fakes of the services the script calls, and check what it did to them. So every effect on a service is in Writes, named by operation.
