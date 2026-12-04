# Skill contracts

**This version's link:** `https://github.com/clarabstract/spec-service/blob/v0.3/references/skill.md`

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

One line per file or format it writes that something else reads, linking
to its format reference, with the requirements it serves.

## Calls

One line per service operation it calls, with the requirements it serves.

## Promises

One line per outcome the person can rely on, with the requirement it
serves.
```

- `references/<format>.md`: one per output format, versioned by tag, linked from `format` fields in the files the skill writes. solution-planner's `solution-spec-format.md` is the model to follow.

## Step 3: find what the contract needs

Each statement on the component is either a promise, an output, or a call. A statement about how the skill goes about its work, such as asking one question at a time, is a promise only if a requirement makes it one. Otherwise it's procedure, and it goes to the build.

## Breaking changes

Major: renaming the skill, narrowing its description so it no longer triggers where it used to, removing or renaming an argument, changing an output format in a way that existing readers can't read (that's a new format version, and the old one stays readable), or dropping a promise. Minor: new arguments, new outputs, a new format version that old readers still accept, new promises.

## Checks

The checker doesn't cover skills yet. Until it does, check by hand, beyond the shared checks in SKILL.md:

- Every line in Outputs, Calls and Promises cites a requirement in some slice.
- Every output links to a format reference at a tag.
- Every call names an operation that exists in `spec/contracts/`.

## Fake

Callers of a skill are rare. A component that reads its output is tested against example files in the format reference, so each format reference includes at least one example.
