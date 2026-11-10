# Entity spec format

An entity spec is a YAML file describing one business concept a service owns: what makes one record distinct from another, what a record holds, the states it moves through and the rules that hold over it, all in business terms. Each entity has a file of its own at `spec/entities/<entity>.yaml` in the service's repo. A scalar, a named kind of value with rules of its own, has one at `spec/scalars/<scalar>.yaml`, and a value type, a compound value such as money or an address, has one at `spec/value-types/<value-type>.yaml`, both in the same format. The service's operations aren't here: they're in `spec/schema.graphql` beside these files, which follows the [operation spec format](operation-spec-format.md) and points into them by path. The GraphQL types and the Postgres tables are generated from these files, so a field here is a decision, not documentation. If you've found one in a repo, it records what was approved about that entity before the service was built. While a file is still being reviewed it's named with `.draft` before its extension, `booking.draft.yaml`; the checker checks a draft in place of a final file of the same name, and the files are renamed once approved.

**This version's link:** `https://github.com/clarabstract/spec-service/blob/v0.1/references/entity-spec-format.md`

Every entity, scalar and value type file links to this version in its `format` field and stays pinned to it. A change to the format gets a new tag.

## File conventions

- `format` is the first field, so anyone who finds the file can tell what it is.
- Keep every line within 70 columns, including indentation, so the file reads well in a split window or on a phone. Write longer text as a folded block (`>`) wrapped at column 70. Only a URL can run over.
- One field per line: no inline `{}` mappings. An inline list (`[held, confirmed]`) only when it's short, under about 50 characters; otherwise a block list.
- Keys are kebab-case and stable: once the spec is approved a key doesn't change or get reused, because the schema and the other files point at it. `entity`, `scalar` and `value-type` match the file name without any `.draft`: `booking.yaml` and `booking.draft.yaml` both hold `entity: booking`.
- Leave out what the defaults already say and what's obvious: a `meaning` the name gives, a `belongs-to: tenant`, an empty section.

### Paths and references

A path names one thing in the spec: an entity (`booking`), its identity (`booking.identity`), or a key in one of its sections as `<entity>.<section>.<key>` (`booking.properties.start`, `booking.rules.no-overlap`, `room.definitions.free`), one level deeper for a transition (`booking.lifecycles.status.transitions.confirm`). A scalar or a value type is its key alone (`room-code`, `money`). The schema's `@spec` arguments use the full form.

Every reference inside text is in braces, in full or short form. The short form leaves out what's obvious: this entity's name, and `properties` for a property. In `booking.yaml`, `{start}` is `booking.properties.start`, `{rules.no-overlap}` is `booking.rules.no-overlap`, and `{room.code}` is `room.properties.code`. Bare text is prose and never checked, so braces are the only way to tie a sentence to a key. A property may not be named after a top-level field or section (`identity`, `history`, `description`, ...), since the short form `{history}` would be ambiguous.

### One namespace

Entity keys, scalar keys, value type keys and the keys inside every entity's sections share one namespace per service, because GraphQL and Postgres names are generated from them: `booking` becomes `Booking`, the lifecycle `booking.status` becomes `BookingStatus`, `room-code` becomes `RoomCode`, the value type `money` becomes `Money` and `MoneyInput`. No two keys may produce the same name; there are no aliases and no imports. A generated name may not be one of the schema's reserved names (`Query`, `Mutation`, `Role`, `Error`, `Effect`, `NotFound`, `Date`, `DateTime`, `Decimal`, `Cursor`) or end in `Page`, `Payload`, `Error` or `Input`.

### What the framework adds

Every entity gets these without declaring them: an id (a UUID or ULID, carrying its source), created and updated timestamps, and the tenant it belongs to. Don't declare them, and don't write rules about them. Framework-wide conventions, such as page sizes, list order, ID encoding, timestamp formats, error envelopes and idempotency keys, aren't spec either.

### Defaults

These apply when a file says nothing, so a file never states them:

- a record belongs to a tenant (`belongs-to`)
- a property is optional, set by the user, changeable, not sensitive and not untrusted (`required`, `set-by`, `changeable`, `sensitivity`, `untrusted`)
- a rule is never violated, exact and about one record (`strictness`, `certainty`, `scope`)
- a definition can't be asked as of a past date (`as-of`)
- no change history; records are kept until removed; erasure deletes (`history`)
- a lifecycle has no final states (`final`)
- removing a record deletes it; there is no archiving

## Entity file

Sections come in this order: identity and vocabulary, `belongs-to`, `properties`, `boundary`, `lifecycles`, `rules`, `definitions`, `history`. Required: `format`, `entity`, `description`, `identity` (with `same-when` and `referred-to-as`) and `properties`. Everything else appears only when it applies. There is no decisions log and no open-questions section; see [No paper trail](#no-paper-trail).

### Identity and vocabulary

| Field | Required | Default | Holds | Leave out when |
| --- | --- | --- | --- | --- |
| `format` | Yes | - | This version's link, as the first field | Never |
| `entity` | Yes | - | The entity's key: kebab-case, singular, the same as the file name | Never |
| `description` | Yes | - | One paragraph in business terms: what one record is and why the service keeps it | Never |
| `synonyms` | No | none | Other words people use for the same thing, as a short list | Nobody uses another word |
| `identity` | Yes | - | What makes one record distinct: a mapping of the four fields below. It's the natural key, which the service enforces unless `judgement` is set | Never |
| `identity.same-when` | Yes | - | What makes two records the same thing, with an example | Never |
| `identity.judgement` | No | none | Only when matching is a judgement call: what decides, and how mistakes are corrected | Matching is exact |
| `identity.referred-to-as` | Yes | - | How people refer to one record, with an example | Never |
| `identity.serves` | No | none | The requirement keys that name this uniqueness | No requirement names it |

### `belongs-to`

| Field | Required | Default | Holds | Leave out when |
| --- | --- | --- | --- | --- |
| `belongs-to` | No | `tenant` | What the record belongs to: `tenant`; `global`, only for reference data copied to every tenant; or the key of the entity this one is a part of (`room`), which lists this entity in its `boundary.owns`. Every entity belongs to a tenant by default, even in a single-user service | It's the tenant |

### `properties`

A mapping keyed by property, most important first. Each property has these fields.

| Field | Required | Default | Holds | Leave out when |
| --- | --- | --- | --- | --- |
| `meaning` | No | - | What the property holds | The name says it |
| `type` | Yes | - | A built-in or a path; see [Types](#types) | Never |
| `values` | With `one-of` | - | The allowed values, kebab-case, as a list | The type isn't `one-of` |
| `required` | No | `false` | `true` when every record has a value | A record can lack it |
| `default` | No | none | The value a new record gets when none is given | There's none |
| `set-by` | No | `user` | Who gives the value: `user`, a caller; `system`, the service; `ai`, a model using judgement; `outside`, another system; `calculated`, derived from other properties by the rule in `calculated`. A `system`, `calculated` or lifecycle-typed property is never an operation input | A caller gives it |
| `provider` | With `set-by: ai` | - | The model provider that sets it, by path: the provider's name for one of the solution's own (`models-eu`), or `<package>.<name>` for one from a shared set. It must be approved for every input's sensitivity level; see [Properties set by AI](#properties-set-by-ai) | `set-by` isn't `ai` |
| `inputs` | With `set-by: ai` | - | The keys of this entity's properties sent to the model, as a list | `set-by` isn't `ai` |
| `calculated` | With `set-by: calculated` | - | A mapping: `rule`, how the value is derived; `examples`; `when`, `always` or `at <business event>` for a value fixed at one moment | `set-by` isn't `calculated` |
| `changeable` | No | `true` | `false` when the value is set once and never changes | It can change |
| `limits` | No | none | A mapping: `range` (`1 to 500`) and `format`, the shape text must have. When a requirement names the limit, make a scalar instead, so the rule can carry `serves` | The type's own limits are enough |
| `sensitivity` | No | `none` | One of the five levels in [Sensitivity](#sensitivity): `personal`, `sensitive`, `confidential` or `secret`. Declared whenever it isn't `none`, whatever the stakes | It's `none` |
| `sensitivity-category` | With `personal` or `sensitive` | - | What kind of personal or sensitive data it is: contact, health, government ID, ... | The level is `none`, `confidential` or `secret` |
| `untrusted` | No | `false` | `true` for free text written by outsiders, such as a name typed in chat, and for every property set by AI | Nobody outside writes it |

### `boundary`

Only for an entity that owns parts: entities whose `belongs-to` names it. Leave the whole section out otherwise.

| Field | Required | Default | Holds | Leave out when |
| --- | --- | --- | --- | --- |
| `owns` | Yes | - | The entities that are parts of this one, each with `belongs-to` pointing back | Never, once the section exists |
| `together` | No | none | What must change in one transaction, across this entity and its parts | Each record changes on its own |

### `lifecycles`

A mapping keyed by lifecycle. Each lifecycle is held by one property of this entity whose `type` is `lifecycles.<key>`. See also [How lifecycles work](#how-lifecycles-work).

| Field | Required | Default | Holds | Leave out when |
| --- | --- | --- | --- | --- |
| `starts` | Yes | - | The state a new record is in: one of `states` | Never |
| `states` | Yes | - | A mapping of each state to a one-line meaning | Never |
| `transitions` | Yes | - | A mapping keyed by transition, each named as a business event (`confirm`, `cancel`), never as an operation | Never |
| `transitions.<key>.from` | Yes | - | The state, or list of states, the record leaves | Never |
| `transitions.<key>.to` | Yes | - | The state it enters | Never |
| `transitions.<key>.after` | No | none | For a transition that happens on its own, with no operation: when, such as `15 minutes` after entering `from` | An operation runs it |
| `transitions.<key>.serves` | Yes | - | The requirement keys this transition meets | Never |
| `final` | No | none | States a record never leaves, as a list | No state is final |
| `serves` | No | none | Requirement keys met by the lifecycle's shape rather than by one transition: its final states, or a transition that deliberately doesn't exist | Each requirement is met by one transition |

### `rules`

A mapping keyed by rule: what must hold over records of this entity, in domain language. An entity spec holds only rules the service makes true, for every record, whoever wrote it, so anything reading the service's data can rely on them. A rule another component enforces, such as naming rules a skill applies before it calls the service, fails that test: the service never checks it, so a different caller can break it. It stays out of this file, so each rule has one owner and one copy, and anything downstream must not rely on it and has to guard against data that breaks it.

| Field | Required | Default | Holds | Leave out when |
| --- | --- | --- | --- | --- |
| `rule` | Yes | - | The rule in domain language, with references in braces | Never |
| `scope` | No | `record` | What the rule ranges over: `record`, one record on its own; `records`, several records of this entity; `entities`, records of more than one entity | One record on its own |
| `strictness` | No | `never` | `never`: the rule is never violated, so a write that would break it is refused. `warning`: it can be broken, and a break is reported | It's never violated |
| `certainty` | No | `exact` | `exact`: the service can tell whether it holds. `judgement`: telling is a judgement call | It's exact |
| `holds` | No | - | An example that satisfies the rule | The wording leaves no doubt |
| `breaks` | No | - | An example that violates it | The wording leaves no doubt |
| `serves` | Yes | - | The requirement keys the rule meets | Never |

### `definitions`

A mapping keyed by definition: named conditions and measures that queries evaluate, such as a room being `free` for an interval. A filter equal to one lifecycle state isn't a definition; a query takes the state as an argument.

| Field | Required | Default | Holds | Leave out when |
| --- | --- | --- | --- | --- |
| `kind` | Yes | - | `condition`, true or false of a record, or `measure`, a value worked out from records | Never |
| `definition` | Yes | - | What it means, in domain language | Never |
| `examples` | No | - | Cases that show the edges | The definition leaves no doubt |
| `as-of` | No | `false` | `true` when it can be asked as of a past date, so the service keeps what that takes | It's only asked about now |
| `serves` | Yes | - | The requirement keys | Never |

### `history`

How long records live and what's kept about them. Leave the whole section out when every default applies, which is most entities. The solution spec's `stakes` never adds anything here by itself; it changes what the agent asks. When stakes are high and an entity's change history or retention would plausibly matter, the agent asks one question with a recommendation, and a yes goes here with a one-line `why`, so the choice traces to a decision. Personal data sets a floor whatever the stakes: an entity with a `personal` or `sensitive` property always states `retention`, unless the only person the data is about is the user keeping it for themselves. Then the section stays out and the run's summary says so.

| Field | Required | Default | Holds | Leave out when |
| --- | --- | --- | --- | --- |
| `changes` | No | `false` | `true` keeps a history of every change to a record | No history is needed |
| `retention` | No | kept until removed | How long records are kept, and what ends that | Records are kept until removed, and no property is personal or sensitive |
| `erasure` | No | `delete` | What erasing a person's data does to a record: `delete` it, or `anonymize` it, keeping the record with its personal properties replaced | Erasure deletes |
| `erasure-properties` | With `anonymize` | - | The properties `anonymize` replaces | `erasure` isn't `anonymize` |
| `why` | No | - | One line: the stakes decision that led to `changes` or `retention`. The only rationale the format holds; see [No paper trail](#no-paper-trail) | No stakes question led to the section, such as when `retention` is there only because a property is personal |

## Types

A `type` is one name: a built-in or a path. The built-ins are a closed set: `short-text`, `long-text`, `whole-number`, `decimal`, `yes-no`, `date`, `date-time` and `one-of`, which takes `values`. A built-in's name is the whole type; nothing else is declared about it.

| Path | Means |
| --- | --- |
| `lifecycles.<key>` | A lifecycle of this entity. The property declares nothing else; see [Lifecycle-typed properties](#lifecycle-typed-properties) |
| `<entity>` | A link to another entity in this service, by its key |
| `<scalar>` | An app scalar, from `spec/scalars/<scalar>.yaml` |
| `<value-type>` | An app value type, from `spec/value-types/<value-type>.yaml` |
| `std.<name>` | A framework scalar or value type. The starter set is `std.email`, `std.url`, `std.duration` and `std.money`. `std.` is reserved for the framework |
| `<package>.<name>` | A scalar or value type from a shared package of spec files, by the package's own prefix (`acme.isbn`). Any prefix that isn't an entity, scalar or value type of this service and isn't `std` is read as a shared package. The checker accepts it with a note that it isn't checked |
| `<service>.<entity>` | Another service's entity. Not in this version: today such a path reads as a shared package reference |

Each type maps mechanically to a GraphQL type in the schema and a column type in Postgres, so a file says nothing about either.

## Sensitivity

Each property has one level, and the level says how the framework handles the value, so it's declared whenever it isn't `none`, however low the stakes: the guarantees only work on properties that carry it.

| Level | What it is |
| --- | --- |
| `none` (default) | Everything else |
| `personal` | About an identifiable person: names, contact details, notes about someone, a person's salary |
| `sensitive` | Personal data whose leak does serious harm: health, biometric, genetic, ethnicity, religion, political views, union membership, sexual orientation, criminal records, government IDs, financial account details, precise location |
| `confidential` | Business data that isn't about a person: pricing, contracts, unreleased financials |
| `secret` | Credentials the app stores: API keys, access tokens, webhook secrets |

What the framework does with each level:

- `none`: written to logs, errors and diagnostics as is; sent to any approved model provider; copied to analytics; returned by reads; untouched by erasure.
- `personal`: redacted from logs, errors and diagnostics; sent only to providers approved for it; masked in the analytics copy; returned by reads; erased with the entity's `erasure` setting, so the entity states `retention`.
- `sensitive`: redacted from logs, errors and diagnostics; sent only to providers approved for it; excluded from analytics; returned by reads; erased with the entity's `erasure` setting, so the entity states `retention`.
- `confidential`: redacted from logs, errors and diagnostics; sent only to providers approved for it; copied to analytics marked confidential; returned by reads; untouched by erasure.
- `secret`: never written to logs, never sent to a model, never copied, never returned, so write-only; stored encrypted with a key held outside the database; untouched by erasure.

The stricter level wins: a person's salary is `personal`, not just `confidential`. Free text gets the level of the worst thing it's likely to hold: a notes field about customers is `personal`. `personal` and `sensitive` take a `sensitivity-category`, so the spec answers "where do we hold health data?" and a breach report knows what leaked.

Out of scope for the framework, each with its own compliance regime: card data (PCI), health records under HIPAA, children's data, export-controlled data and legally privileged material. A property that would hold one of these is a finding against the solution spec, not a level.

## Rules that span sections

### How lifecycles work

A lifecycle is a property's set of states and the moves between them. It's declared once under `lifecycles` and held by one property whose `type` is `lifecycles.<key>`; its states become a GraphQL enum. `states` is a mapping so that each state carries its meaning; a bare list tells a reader nothing to check. A transition is named as the business event (`confirm`), not as the operation that runs it (`confirm-booking`). The schema has exactly one mutation per transition, naming it in `performs`; the transition's `from` is that mutation's precondition, and the schema reports a record in the wrong state with one error type pointing at the transition. A transition with `after` happens on its own; a mock built from the schema can't exercise it, so the run's summary says when there are any. A state in `final` is never left: no transition has it in `from`, and the mutation that moves a record into it is `DESTRUCTIVE`. The lifecycle's own `serves` is for requirements its shape meets: `book.confirm` says a confirmed booking can't be confirmed again, and the lifecycle meets that by having no such transition.

### Identity is the one home for uniqueness

Uniqueness that a requirement names is the entity's `identity` and nothing else: no field on the property under `limits`, no rule restating it. `identity.serves` names the requirement. The mutation that creates the entity lists `<entity>.identity` in `enforces` and reports a clash with an error type pointing at it. An identity with `judgement` isn't enforced mechanically: the file says what decides and how mistakes are corrected. When two records are merged, links to the one that goes move to the one that stays; see [Deletes and merges](#deletes-and-merges).

### Deletes and merges

A property says nothing about what happens when the record it links to is deleted or merged. The framework decides from the shape of the spec:

- **A part goes with its whole.** An entity whose `belongs-to` names another is deleted with it, so neither file says so.
- **Any other link blocks the delete.** A record can't be deleted while another entity's record links to it.
- **A reaction is a transition.** When a record should change because one it links to was closed, such as bookings cancelled when their room is withdrawn, that's a transition in the linking entity's lifecycle, served by the requirement that asks for it.
- **A merge moves the links.** When two records of an entity whose identity has `judgement` turn out to be one, every link to the record that goes moves to the record that stays.

### `serves`

`serves` is a list of requirement keys, allowed on `identity`, a lifecycle, a transition, a rule, a definition, a scalar rule and a value type rule, and nowhere else. Every transition, rule, definition, scalar rule and value type rule has a non-empty one: a rule nobody asked for isn't written, and the framework's own guarantees aren't declared, so nothing in a file is unserved. In a `build`, every key is on the component's `requirements` list in the solution spec. In a `modify`, keys from an earlier solution stay as they are. A requirement the service meets as a whole, such as who may call what, is served on the schema, not here.

### Lifecycle-typed properties

A property whose type is `lifecycles.<key>` is always required, starts in the lifecycle's `starts` state and is set by the service. Write none of that on it: no `required`, `default` or `set-by`. Beyond `type`, it has `meaning` only when the name doesn't say it. Like a `system` or `calculated` property, it is never an operation input.

### Properties set by AI

A property with `set-by: ai` is filled by a model the service calls itself, so it names its `provider` and its `inputs`. The provider is one the solution has approved: a spec in the solution folder's `model-providers/`, named by its `model-provider` field, or one from a shared set, named `<package>.<name>`. The agent never writes a provider spec; if none fits, which provider to use, or whether to leave the property out, is a question for the person. The model's output is untrusted text with the level of its most sensitive input, so the property is `untrusted: true` and its `sensitivity` is at least the highest of its inputs' levels, ranking them `none`, `confidential`, `personal`, `sensitive`. A `secret` property is never an input. An operation that calls a model itself declares the same two things in the schema with `@calls`; see the [operation spec format](operation-spec-format.md#other-directives).

## Example entity

`spec/entities/booking.yaml` from the example service, which keeps bookings of an office's meeting rooms. The rest of that service is in [example/spec](example/spec); its `room.yaml` shows `boundary`, a `definitions` section and a scalar-typed property.

```yaml
format: https://github.com/clarabstract/spec-service/blob/v0.1/references/entity-spec-format.md
entity: booking
description: >
  A room held for one span of time by a member of staff. A booking
  is made as a hold and confirmed later; until it starts, it can be
  cancelled.
identity:
  same-when: >
    Two bookings are the same when they are of the same room and
    start at the same moment: room 3.14 at 10:00 on 7 Nov is one
    booking, however many times it is asked for.
  referred-to-as: >
    By room and start: "Room 3.14 at 10:00 on 7 Nov".
belongs-to: room
properties:
  room:
    type: room
    required: true
  start:
    type: date-time
    required: true
    changeable: false
  end:
    type: date-time
    required: true
    changeable: false
  holder:
    meaning: the caller who made the booking
    type: short-text
    set-by: system
  status:
    type: lifecycles.status
lifecycles:
  status:
    starts: held
    states:
      held: made, not yet confirmed; the slot is taken
      confirmed: the holder has confirmed they will use the room
      cancelled: given up before it started; the slot is free
    transitions:
      confirm:
        from: held
        to: confirmed
        serves: [book.confirm]
      cancel:
        from: [held, confirmed]
        to: cancelled
        serves: [cancel.until-start]
    final: [cancelled]
    serves: [book.confirm]
rules:
  no-overlap:
    rule: >
      No two held or confirmed bookings of the same {room} overlap
      in time, even when made at the same moment.
    scope: records
    holds: room 3.14, 10:00 to 11:00 and 11:00 to 12:00
    breaks: room 3.14, 10:00 to 11:00 and 10:30 to 11:30
    serves: [book.no-overlap, integrations.hold-then-plan]
  valid-slot:
    rule: >
      A booking's {end} is after its {start}, and the two are at
      most a day apart.
    holds: 10:00 to 11:00
    breaks: 11:00 to 10:00; 10:00 on Monday to 11:00 on Tuesday
    serves: [book.valid-slot]
  not-started:
    rule: A booking can change only before its {start}.
    serves: [cancel.until-start]
```

## Scalar file

A scalar is a named kind of value with rules of its own, which every property of that type shares: a room code, an order number. It has one file at `spec/scalars/<scalar>.yaml`, and becomes a GraphQL custom scalar and a Postgres domain with CHECK constraints, so its rules hold wherever the value appears. Make one when a requirement names the shape of a value, so the rule has a home with `serves`; a limit no requirement names is `limits` on the property. A scalar with no rule would be an alias of its base, and there are no aliases.

| Field | Required | Holds |
| --- | --- | --- |
| `format` | Yes | This version's link, as the first field |
| `scalar` | Yes | The key: kebab-case, the same as the file name |
| `base` | Yes | The built-in it refines: any from [Types](#types) except `one-of` |
| `description` | Yes | One paragraph: what the value is, in business terms |
| `rules` | Yes | A mapping keyed by rule, with at least one. Each has `rule`, `holds`, `breaks` and `serves`, as an entity's rule does; `scope`, `strictness` and `certainty` don't apply |

## Example scalar

`spec/scalars/room-code.yaml` from the same service.

```yaml
format: https://github.com/clarabstract/spec-service/blob/v0.1/references/entity-spec-format.md
scalar: room-code
base: short-text
description: >
  A room's code as facilities label it: the floor number and the
  room number on that floor, separated by a dot.
rules:
  floor-dot-room:
    rule: A code is a floor number, a dot and a room number.
    holds: "3.14"
    breaks: "314"
    serves: [rooms.code-format]
```

## Value type file

A value type is a compound value with parts, such as money or an address, defined the same way as a scalar and used by naming it as a property's `type`. It has one file at `spec/value-types/<value-type>.yaml`, and becomes a GraphQL object type and input type plus a Postgres composite type with CHECK constraints, so its rules hold wherever the value appears. The framework's own value types are under `std.` (`std.money`) and shared ones under their package's prefix, so an app defines one only for a compound value of its own. How a value is used, who sets it, whether it's calculated, its sensitivity and whether it's untrusted, belongs to the entity property that holds it, never to its parts.

| Field | Required | Holds |
| --- | --- | --- |
| `format` | Yes | This version's link, as the first field |
| `value-type` | Yes | The key: kebab-case, the same as the file name |
| `description` | Yes | One paragraph: what the value is, in business terms |
| `properties` | Yes | A mapping keyed by part, each with `type` (a built-in other than `one-of`, a scalar or another value type; never a link to an entity or a lifecycle), `required` (default `false`), `meaning` when the name doesn't say it, and `limits` as an entity property has them. Nothing else: no `set-by`, `sensitivity` or `untrusted` |
| `rules` | No | A mapping keyed by rule, spanning the parts. Each has `rule`, `holds`, `breaks` and `serves`, as a scalar's rule does |

An illustration of the shape, not from the example service, which needs no value type. An app would use `std.money` rather than define this one:

```yaml
format: https://github.com/clarabstract/spec-service/blob/v0.1/references/entity-spec-format.md
value-type: money
description: >
  An amount in one currency, as it appears on a price or a bill.
properties:
  amount:
    type: decimal
  currency:
    meaning: the ISO 4217 code of the currency
    type: short-text
    limits:
      format: three upper-case letters
rules:
  both-or-neither:
    rule: >
      {amount} and {currency} are both set or both empty; an amount
      without a currency means nothing.
    holds: 12.50 EUR
    breaks: 12.50 with no currency
    serves: [pay.priced-in-one-currency]
```

## No paper trail

The format has no place for a decisions log, an open-questions section, a `why` on a rule, a note of what changed and why, a source for a field or a marker that something was inferred. The spec holds what was approved, not how it was reached. Inferences, provisional decisions and unresolved points are reported in the run's approval summary, and again in its closing report with a `path:line` citation into the written files; they stay in the chat. The rationale for a `modify` lives in that run's approval summary and in the commit, and versions come from the breaking-change process. The one exception is `history.why`: one line that ties a change history or a retention period to the stakes question that led to it. An agent that knows an earlier form of this spec, with `decisions` and `open-questions` sections, a `why` under each rule, a field on a rule naming who enforces it, a uniqueness limit on a property, an `on-delete` or `on-merge` on a link or an `on-delete` on the boundary, doesn't add them back; the checker rejects them as unknown fields.

## Checks

The checker, `node <skill>/scripts/check-spec.mjs <spec folder> [--solution <solution folder> --component <key>] [--modify]`, prints one line per finding as `CHECK: message (file:line)`, errors first, and exits 1 on any error. It never opens a solution's `requirements/`; with `--solution` it reads only the component's `requirements` list from `solution-spec.yaml`, whether `findings/` is empty, and three fields of each provider spec a `provider` names. A `.draft.` file shadows its final namesake: when both `booking.draft.yaml` and `booking.yaml` exist, the draft is checked and the final ignored, a draft with no final is checked on its own, findings cite the draft's file name, and a closing `Drafts` note lists the draft files present. On the YAML files it runs:

- **Findings**, with `--solution`: the solution folder's `findings/` is empty or absent, which is the planner's rule for a usable plan.
- **Valid YAML:** each file parses; one that doesn't gets no other check.
- **Format links:** each `format` points at a fixed version of this reference, judged by shape: a tag segment, never a branch.
- **Fields:** each file has only the fields above, with the required ones present; `entity`, `scalar` or `value-type` matches the file name without `.draft`; `values` only with `one-of`; `calculated` only with `set-by: calculated`; `provider` and `inputs` with `set-by: ai` and only then; a property set by AI has `untrusted: true` and a `sensitivity` at least the highest of its inputs'; `sensitivity-category` only with `sensitivity: personal` or `sensitive`; `erasure-properties` only with `erasure: anonymize`; `why` only with `changes` or `retention`; `starts` is one of the states; every `from` and `to` is a state; every `final` is a state; a lifecycle-typed property declares none of `required`, `default` or `set-by`; a value type part's type is a built-in other than `one-of`, a scalar or another value type, never a link to an entity or a lifecycle; `inputs` keys are properties of the same entity, and a property set by AI never lists itself.
- **References:** every `{...}` reference in text resolves to a key; every `type` path resolves to a lifecycle of this entity, an entity, a scalar or a value type; `std.` paths are accepted, and a shared package path is accepted with the note `References: <path> is a shared package reference and isn't checked`.
- **Names:** one namespace across entities, scalars, value types and section keys, including the reserved GraphQL names and suffixes; a property may not share its name with a top-level field or section; `belongs-to: <entity>` matches the parent's `boundary.owns`, and vice versa.
- **Operations**, against the schema: every transition without `after` is performed by exactly one mutation, and a mutation that removes a record or moves one into a final state is `DESTRUCTIVE`.
- **Model calls**, with `--solution`: every `provider` resolves to `<solution folder>/model-providers/<name>.yaml` whose `model-provider` field matches the file name (a `<package>.<name>` provider is a shared set, accepted with a note that it isn't checked); every input's sensitivity level is `none` or in the provider's `approved-for` list; `secret` never passes; the provider's `approval.review-by` date isn't in the past. Without `--solution` the check is skipped with a note.
- **Nothing extra:** every transition, rule, definition, scalar rule and value type rule has a non-empty `serves`; with `--solution`, every `serves` key is on the component's `requirements` (an error in a `build`, a note with `--modify`).
- **Coverage**, with `--solution`: every requirement key on the component appears in at least one `serves`, in these files or in the schema.
- **Width:** every line within 70 columns, except a URL.

The schema-side checks in the [operation spec format](operation-spec-format.md) read these files too: every `@spec` path resolves here to the right kind of key, every enum that mirrors a lifecycle or a `one-of` property matches its states or `values`, and a value type's object and input types mirror its parts. The agent checks for itself that nothing in a file contradicts the component's `does-not` or a no-go, and that every rule belongs to this service.

## Left out of this version

- Archiving as an alternative to deleting: removing a record deletes it.
- Keeping a record and clearing its link when the linked record is deleted: see [Deletes and merges](#deletes-and-merges).
- The tenant as an entity: it's what records belong to, never a record of its own.
- Another service's entity as a type: `<service>.<entity>` isn't read in this version; such a path is taken as a shared package reference.
