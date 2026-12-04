# Script contracts

**This version's link:** `https://github.com/clarabstract/spec-service/blob/v0.3/references/script.md`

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
(by the operation it calls, from spec/contracts/). One line each, with
the requirements it serves.

## Writes

stdout and stderr (the format, exactly enough to parse if anything
parses it), files, and services (by operation). One line each, with the
requirements it serves.

## Exit codes

| Code | Meaning | Serves |
| --- | --- | --- |
```

`Serves` cites requirements as `<solution>:requirements.<group>.<name>`. A section with nothing in it says "None".

## Step 3: find what the contract needs

Start from the statements on the component and the connections. Outgoing connections say which services it calls and with what. Incoming ones, which are rare for a script, say what reads its output or exit codes. That's the part of the contract someone depends on, so it's exact. Output nobody parses can be described loosely. Say so in its line, and changing it isn't breaking.

A script that seems to need business rules of its own is a breakdown problem, not a contract problem. Write a finding: the rules belong in a library or service.

## Breaking changes

Major: removing or renaming an argument, option or variable, making an optional one required, changing a default, changing the meaning of an exit code, or changing the format of output that something parses. Minor: new optional arguments, options or variables, new exit codes for cases that used to be errors with no specific code, and more output that existing parsers ignore.

## Checks

The checker doesn't cover scripts yet. Until it does, check by hand, beyond the shared checks in SKILL.md:

- Every row and line in Reads and Writes has a `Serves` entry that names a requirement in some slice.
- Every service call names an operation that exists in `spec/contracts/`.

## Fake

A caller's tests run against fakes of the services the script calls, and check what it did to them. So every effect on a service is in Writes, named by operation.
