---
name: spec-service
description: Writes the spec of one service from an approved solution spec, as an entity spec for each thing the service owns, a scalar spec for each value with rules of its own, a value type spec for each compound value, and the GraphQL schema that holds its operations, roles and errors, complete enough that a mock built from it can stand in for the service in its callers' tests. Use this when someone asks to spec a service, write the spec for one, define its entities or operations, write its GraphQL schema from a solution spec, or update an existing service's spec for a modify component, or says "spec-service" or "run the service stage". It's the stage after the solution planner, and it's only for components of kind service.
compatibility: Requires Node.js 20 or later for the check script.
---

# Service spec

Take one `service` component from an approved solution spec and write its spec: one entity spec per entity it owns, a scalar spec for each value with rules of its own, a value type spec for each compound value such as money or an address, and one GraphQL schema holding every operation. There's no separate service-level file. The service's purpose and what it doesn't do become the `schema` description, which later becomes the MCP server's instructions to its callers. The files go in a `spec/` folder in the service's own repo.

The boundaries, the stakes and the requirements come from the solution spec. It says what the service owns, what it doesn't do, who calls it and what's at stake, and you own only what's inside those lines. Your job is to make the inside precise enough that a caller can test against a mock built from the schema alone, with no behaviour left to prose. When speccing shows the solution spec itself is wrong, you write a finding and stop; see [The solution spec is fixed](#the-solution-spec-is-fixed).

This skill specs and stops. Don't write tests or code.

## The solution folder belongs to the planner

Before reading anything else in the solution folder, read its `AGENTS.md` and the format reference that `solution-spec.yaml`'s `format` field links to (or the same file in a locally installed solution-planner skill), and follow them. That's where you learn how to get the requirement statements, what you must not open, when the plan isn't usable, and how to raise a finding and stop. Read the file explicitly rather than relying on it loading, because subagents, and sessions whose agent takes its instructions from another file higher up, don't load `AGENTS.md`. Nothing here repeats those rules, so a change to the planner doesn't have to propagate here.

## Reference files

- [references/entity-spec-format.md](references/entity-spec-format.md): the format of entity, scalar and value type specs, the sensitivity levels, properties set by AI, and what their `format` field links to. Read it before step 3.
- [references/operation-spec-format.md](references/operation-spec-format.md): the schema conventions, from naming and nullability to `@spec`, `@allow`, `@effect`, `@calls`, payloads and errors, and what the schema's first-line comment links to. Read it before step 5.
- [references/framework-declarations.graphql](references/framework-declarations.graphql): what the framework merges into every schema. Never repeat its declarations in an app schema. Copy it into `spec/` as `framework.graphql` in step 7.
- [references/example/](references/example/): `solution-excerpt.yaml`, the component, connections and statements of a fictional, unrelated service, and the finished `spec/` written from it. It shows the shape; don't borrow its entities or operations. It has no value type, since that service needs none. To see the checker pass on it, run `node <skill>/scripts/check-spec.mjs references/example/spec --solution references/example --component room-booking-service`; the checker reads `solution-excerpt.yaml` when a folder has no `solution-spec.yaml`.
- [scripts/check-spec.mjs](scripts/check-spec.mjs): the checker. Run `npm ci` once in `scripts/` before the first run. Then `node <skill>/scripts/check-spec.mjs <spec folder> --solution <solution folder> --component <key>`, adding `--modify` for a `modify` component. Run it in steps 7 and 9.

## Flow

If the solution spec folder or the component key is missing, ask for them before reading anything.

1. **Read the plan.** From `solution-spec.yaml` take the component's entry, every connection to or from it, `constraints`, `no-gos`, `problem`, `budget` and `stakes`. Get the requirement statements the way the planner's files say, and keep only the keys listed on this component, integrations included. The rest of the solution is context, not scope.

2. **Check it applies.** The plan must be usable as the planner's files define it: if it isn't, stop and say so. The component must be `kind: service` with `action: build` or `action: modify`. Any other kind or action: stop and say so. For `build`, the component should have been `modify` if a spec already exists; you find out in step 7. For `modify`, the repo at `location` must already hold a `spec/` whose `format` links and first-line comment point at this version of the references; otherwise stop and say so. A `modify` component then follows [Modifying an existing service](#modifying-an-existing-service) in place of steps 3 to 9.

3. **Find the entities** in `owns`. An entity is a business concept with identity and records of its own. A rule, a status, a credential role and what an operation returns are not entities, and neither is a surface or deployment property, which is served at schema level when a requirement key on the component names it, and otherwise reported in step 10 as the framework's. Before giving two concepts shared sections, check whether they're tangled and should be split. Decide what links to what, and which entity each rule belongs to.

4. **Draft each entity spec,** scalar spec and value type spec in the entity format. Leave out defaults and anything the name already says. Declare a property's `sensitivity` whenever it isn't `none`, with a `sensitivity-category` for `personal` and `sensitive`; the stricter level wins, and free text gets the level of the worst thing it's likely to hold. A property with `set-by: ai` names its `provider` and `inputs`, and the provider must be one the solution folder's `model-providers/` already approves for every input's level. If none fits, that's a question for the person, which provider or whether to leave the property out, not something you invent: never write a provider spec.

5. **Draft the operations** in the operation format. Write at least one per capability in an incoming connection's `uses`, plus any a requirement needs that no connection names; a future caller's needs reach you as requirements on this component. Each operation is a command, a `Mutation` field, or a query, a `Query` field. One mutation per transition. Get-by-ID and list queries are written like any other operation, and only when a `uses` entry or a requirement needs them. An operation that calls a model itself carries `@calls(provider:, sends:)` and needs an approved provider as a property set by AI does; it's rare, since most AI sits in skills, which are callers and aren't checked.

6. **Write the schema description** from `purpose` and `does-not`, and declare one `Role` value per kind of caller the solution spec distinguishes anywhere, in a component, a connection, a constraint or a statement, named from its own words. A caller with no component yet, such as a future script, still gets a role when a statement says what its credential may do.

7. **Write the drafts and run the checks.** Ask for the service's `spec/` folder. For a `build` it must be empty, or not exist yet, apart from earlier `.draft.` files; create it then. If it already holds a spec, the component should have been `modify`: stop and say so. Write every file as a draft: `spec/schema.draft.graphql`, `spec/entities/<entity>.draft.yaml`, `spec/scalars/<scalar>.draft.yaml` and `spec/value-types/<value-type>.draft.yaml`, and copy `framework.graphql` as is from the skill's `references/framework-declarations.graphql`; it's never drafted. Nothing but drafts and `framework.graphql` is written before approval, and the draft names keep the files from being mistaken for an approved spec. Run the checker on `spec/` with `--solution` and `--component`, so it can check coverage, findings and model calls, and fix what it finds; it checks the drafts and lists them in a closing note. You check Contract, Boundaries and Test double yourself, and fix those too before going on. See [Checks](#checks).

8. **Summarise and wait for approval.** The drafts are for reference and the summary is what the person decides on, so refer to the draft files by path rather than pasting them, and cover:
   - the operations: each with its roles, what it creates, performs, changes or removes, and its errors
   - the entity specs summarised: entities, identity, properties worth noting, lifecycles with their transitions and final states, rules, definitions
   - which requirement keys each operation, rule and transition serves
   - the checker's output
   - what you left out and why
   - every inference and provisional decision, and anything unresolved
   - whether any transition happens on its own (`after`), since a mock can't exercise it

   This summary and the step 10 report are the only places inferences, provisional decisions and unresolved points appear. The spec files hold what was approved and nothing about how it was reached: no decisions log, no open questions, no why on a rule, no source or inferred markers. The one exception is a one-line `why` on `history` when a stakes question led to it (see [What stakes changes](#what-stakes-changes)). If the person objects to anything, go back to the earliest step affected and rewrite the drafts. If they edit a draft themselves, read it again before going on.

9. **Write the files.** Once the person approves, rename each draft to its final name: `schema.draft.graphql` to `schema.graphql`, `<entity>.draft.yaml` to `<entity>.yaml`, and the same for scalars and value types. With no scalars there is no `scalars/` folder, and the same for value types. Run the checker again on the renamed files. Also write a `.graphqlrc` in the repo root listing `spec/framework.graphql` and `spec/schema.graphql`, unless one exists.

10. **Report what the spec doesn't show.** List each inference with its requirement key, its statement and a `path:line` citation into the written files, found by searching them. Always include the tenancy inference for a service built for one list or one user: all its credentials belong to one tenant, with the statement keys that depend on that. Cite it by the entity file's path alone, since the default is declared on no line. Add anything you decided was the framework's rather than the service's.

11. **Hand over for review.** Ask the person to read the schema first, then the entity specs. Test writing starts in a new session.

### Modifying an existing service

When `action` is `modify`, this replaces steps 3 to 9.

- Ask for the local checkout of the repo at `location` unless it's already open in the session, then read its `spec/` in full. It is authoritative for the service.
- From the solution spec read the component's `changes`, `affects`, `breaking` and `purpose-change` if present, as well as `owns`, `does-not`, its connections, `constraints`, `no-gos`, `problem`, `budget`, `stakes` and the statements for its keys.
- Only `changes` drives edits. `owns`, `does-not` and the requirement keys constrain them. Nothing that `changes` doesn't name gets removed, renamed or reworded. New items follow the same conventions as a `build`.
- The schema description changes only if `purpose-change` says so.
- Assess whether the change is breaking. Removing or renaming an operation, field, enum value or state, rejecting something previously accepted, or tightening a rule is major; additions only are minor. If the change is breaking and the component says `breaking: false`, stop and send the person back to the planner. Where an additive alternative exists, such as adding the new field or operation and marking the old one `@deprecated(reason:)`, propose it first.
- Write only the files you change, add or remove. If `spec/` is tracked by git, edit the existing files in place, add new files under their final names and delete removed ones, so the person reviews the change as a diff. If any file you'll change or delete has uncommitted changes, first ask whether they'll commit or stash them or would rather you write drafts, because your edits would mix with theirs in the diff and undoing yours could lose theirs. If `spec/` isn't tracked, write the files as `.draft.` siblings of the finals in `spec/`: `schema.draft.graphql` beside `schema.graphql`, `booking.draft.yaml` beside `booking.yaml`. An empty draft marks an entity, scalar or value type file as removed. A draft shadows the final it sits beside, so the checker sees the revised spec as a whole. Either way, run the checker with `--modify`.
- The summary shows the diff per file (added, changed and removed items, by path), where to see the change (the `git diff` command plus any new files for an in-place edit, or the draft files by path, with removals marked), the components in `affects`, the breaking verdict against the component's `breaking` field, and every inference. If the person objects, revise the same files.
- On approval, if you wrote drafts, rename each over the final it shadows, and for an empty one delete both it and its final. Run the checker again with `--modify`, and write the `.graphqlrc` if it's missing. If the person drops the change instead, undo it: `git restore` the files you edited or deleted in place and delete the files you added, or delete the drafts. Nothing records the change inside the spec files: the approval summary and the commit carry the rationale, and versions come from the breaking-change process.

## Asking questions

Questions aren't a step. Ask as soon as an answer could change the spec, at any stage, and go back to an earlier step if it does.

- Ask one at a time, each with a recommendation, so answering is cheap.
- Only ask if the answer could change the spec. Everything else is noise, and it uses up the person's patience for the questions that matter.
- Ask about hard-to-reverse choices first: identity, what belongs to what, which states are final.
- Look up facts you can check, such as what the solution spec, the statements or the existing spec already say, rather than asking or assuming.
- Don't seek approval while an answer that could change the spec is missing, and don't pick a default for the person. Keep asking until they answer or explicitly call their answer a provisional decision.
- When a statement names several outcomes as one action, don't merge the transitions. Write one mutation per transition, and ask only if which caller performs which is unclear.

| Stage | Typical question |
| --- | --- |
| Reading the plan | "This statement says the caller sees what already existed. Does it also see the existing record's status?" |
| Finding the entities | "Are these one thing or two? I'd make the second a part of the first." |
| Drafting the entities | "Do two names match exactly, or ignoring case and spacing? I'd say exactly." |
| Drafting the entities | "The stakes are high and these notes are about customers. Keep a change history? I'd say yes." |
| Drafting the operations | "Can a record skip the middle state and go straight to the final one?" |
| Running the checks | "Nothing serves this requirement. Does it belong to this service?" |

## The solution spec is fixed

The solution spec owns the boundaries (`owns`, `does-not` and the connections), the stakes and the requirements. You own everything inside them and never edit the solution spec. When speccing shows one of them is wrong, write a finding the way the planner's files describe, citing the spec file or the statement that showed it, and stop. Two kinds of finding so far:

- **A boundary has to move:** an operation another component needs would break a `does-not`, or a rule has no home inside `owns`.
- **The stakes are higher than planned:** an entity turns out to hold health records, or personal data about other people in a solution planned as personal use. If the data is something the framework rules out (card data, health records under HIPAA, children's data, export-controlled data, legally privileged material: the out-of-scope list under Sensitivity in the entity format), the finding says so, since the planner then has to put that data somewhere else or leave it out.

Then stop. The planner revises the plan with the person in a new session. This skill then starts again in another new session and re-reads the plan, because a revision can change requirements and boundaries too.

## Rules other components enforce

An entity spec holds only rules the service makes true, for every record, whoever wrote it, so anything reading the service's data can rely on them. A rule another component enforces, such as naming rules a skill applies before it calls the service, fails that test: the service never checks it, so a different caller can break it. It stays out of this service's entity specs, so each rule has one owner and one copy. Downstream consumers must not rely on it, and have to guard against data that breaks it, such as an item added by a different caller with a badly formed name.

## Tenancy

Every entity belongs to a tenant by default, including in a single-user service. `global` is only for reference data copied to every tenant. For a service built for one list or one user, declare nothing special, and report the one-tenant inference in step 10.

## What stakes changes

`stakes` never adds anything to the spec by itself. The defaults are minimal, no change history and kept until removed, and the nothing-extra check keeps out anything no requirement asks for. What stakes changes is what you ask:

- When stakes are high and an entity's change history or retention would plausibly matter, ask one question with a recommendation. A yes goes into that entity's `history` section with a one-line `why`, so the choice traces to a decision.
- Personal data sets a floor whatever the stakes: every property's sensitivity level is declared when it isn't `none`, and an entity with a `personal` or `sensitive` property always states `retention`, unless the only person the data is about is the user keeping it for themselves. Then say so in the summary and leave `history` out.
- The entities can raise the stakes: if speccing shows the solution spec understated them, write a finding (see [The solution spec is fixed](#the-solution-spec-is-fixed)) rather than carrying on.

The five sensitivity levels are `none` (the default), `personal` (about an identifiable person), `sensitive` (personal data whose leak does serious harm), `confidential` (business data not about a person) and `secret` (credentials the app stores: write-only, never logged, never sent to a model, never copied). `personal` and `sensitive` take a `sensitivity-category`; the other levels don't. The entity format has the table and what the framework does with each level.

## Checks

The checker runs the mechanical checks. It prints one line per finding, `CHECK: message (file:line)`, errors first and then notes, and exits 1 on any error. It never opens `requirements/`; with `--solution` it reads only the component's `requirements` list from `solution-spec.yaml` (or, in the skill's example, `solution-excerpt.yaml`), whether `findings/` is empty, and three fields of each provider spec a `provider` names. It resolves the solution file and the component before anything else, so a wrong `--component` is an error of its own and doesn't hide the spec's results. A `.draft.` file shadows its final namesake: when both exist the draft is checked and the final ignored, a lone draft is checked on its own, an empty entity, scalar or value type draft removes its final (an error when there's no final), findings cite the draft's file name, and a closing `Drafts` note lists the draft files present and the removals. It covers:

- **Findings** (with `--solution`): the solution folder's `findings/` is empty or absent, which is the planner's rule for a usable plan
- **Valid YAML:** each entity, scalar and value type file parses
- **Valid GraphQL:** the schema parses and validates with the framework declarations merged in, and every directive is used as declared
- **Framework copy:** `framework.graphql` is identical to the skill's `references/framework-declarations.graphql` apart from line endings and a byte-order mark
- **References:** every `@spec` path, every `@calls(sends:)` path and every `{...}` reference in YAML text resolves, to the right kind of thing; `std.` paths and shared package paths (`<package>.<name>`) are accepted with a note that they aren't checked; a key repeated within one list is reported at its line
- **Format links:** every `format` field and the schema's first line point at a fixed version of the right reference
- **Fields:** each YAML file has only the allowed fields, with the required ones, `entity`, `scalar` or `value-type` matches the file name without `.draft`, and the values agree with each other: `on-delete` on every link and only on links, `sensitivity-category` only with `sensitivity: personal` or `sensitive`, `provider` and `inputs` with `set-by: ai` and only then, a property set by AI `untrusted: true` with a `sensitivity` at least the highest of its inputs, `erasure-properties` only with `erasure: anonymize`, `why` only with `changes` or `retention`, a value type part's type is a built-in other than `one-of`, a scalar or another value type, never an entity or a lifecycle; `inputs` keys are properties of the same entity, and a property set by AI never lists itself
- **Names:** one namespace per service, including the reserved GraphQL names and suffixes; a property may not share its name with a top-level field or section; parts agree with their owners
- **Mirrors:** every app enum other than `Role` carries `@spec(path:)` to a lifecycle or `one-of` property and mirrors its states or `values`; a value type's object and input types mirror its parts
- **Operations:** every root field has a description, `@allow` and one `@spec` with a `serves` list; every mutation has `@effect`; a `Query` field carries none of `creates`, `performs`, `changes`, `removes`, `enforces` or `requires`; every transition without `after` is performed by exactly one mutation; a mutation that removes a record or moves one into a final state is `DESTRUCTIVE`; no input maps to a system-set, calculated or lifecycle-typed property
- **Model calls** (with `--solution`): every `provider` named by a property set by AI or an `@calls` resolves to `<solution folder>/model-providers/<name>.yaml` whose `model-provider` field matches the file name (a `<package>.<name>` provider is a shared set, accepted with a note that it isn't checked); every input's sensitivity level is `none` or in the provider's `approved-for` list; `secret` never passes; the provider's `approval.review-by` date isn't in the past. Without `--solution` the check is skipped with a note
- **Coverage:** every requirement key on the component is served by something
- **Nothing extra:** every transition, rule, definition, scalar rule, value type rule and operation serves at least one key, and in a `build` every key is on the component
- **Width:** every line of `schema.graphql` and of the YAML files within 70 columns, except a URL; `framework.graphql` is the framework's and isn't measured

Nothing enforces these except you, so go through each one:

- **Contract:** every capability in an incoming connection's `uses` exists as an operation.
- **Boundaries:** nothing contradicts `does-not` or any no-go.
- **Test double:** the schema is complete enough for a mock built from `framework.graphql` plus `schema.graphql` to stand in for the service in its callers' tests: every type reachable, no behaviour left to prose, no operation missing. Transitions that happen on their own (`after`) can't be exercised by such a mock, so the summary says so when there are any.
