# Changelog

All notable changes to `@onlooker-community/schema` will be documented in this file.

The format is loosely based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## 4.4.0 (2026-12-22)


### Features

* **schema:** register `lineage.survival.measured` and `lineage.survival.scanned`, whether the agent's added lines are still on the default branch :seedling: (ONL-385)
  * `lineage.survival.measured` is one per change, once: `lines_added` (the ledger's count), `lines_measured` and `lines_surviving`, the four `lines_excluded` counts, `days_elapsed`, `tool`, `scope`, `reference` and `snippet_truncated`. `outcome` is `measured`, `file_deleted`, `no_measurable_lines`, `not_landed` or `path_unresolved`. `change_id` is a ULID that joins to `lineage.change.recorded`.
  * `lineage.survival.scanned` is one per scan: records considered, held and released, the four skip counts, the line totals, the backlog, the budget and a `stop_reason`.
  * Roles: `measured` is `observed`, like `cue.window.closed`; `scanned` is `lifecycle`. Neither payload carries a path, a snippet or a line, and no field is named for success: a surviving line is kept, not proven good.

## 4.3.0 (2026-12-22)


### Features

* **schema:** register `cue.window.closed`, a count of the hooked calls after cue shows a lesson :eyes: (ONL-383)
  * `lesson_id`, `trigger_id` and `trigger_revision` name the showing. `window_calls` is the window's length (1–200), and `calls_observed`, `rematches`, `rematch_failures` and `failures` count what happened in it (0–200). `close_reason` is `call_limit`, `compacted`, `session_end` or `swept`.
  * Role `observed`. The counts are observations, not the lesson's effect: a rematch is re-exposure, often the agent following the lesson, and there is no unshown comparison group. No field is named for an outcome, and none takes free text.
## 4.2.0 (2026-12-21)


### Features

* **schema:** register four friction events, the moments a person pushes back on the agent :raised_hand: (ONL-381)
  * `permission.prompted` (`tool`, optional `permission_mode` and `suggested_rule`) and `permission.denied` (`tool`, `outcome`, `evidence`), in a new `payload/permission.json`. `evidence: unanswered` marks a denial inferred from a dialog that never led to the tool running.
  * `session.interrupted` (`scope`, optional `tool`, `source`, `reason`, `via`) in `payload/session.json`.
  * `attendant.pushback.detected` (`kinds`, `patterns`, `turn_number`, optional `leading`) in a new `payload/plugins-feedback.json`. Only rule IDs are sent, never the prompt.
  * Tool names are bucketed (`(mcp)`, `(other)`), and no field takes free text. Exported as `BucketedTool`, `PermissionOutcome` and `PushbackKind`.

## 4.1.0 (2026-12-18)


### Features

* **schema:** `tool.shell.exec` gains an optional `kinds` field: the kinds of command the line ran (`test`, `lint`, `typecheck`, `build`, `install`, `other`), in order of first appearance, with `other` only on its own. Exported as `ShellCommandKind`. Payloads without it still validate :mag: (ONL-378)

## 4.0.0 (2026-12-18)


### ⚠ BREAKING CHANGES

* **schema:** retire 21 event types nothing ever emitted: `sentinel.*`, `oracle.*`, `relay.*` and `meridian.*` (no such plugin exists in any repository), the five `archivist.*` types (archivist reports through `onlooker.artifact.ready`), `task.fail` (TaskCompleted carries no failure), `scribe.capture.complete` and `onlooker.session.summary`. Their constants, payload types and schemas are gone, and `validate` now rejects them. `MeridianTaskType` and `OnlookerToolCounts` went with the only payloads that used them :broom: (ONL-193)

## [3.17.0](https://github.com/onlooker-community/onlooker/pull/399) (2026-12-17)


### Features

* **schema:** register `onlooker.llm.completed`, `onlooker.llm.failed` and `onlooker.llm.skipped`, one per plugin model call, carrying purpose, model, tokens by category, turns, duration and outcome :receipt: ([#399](https://github.com/onlooker-community/onlooker/pull/399))

## [3.16.0](https://github.com/onlooker-community/schema/compare/v3.15.0...v3.16.0) (2026-12-16)


### Features

* **customs:** register the destructive-action gate's events :shield: ([#127](https://github.com/onlooker-community/schema/issues/127)) ([dcfc7e1](https://github.com/onlooker-community/schema/commit/dcfc7e18ca927eb52256083e0dcd03e0de36716e))

## [3.15.0](https://github.com/onlooker-community/schema/compare/v3.14.0...v3.15.0) (2026-12-14)


### Features

* **cue:** register the lesson-showing event :mag: ([#125](https://github.com/onlooker-community/schema/issues/125)) ([567c396](https://github.com/onlooker-community/schema/commit/567c396e3e5823009fabeea75861a71ac0e0fb71))

## [3.14.0](https://github.com/onlooker-community/schema/compare/v3.13.0...v3.14.0) (2026-12-10)


### Features

* **events:** accept optional plugin_version on the envelope :sparkles: ([#122](https://github.com/onlooker-community/schema/issues/122)) ([e1e243e](https://github.com/onlooker-community/schema/commit/e1e243e2b54dc0b0e5a61d09e8eb3c7fd95446e9))

## [3.13.0](https://github.com/onlooker-community/schema/compare/v3.12.0...v3.13.0) (2026-11-28)


### Features

* **events:** record a lesson a person kept local :house: ([#120](https://github.com/onlooker-community/schema/issues/120)) ([6bdd879](https://github.com/onlooker-community/schema/commit/6bdd8797e0e0e9dbf8d4956b6e38a4c19bfee500))


### Bug Fixes

* **events:** mark the self-check event retired before it shipped :wave: ([#119](https://github.com/onlooker-community/schema/issues/119)) ([edd516d](https://github.com/onlooker-community/schema/commit/edd516d80dba3f03f4f7755ce6f036bd815ce51b))

## [3.12.0](https://github.com/onlooker-community/schema/compare/v3.11.0...v3.12.0) (2026-11-25)


### Features

* **events:** give the librarian self-check an event type :mag_right: ([#117](https://github.com/onlooker-community/schema/issues/117)) ([9dc3851](https://github.com/onlooker-community/schema/commit/9dc385157ee4b5cd4c6c417edc2b3d116d1d2b4d))

## [3.11.0](https://github.com/onlooker-community/schema/compare/v3.10.0...v3.11.0) (2026-11-22)


### Features

* **events:** record what happens after tribunal rejects work :scales: ([#115](https://github.com/onlooker-community/schema/issues/115)) ([4c1b0c9](https://github.com/onlooker-community/schema/commit/4c1b0c958953fcef09d8df9449b2bc61083b8e12))

## [3.10.0](https://github.com/onlooker-community/schema/compare/v3.9.0...v3.10.0) (2026-11-15)


### Features

* **events:** give the tribunal nudge two event types :bell: ([#113](https://github.com/onlooker-community/schema/issues/113)) ([a563038](https://github.com/onlooker-community/schema/commit/a563038ff4c06708f9bb21c3e90005fcbd8c48b2))

## [3.9.0](https://github.com/onlooker-community/schema/compare/v3.8.0...v3.9.0) (2026-11-08)


### Features

* **session:** say what kind of start a session.start was :baby: ([#111](https://github.com/onlooker-community/schema/issues/111)) ([4439042](https://github.com/onlooker-community/schema/commit/443904284ce21f18a8be9e8a6c475fb1566d3721))

## [3.8.0](https://github.com/onlooker-community/schema/compare/v3.7.0...v3.8.0) (2026-11-06)


### Features

* **events:** give a broken scribe pass a type of its own :rotating_light: ([#109](https://github.com/onlooker-community/schema/issues/109)) ([83e0e57](https://github.com/onlooker-community/schema/commit/83e0e572d58d4cdceac55fdcb83490e6df4e8e4d))

## [3.7.0](https://github.com/onlooker-community/schema/compare/v3.6.0...v3.7.0) (2026-10-31)


### Features

* **lineage:** let a change record say no session made it :ghost: ([#107](https://github.com/onlooker-community/schema/issues/107)) ([ba379f7](https://github.com/onlooker-community/schema/commit/ba379f7502b36c8a18b89b1fb963eb4ead5b5f73))

## [3.6.0](https://github.com/onlooker-community/schema/compare/v3.5.0...v3.6.0) (2026-10-27)


### Features

* **historian:** mark a retrieval whose query had no vector :compass: ([#104](https://github.com/onlooker-community/schema/issues/104)) ([8a98ebd](https://github.com/onlooker-community/schema/commit/8a98ebdf35cf1d79ab7d9896e320ff381876d8a0))

## [3.5.0](https://github.com/onlooker-community/schema/compare/v3.4.0...v3.5.0) (2026-10-26)


### Features

* **historian:** tell a fallback retrieval hit from a vector match :mag: ([#102](https://github.com/onlooker-community/schema/issues/102)) ([12ddc3c](https://github.com/onlooker-community/schema/commit/12ddc3cb10cc6b405d01eec55afb2149cc0b815b))

## [3.4.0](https://github.com/onlooker-community/schema/compare/v3.3.1...v3.4.0) (2026-10-26)


### Features

* **customs:** register the outbound gate's three events :passport_control: ([#99](https://github.com/onlooker-community/schema/issues/99)) ([61fe3e2](https://github.com/onlooker-community/schema/commit/61fe3e21d51d837bfcaa118f4b8ade5aebfb0577))
* **events:** give every failure a type of its own :rotating_light: ([#101](https://github.com/onlooker-community/schema/issues/101)) ([6c39b41](https://github.com/onlooker-community/schema/commit/6c39b41c84835d639ffadd1895a7470a83e9e7fe))

## [3.3.1](https://github.com/onlooker-community/schema/compare/v3.3.0...v3.3.1) (2026-10-24)


### Bug Fixes

* **exports:** let a browser import the role map :globe_with_meridians: ([#97](https://github.com/onlooker-community/schema/issues/97)) ([f23476e](https://github.com/onlooker-community/schema/commit/f23476ef322b1d574e3c6b8958ded1a3fb653faa))

## [3.3.0](https://github.com/onlooker-community/schema/compare/v3.2.0...v3.3.0) (2026-10-24)


### Features

* **events:** say what each event type means it did :label: ([#95](https://github.com/onlooker-community/schema/issues/95)) ([f2614cc](https://github.com/onlooker-community/schema/commit/f2614cc0692097b333079c374e82a132f820dcea))

## [3.2.0](https://github.com/onlooker-community/schema/compare/v3.1.0...v3.2.0) (2026-10-24)


### Features

* **librarian:** give the unattended lesson pipeline a voice :loudspeaker: ([#93](https://github.com/onlooker-community/schema/issues/93)) ([f23be97](https://github.com/onlooker-community/schema/commit/f23be972cb5951c2c9116f7bedcc9df1d28c46e0))

## [3.1.0](https://github.com/onlooker-community/schema/compare/v3.0.0...v3.1.0) (2026-10-18)


### Features

* **tribunal:** tell a disabled gate from a broken one :mag: ([#90](https://github.com/onlooker-community/schema/issues/90)) ([098b26f](https://github.com/onlooker-community/schema/commit/098b26f557e81bd6fae874f1b69ea649d9982206))


### Bug Fixes

* **tribunal:** drop a gate.skipped field nothing can populate :coffin: ([#92](https://github.com/onlooker-community/schema/issues/92)) ([223a948](https://github.com/onlooker-community/schema/commit/223a948a9ec42ac9fd550a2696229ccb13643615))

## [3.0.0](https://github.com/onlooker-community/schema/compare/v2.28.0...v3.0.0) (2026-10-13)


### ⚠ BREAKING CHANGES

* **counsel:** name signal classes, not plugins that never shipped :broom: ([#88](https://github.com/onlooker-community/schema/issues/88))

### Features

* **counsel:** name signal classes, not plugins that never shipped :broom: ([#88](https://github.com/onlooker-community/schema/issues/88)) ([903124d](https://github.com/onlooker-community/schema/commit/903124d64ddd26a09b312ce14d4eafa7f0470ca1))

## [2.28.0](https://github.com/onlooker-community/schema/compare/v2.27.0...v2.28.0) (2026-10-12)


### Features

* **envelope:** add a project dimension and a lesson-write event :world_map: ([#86](https://github.com/onlooker-community/schema/issues/86)) ([3cfed79](https://github.com/onlooker-community/schema/commit/3cfed79d30452453557b3058f47d19ee65f5fa42))

## [2.27.0](https://github.com/onlooker-community/schema/compare/v2.26.0...v2.27.0) (2026-10-10)


### Features

* **plugins:** accept Bash as an inspector tool_name :shell: ([#84](https://github.com/onlooker-community/schema/issues/84)) ([e7c930f](https://github.com/onlooker-community/schema/commit/e7c930f656a8ae596725906c7993fb87d5edb208))

## [2.26.0](https://github.com/onlooker-community/schema/compare/v2.25.0...v2.26.0) (2026-10-04)


### Features

* **plugins:** make a truncated retrieval query observable :mag: ([#82](https://github.com/onlooker-community/schema/issues/82)) ([d75a2f9](https://github.com/onlooker-community/schema/commit/d75a2f9420c7a89def3280fddda89cc993404b5e))

## [2.25.0](https://github.com/onlooker-community/schema/compare/v2.24.0...v2.25.0) (2026-09-28)


### Features

* **plugins:** tell a failed embed from one never attempted :mag: ([#80](https://github.com/onlooker-community/schema/issues/80)) ([ed788d9](https://github.com/onlooker-community/schema/commit/ed788d947c9a96e8f08e0e212931f355f84263fd))

## [2.24.0](https://github.com/onlooker-community/schema/compare/v2.23.2...v2.24.0) (2026-09-27)


### Features

* **plugins:** split the skip reason historian could not attribute :mag: ([#78](https://github.com/onlooker-community/schema/issues/78)) ([1a52ce9](https://github.com/onlooker-community/schema/commit/1a52ce94d75d9796811f0c60e5846bccf349155f))

## [2.23.2](https://github.com/onlooker-community/schema/compare/v2.23.1...v2.23.2) (2026-09-27)


### Bug Fixes

* **ci:** restore the npm upgrade trusted publishing needs :rewind: ([#75](https://github.com/onlooker-community/schema/issues/75)) ([5b059a1](https://github.com/onlooker-community/schema/commit/5b059a17bf0e1d0c6d2527ae5fd66fea26e6743e))

## [2.23.1](https://github.com/onlooker-community/schema/compare/v2.23.0...v2.23.1) (2026-09-27)


### Bug Fixes

* **ci:** stop the publish chasing npm past its own node floor :wrench: ([#73](https://github.com/onlooker-community/schema/issues/73)) ([eb45190](https://github.com/onlooker-community/schema/commit/eb451908d4bef0a135c7fd7198f78d001207903c))

## [2.23.0](https://github.com/onlooker-community/schema/compare/v2.22.0...v2.23.0) (2026-09-27)


### Features

* **plugins:** let scribe say when it declined to distill :satellite: ([#71](https://github.com/onlooker-community/schema/issues/71)) ([7a2812c](https://github.com/onlooker-community/schema/commit/7a2812c42eec07ee843e3c82ef67b1c1e208e6cd))

## [2.22.0](https://github.com/onlooker-community/schema/compare/v2.21.0...v2.22.0) (2026-09-23)


### Features

* **plugins:** give a started echo suite a terminator :satellite: ([#68](https://github.com/onlooker-community/schema/issues/68)) ([c14f9c0](https://github.com/onlooker-community/schema/commit/c14f9c0c5d9f59ff4588b05d55203fcd99dff018))

## [2.21.0](https://github.com/onlooker-community/schema/compare/v2.20.0...v2.21.0) (2026-09-14)


### Features

* **plugins:** let compass, echo and the currency probe report what they decided :satellite: ([#66](https://github.com/onlooker-community/schema/issues/66)) ([32f70bc](https://github.com/onlooker-community/schema/commit/32f70bc3b05ad3609c148a250c6f97531866170c))

## [2.20.0](https://github.com/onlooker-community/schema/compare/v2.19.0...v2.20.0) (2026-09-12)


### Features

* **onlooker:** register events for the stale-pin warning :bell: ([#64](https://github.com/onlooker-community/schema/issues/64)) ([a57779f](https://github.com/onlooker-community/schema/commit/a57779f290f38ca1f4db7ac4ba55c4b8dd0f4baa))

## [2.19.0](https://github.com/onlooker-community/schema/compare/v2.18.1...v2.19.0) (2026-09-11)


### Features

* **librarian:** name the abandonment, and stop promising a deferral :dna: ([#62](https://github.com/onlooker-community/schema/issues/62)) ([083254f](https://github.com/onlooker-community/schema/commit/083254f13a380521fd0cf6a194ab6d94af082135))

## [2.18.1](https://github.com/onlooker-community/schema/compare/v2.18.0...v2.18.1) (2026-09-11)


### Bug Fixes

* **librarian:** name the drop reasons the filter already emits :label: ([#60](https://github.com/onlooker-community/schema/issues/60)) ([01359ce](https://github.com/onlooker-community/schema/commit/01359ce4efe0fd727a17a5fbfcb96ea337896e1c))

## [2.18.0](https://github.com/onlooker-community/schema/compare/v2.17.0...v2.18.0) (2026-09-07)


### Features

* **librarian:** name the skip when archivist has nothing new :label: ([#56](https://github.com/onlooker-community/schema/issues/56)) ([5603724](https://github.com/onlooker-community/schema/commit/56037249adc3fe358b5e403ab91b9a3cd379c251))
* **onlooker:** let a plugin report that it can never match anything :telescope: ([#58](https://github.com/onlooker-community/schema/issues/58)) ([a4d3171](https://github.com/onlooker-community/schema/commit/a4d31718a37f332a33f4b813157b9c3b78598ef8))

## [2.17.0](https://github.com/onlooker-community/schema/compare/v2.16.0...v2.17.0) (2026-09-06)


### Features

* **inspector:** let a skip say how long deciding took :stopwatch: ([#54](https://github.com/onlooker-community/schema/issues/54)) ([0c4672c](https://github.com/onlooker-community/schema/commit/0c4672c6c10ae819384d7d87ad9ab963ce100578))

## [2.16.0](https://github.com/onlooker-community/schema/compare/v2.15.0...v2.16.0) (2026-08-30)


### Features

* **lineage:** let a change record say the shell made it :shell: ([#52](https://github.com/onlooker-community/schema/issues/52)) ([c2a54a8](https://github.com/onlooker-community/schema/commit/c2a54a8fee71cbf886977503cccf13c5e303d245))

## [2.15.0](https://github.com/onlooker-community/schema/compare/v2.14.0...v2.15.0) (2026-08-19)


### Features

* **cartographer:** let an audit announce a finding it retired :wave: ([#50](https://github.com/onlooker-community/schema/issues/50)) ([c70a7bf](https://github.com/onlooker-community/schema/commit/c70a7bf7bf091b9388f97ddf7bbd2616b9004390))

## [2.14.0](https://github.com/onlooker-community/schema/compare/v2.13.0...v2.14.0) (2026-08-18)


### Features

* **librarian:** let a scan say it ran out of time :hourglass_flowing_sand: ([#48](https://github.com/onlooker-community/schema/issues/48)) ([fe2c43e](https://github.com/onlooker-community/schema/commit/fe2c43eac746a70ce0e551fec81f19600a9fdd72))

## [2.13.0](https://github.com/onlooker-community/schema/compare/v2.12.0...v2.13.0) (2026-08-17)


### Features

* **cartographer:** match the payloads the audit really emits :ghost: ([#46](https://github.com/onlooker-community/schema/issues/46)) ([3caa630](https://github.com/onlooker-community/schema/commit/3caa630914ab1d17bfa11779b794cb947e54c45f))

## [2.12.0](https://github.com/onlooker-community/schema/compare/v2.11.0...v2.12.0) (2026-08-14)


### Features

* **tribunal:** carry per-criterion scores and a criterion_floor block reason :straight_ruler: ([#44](https://github.com/onlooker-community/schema/issues/44)) ([e1b5e2b](https://github.com/onlooker-community/schema/commit/e1b5e2b92f76d721b63ed9b0e82b43c19c33982d))

## [2.11.0](https://github.com/onlooker-community/schema/compare/v2.10.0...v2.11.0) (2026-06-28)


### Features

* **event-types:** export ONLOOKER_ARTIFACT_READY, ArtifactReadyPayload, ArtifactPlugin :sparkles: ([#42](https://github.com/onlooker-community/schema/issues/42)) ([81f68f4](https://github.com/onlooker-community/schema/commit/81f68f49535ecce9d5d73aefe623dca64036eb4e))

## [2.10.0](https://github.com/onlooker-community/schema/compare/v2.9.0...v2.10.0) (2026-06-24)


### Features

* **events:** add onlooker.artifact.ready event type ([#40](https://github.com/onlooker-community/schema/issues/40)) ([d93c4ab](https://github.com/onlooker-community/schema/commit/d93c4ab9e5321de3bf69f9566d6c01a5f8412583))

## [2.9.0](https://github.com/onlooker-community/schema/compare/v2.8.0...v2.9.0) (2026-06-14)


### Features

* **inspector:** add inspector.* event types for per-edit verification ([#37](https://github.com/onlooker-community/schema/issues/37)) ([1e5a33d](https://github.com/onlooker-community/schema/commit/1e5a33d7dd7922d0ff51b36cf31d745ea41be131))

## [2.8.0](https://github.com/onlooker-community/schema/compare/v2.7.0...v2.8.0) (2026-06-12)


### Features

* **lineage:** add lineage.* event types for change provenance ([#35](https://github.com/onlooker-community/schema/issues/35)) ([dbdaf4b](https://github.com/onlooker-community/schema/commit/dbdaf4b9b0ff9c23a0ab5bb66341d2b6e71b143e))

## [2.7.0](https://github.com/onlooker-community/schema/compare/v2.6.0...v2.7.0) (2026-06-12)


### Features

* **bursar:** add bursar.* event types for budget rollup ([#33](https://github.com/onlooker-community/schema/issues/33)) ([6a079c2](https://github.com/onlooker-community/schema/commit/6a079c26750e150bfd0aecbc494e037d0c88dff3))

## [2.6.0](https://github.com/onlooker-community/schema/compare/v2.5.0...v2.6.0) (2026-06-04)


### Features

* **assayer:** add assayer.* event schema for claim verification :detective: ([#31](https://github.com/onlooker-community/schema/issues/31)) ([85fab2a](https://github.com/onlooker-community/schema/commit/85fab2a27e8ef0d23c578d0c2cafec12a164d80b))

## [2.5.0](https://github.com/onlooker-community/schema/compare/v2.4.0...v2.5.0) (2026-06-04)


### Features

* **events:** register memory plugin layer events :books: ([#29](https://github.com/onlooker-community/schema/issues/29)) ([837fe4d](https://github.com/onlooker-community/schema/commit/837fe4d6a2a8fd877e352a52ed1ebbc748839efe))

## [2.4.0](https://github.com/onlooker-community/schema/compare/v2.3.0...v2.4.0) (2026-05-26)


### Features

* **governor:** full event schema for resource governance and budget enforcement :rocket: ([#27](https://github.com/onlooker-community/schema/issues/27)) ([d8f2ade](https://github.com/onlooker-community/schema/commit/d8f2ade194509647e3c03cde77fad407452acc52))

## [2.3.0](https://github.com/onlooker-community/schema/compare/v2.2.0...v2.3.0) (2026-05-25)


### Features

* **events:** add archivist.compact.* and archivist.inject.started schemas :building_construction: ([#23](https://github.com/onlooker-community/schema/issues/23)) ([cb1c238](https://github.com/onlooker-community/schema/commit/cb1c238423197070be5d20ca204b17dc3e9724e1))

## [2.2.0](https://github.com/onlooker-community/schema/compare/v2.1.0...v2.2.0) (2026-05-24)


### Features

* **events:** flesh out echo.* schema for file-change reactive evaluation :fire: ([#20](https://github.com/onlooker-community/schema/issues/20)) ([babd055](https://github.com/onlooker-community/schema/commit/babd055fb8dbb646e46eada4c65c54f7d362ca3b))

## [2.1.0](https://github.com/onlooker-community/schema/compare/v2.0.0...v2.1.0) (2026-05-24)


### Features

* **events:** expand tribunal namespace for multi-agent quality gates :thinking: ([#18](https://github.com/onlooker-community/schema/issues/18)) ([c588829](https://github.com/onlooker-community/schema/commit/c58882906ad22bac4db781f5cfe081efb85a4019))

## [2.0.0](https://github.com/onlooker-community/schema/compare/v1.4.1...v2.0.0) (2026-05-23)


### ⚠ BREAKING CHANGES

* **events:** cues.matched and cues.applied event types are renamed to prompt_rule.matched and prompt_rule.applied. Payload field names also change (cue_id -> rule_id, cue_name -> rule_name, guidance_length -> guidance_chars). Consumers emitting cues.* must update to the new names; the experimental marketplace cues plugin is already being replaced.

### Features

* **events:** rename cues.* to prompt_rule.* :nail_care: ([#16](https://github.com/onlooker-community/schema/issues/16)) ([d234f32](https://github.com/onlooker-community/schema/commit/d234f32a5778c0766bbe3afdb322a12673d7347b))

## [1.4.1](https://github.com/onlooker-community/schema/compare/v1.4.0...v1.4.1) (2026-05-22)


### Bug Fixes

* add repo url to package.json ([bb5327d](https://github.com/onlooker-community/schema/commit/bb5327dbf560597c3714c9893d6e29cf996d7989))

## [1.4.0](https://github.com/onlooker-community/schema/compare/v1.3.0...v1.4.0) (2026-05-21)


### Features

* **schema:** add skill.invoked event type and payload ([ee2c879](https://github.com/onlooker-community/schema/commit/ee2c879dd19a971d85f40ee1c595c268e71c00ba))
* **schema:** add skill.invoked event type and payload :sparkles: ([a2b6c42](https://github.com/onlooker-community/schema/commit/a2b6c422b7970197cf9ebb4db75464ce406f48b6))


### Bug Fixes

* **types:** sort SKILL_INVOKED export after SESSION_START :relieved: ([d4068f8](https://github.com/onlooker-community/schema/commit/d4068f8fcef043e1b359f514bc7cc8f1408444e9))

## [1.3.0](https://github.com/onlooker-community/schema/compare/v1.2.0...v1.3.0) (2026-05-21)


### Features

* **schema:** add Cloudflare Worker deployment and static asset preparation ([9a8b652](https://github.com/onlooker-community/schema/commit/9a8b6528e2a77fd256688470f9ed62458145357b))


### Bug Fixes

* **ci:** update deployment trigger to release events in GitHub Actions ([5c998e8](https://github.com/onlooker-community/schema/commit/5c998e8e39ebe5eaf748596aa9c74764815ebdd7))

## [1.2.0](https://github.com/onlooker-community/schema/compare/v1.1.0...v1.2.0) (2026-05-16)


### Features

* **schema:** add generate-types.js for payload schema drift detection (ONL-6) ([6edf5a7](https://github.com/onlooker-community/schema/commit/6edf5a7b2ff21128a337ed2bc30c8cf2502ae82c))

## [1.1.0](https://github.com/onlooker-community/schema/compare/v1.0.0...v1.1.0) (2026-05-15)


### Features

* add payload schemas for task.* event types ([e9e6ad2](https://github.com/onlooker-community/schema/commit/e9e6ad21bd13b089fa3a91f9fc5af6585305389c))
* **schema:** add payload schemas for task.* events (ONL-15) ([2560fcb](https://github.com/onlooker-community/schema/commit/2560fcbfbfb04de550bcca1c42eb31ae1e849a89))


### Bug Fixes

* **schema:** pin task.complete success to const true ([eaaf946](https://github.com/onlooker-community/schema/commit/eaaf946c2491b217fafc2ebfd14bc692854ac1b4))

## 1.0.0 (2026-05-08)


### Features

* add tool payload schemas and validation scripts ([f0a4f97](https://github.com/onlooker-community/schema/commit/f0a4f97d41405006e03e62aca63b8b9cc04cb02d))
* add tool payload schemas and validation scripts ([390a5ea](https://github.com/onlooker-community/schema/commit/390a5ea078fa6a808c65f363b870e3fe2ba3ce78))


### Bug Fixes

* revert version number to 0.1.0 in package-lock.json ([12c4fbe](https://github.com/onlooker-community/schema/commit/12c4fbedc7b864449979b68d85c36e145459de5b))

## [1.0.0] — 2026-05-07

Initial public release. Establishes the canonical event envelope and the first wave of per-namespace payload schemas for the Onlooker ecosystem.

### Added

- Event envelope JSON Schema (`schemas/event.v1.json`, draft 2020-12) with `schema_version: "1.0"`.
- TypeScript types (`OnlookerEvent`, `PayloadFor`, `EventType`, `RuntimeId`) plus one interface per event payload.
- Ajv-backed `validate`, `validateOrThrow`, `isEventOfType`, and `isEventType` helpers.
- `createEvent()` factory that auto-fills `id`, `timestamp`, monotonic `sequence`, `schema_version`, and `redacted: false`.
- Typed string constants for every event type (e.g. `SENTINEL_BLOCKED`, `MERIDIAN_HINT_GENERATED`).
- `scripts/validate-schemas.js` cross-check, wired into `prepublishOnly`.
- vitest suite covering envelope validation, type narrowing, and `createEvent` invariants.
- The `schemas/` directory is shipped in the npm tarball so non-TS consumers can import the raw JSON Schema.

### Event types

Grouped by namespace:

- `session.*` — `start`, `end`, `compact`, `prompt`
- `task.*` — `start`, `complete`, `fail`
- `tool.*` — `file.read`, `file.write`, `file.edit`, `shell.exec`, `web.fetch`, `agent.spawn`, `agent.complete`
- `sentinel.*` — `blocked`, `allowed`, `reviewed`
- `tribunal.*` — `verdict`, `actor.complete`, `meta.complete`
- `warden.*` — `threat.detected`, `threat.cleared`, `gate.blocked`
- `oracle.*` — `calibration.requested`, `calibration.complete`
- `archivist.*` — `extract.complete`, `inject.complete`
- `relay.*` — `handoff.captured`, `handoff.injected`
- `scribe.*` — `capture.complete`, `distill.complete`
- `cues.*` — `matched`, `applied`
- `cartographer.*` — `audit.complete`, `issue.found`
- `governor.*` — `budget.warning`, `budget.exceeded`, `session.complete`
- `echo.*` — `suite.started`, `suite.complete`, `regression.detected`
- `counsel.*` — `brief.generated`
- `onlooker.*` — `session.summary`
- `meridian.*` — `hint.generated`, `hint.delivered`, `outcome.recorded`, `reliance.measured`, `lesson.curated`, `playbook.updated`

### Notes

- Payload schemas for `task.start`, `task.complete`, and `task.fail` are intentionally minimal in `1.0.0`. They are reserved in the envelope `event_type` enum but their payloads accept any object shape until they are formalized in a future `1.x` minor release.
- The `sequence` counter is process-local. Cross-process ordering must be reconstructed by the consumer using `(machine_id, session_id, timestamp)`.
