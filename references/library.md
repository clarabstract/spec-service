# Library contracts

How [SKILL.md](../SKILL.md)'s flow applies to a component of kind `library`. The contract is the library's public API: every export a caller can use, its types, what it does, and how it fails. How it's implemented isn't part of it.

## Files

Use the language's own declaration form where it has one, so tools can read it and diff it:

- **TypeScript or JavaScript:** `spec/api.d.ts`. One declaration per export, each with a doc comment.
- **Anything else:** `spec/api.md`, with one section per export: its signature in the language's syntax, then the same tags as below, written as a list.

The first line is a comment linking to the tagged version of this reference the contract was written against. Drafts are `api.draft.d.ts` or `api.draft.md`.

## What each export says

In the doc comment, or the export's section:

- One or two sentences on what it does, in terms a caller needs, never how.
- `@spec <solution>:requirements.<group>.<name>` for each requirement it serves, one per line.
- `@throws` (or the language's equivalent) for each way it fails that a caller can tell apart and act on, with the condition. Failures a caller can't act on aren't listed.
- Behaviour a caller depends on that the types don't show: ordering, idempotence, what happens on empty input, limits, whether it's safe to call concurrently. Only what some requirement or `uses` entry needs.
- `@deprecated <what to use instead>` when it's on its way out.

Types say everything they can. Prefer a precise type, such as a union of literals, a branded ID or a readonly array, to a sentence. Options objects list every option with its default.

## Step 3: find the exports

Start from each incoming connection's `uses`, and the statements on the component. Each capability a caller uses becomes one export, or a small group where the language's idiom calls for it (a class with methods, a factory and the object it returns). Shared types callers need to name are exports too. Nothing else is exported: an export no requirement needs is "nothing extra".

## Step 6: what the summary adds

- Each export with its requirements, its errors, and any behaviour the types don't show.
- What the library deliberately leaves to callers.
- Implementation choices the slices leave open that a caller would notice, such as defaults, limits and header names. A choice is either fixed in the contract or listed as unresolved. It's never left for the builder to decide quietly.

## Breaking changes

Major: removing or renaming an export or an option, adding a required parameter, narrowing an input type, widening a return type, throwing in a case that used to succeed, or tightening documented behaviour. Minor: new exports, new optional parameters or options, widening an input type, accepting more. The additive alternative is a new export beside the old one, marked `@deprecated`.

## Checks

The checker doesn't cover libraries yet. Until it does, check by hand, beyond the shared checks in SKILL.md:

- The declaration file parses, for example with `tsc --noEmit spec/api.d.ts`.
- Every export has a doc comment with at least one `@spec`.
- Every `@spec` names a requirement in some slice.
- For a change, a declaration diff (such as API Extractor's report) agrees with your breaking verdict.

## Fake

A caller's tests stub the library from the declarations alone. So every behaviour a caller's tests would need to fake is written down: errors with their conditions, and anything the types don't show.
