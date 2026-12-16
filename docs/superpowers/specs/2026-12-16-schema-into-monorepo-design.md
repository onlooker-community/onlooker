# Move the event schema into the monorepo as packages/schema

Status: approved 2026-12-16 (ONL-370). Phase 2 in progress.

The event schema lives in its own repository,
[onlooker-community/schema](https://github.com/onlooker-community/schema). It is
published to npm as `@onlooker-community/schema` and serves its JSON Schemas at
`https://schema.onlooker.dev/schemas/…`. This moves it to `packages/schema` in
this repository with its history, under the same npm name, with
schema.onlooker.dev serving the same URLs. The old repository is not archived.

Everything below was read from a fresh clone of schema `main` at `97df0b0`
(3.16.0) and from this repository at `e38b6d4`.

## 1. What is there today

### Package

| | |
|---|---|
| Name | `@onlooker-community/schema` |
| Version | 3.16.0 (`package.json` and `.release-please-manifest.json`) |
| Runtime dependencies | `ajv` ^8.17.1, `ajv-formats` ^3.0.1 |
| Tooling | npm with `package-lock.json`, TypeScript ^5 (NodeNext, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`), vitest ^1, Biome 2.4.14, `json-schema-to-typescript`, wrangler ^4, `simple-git-hooks` + `lint-staged` |
| Ships (`files`) | `dist`, `schemas` |
| History | 153 commits, one root, 14 merge commits (all 2026-05-08 to 05-22, the repo's first two weeks), 131 on the first-parent line |
| Tags | 56, `v*.*.*`, newest `v3.16.0` |

### Exports

| Specifier | File | Loads at runtime |
|---|---|---|
| `.` | `dist/index.js` | Everything below plus `validate.js`, which reads `schemas/` with `node:fs` and compiles every schema with ajv **at import time**. Node only. |
| `./event-roles` | `dist/event-roles.js` | Only `./event-types.js`. Safe in a browser or a Worker. |
| `./event-types` | `dist/event-types.js` | Nothing. Safe anywhere. |
| `./schemas/*` | `schemas/*` | The raw JSON files. |

`src/browser-entries.test.ts` keeps the two subpaths free of bare imports. It
walks each entry's runtime imports and fails on anything outside the package,
and it proves the walk works by finding `node:fs` and `ajv` from the root. That
test is the reason apps/web and apps/api can import `roleOf`, so it moves
unchanged.

`validate.ts` resolves the schemas as `../schemas` from `dist/`. That relative
layout has to survive the move, and it does as long as `schemas/` stays beside
`dist/` in the package directory.

### Tests and checks

- `vitest run`: `validate.test.ts`, `event-roles.test.ts`,
  `browser-entries.test.ts`.
- `scripts/validate-schemas.js`: every payload `$def` is in the envelope's
  `event_type` enum, none is defined twice, each has
  `additionalProperties: false`.
- `scripts/generate-types.js`: runs after `tsc` in `build` and writes
  `dist/generated-types.d.ts` as a drift detector. It only warns (the TODO
  names ONL-6).
- `prepublishOnly` runs build, validate-schemas and test.

### Build and publish

Two workflows, chained through a tag:

1. **`release.yml`** runs release-please on every push to `main`. It keeps a
   release PR open; merging it bumps `package.json`, writes `CHANGELOG.md` and
   pushes a `v*.*.*` tag. It uses `RELEASE_PLEASE_PAT` so the release PR runs
   CI.
2. **`publish-npm.yml`** runs on that tag (or by hand, with a version and
   dist-tag). It checks the tag matches `package.json`, tests on Node 20 and 22,
   publishes with `--provenance` through **npm trusted publishing** (OIDC, no
   token, `npm@^11` installed for it), in the `npm-publish` environment, then
   creates the GitHub Release from the CHANGELOG entry.

Also: `lint.yml` (lint, typecheck, test, build, validate-schemas, and an "All
checks passed" aggregator) and `cleanup-aliases.yml`, which removes npm
dist-tags for deleted `feature/*` branches against a package name
(`npm-demo-release-please`) that is not this one. It is dead.

### schema.onlooker.dev

- A Cloudflare Worker named **`onlooker-schemas`**, static assets only, route
  `schema.onlooker.dev/*` on the `onlooker.dev` zone (`wrangler.jsonc`).
- `public/_headers` sets `Access-Control-Allow-Origin: *` and a one-hour cache
  on `/schemas/*`.
- `scripts/prepare-static-assets.js` copies `schemas/` into `public/schemas`
  just before deploying. Nothing under `public/schemas` is committed.
- **`deploy-schemas.yml`** deploys on a published GitHub Release, which
  `publish-npm.yml` creates after npm succeeds. So the site only ever serves a
  released version, and only after npm has it.
- Secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, in the schema repo.
- Cloudflare Workers Builds must stay disconnected. On 2026-12-11 it deployed
  on a push to `main` without running `prepare:assets` and replaced a good
  deploy with an empty `public/`, so every schema path returned 404 (ONL-336).

The site serves eight files, and each file's `$id` is its own URL there:

```
/schemas/event.v1.json
/schemas/payload/{session,task,tool,skill,plugins-memory,plugins-ops,plugins-safety}.json
```

### Dependents

| Where | How | Version |
|---|---|---|
| `packages/plugin-health` | `dependencies`; imports `./event-roles` (`installed.ts`, `tallies.ts`) | 3.8.0, pinned |
| `apps/api` | `dependencies`; only `scripts/seed-dev/fixtures.test.ts` imports `./event-roles` | 3.8.0, pinned |
| `apps/web` | `dependencies`; nothing imports it (one comment in `lib/pluginActivity.ts`) | 3.8.0, pinned |
| `packages/lesson-contract` | **Not a dependent.** Its only dependency is zod. The brief listed it; it has nothing to change. | — |
| ecosystem | `devDependencies` `^3.15.0` (not `^3.13.0`, as the brief had it) | ^3.15.0 |
| adapter-sdk | imports it in `src/base-adapter.ts`, `src/event-writer.ts`, `src/types.ts` | not checked; npm only, unaffected by the move |
| `.github` (org) | issue templates and docs name the schema repo | links only |

In ecosystem:

- **`test:schema`** runs `node --test test/node/*.test.mjs` with
  `ONLOOKER_VALIDATE=1`. The emitter (`scripts/lib/onlooker-event.mjs`)
  dynamically imports the package root and calls its validator when
  validation is on. It has no runtime dependency on it otherwise (ADR-005).
- **`test:bus`** (`scripts/lint/check-bus-coverage.mjs`) imports the root and
  compares every registered type against `test/bus-coverage.json`. It fails
  when the package doesn't resolve.
- **`test/node/schema-published.test.mjs`** fetches
  `https://schema.onlooker.dev/schemas/event.v1.json` and three payload files
  and validates emitter output against them. A non-OK HTTP answer fails the
  test (ONL-336); only an unreachable host skips it. **This is the test the
  site cutover can break.**
- `plugins/librarian/schema/PROVENANCE.json` and
  `check-lesson-schema-drift.mjs` note that schema.onlooker.dev serves no
  lesson schemas. That stays true; this move doesn't change it.

### Branches still in flight

None. No PR is open in the schema repo. The local clone's two branches,
`meagan/onl-365-customs-destructive-events` and `meagan/onl-315-kept-local`,
both landed (#127 in 3.16.0, #120 in 3.13.0). Five old remote branches carry
commits not on `main`, the newest from 2026-06-24; they were squash-merged at
the time and are left alone.

## 2. Layout: follow packages/lesson-contract

lesson-contract is the one package this repository publishes. It ships
`dist` plus raw JSON Schemas under a subpath export, like schema does. Its
layout:

- `package.json` carries `repository.directory`, `publishConfig.access:
  public`, `exports` for `.` and `./schema/*`, `files: ["dist", "schema"]`.
- `build` is `tsc -p tsconfig.build.json` plus a script. `tsconfig.json`
  extends `@onlooker/config-typescript/base.json`; `tsconfig.build.json`
  excludes tests.
- `biome.json` extends `@onlooker/config-biome/library.json`, with `lint`
  running `biome check src`.
- Devs come from the workspace (`@onlooker/config-*`) and the repo's pins
  (`typescript ^5.6.3`, `vitest ^4.1.9`).
- **Versioning is by hand.** The `contract-version` job fails a PR that
  changes `packages/lesson-contract/schema/` without bumping the version, or
  moves it backward.
- **Publishing:** `publish-contract` in `deploy.yml` runs on every push to
  `main` after `test`, on a GitHub-hosted runner (provenance refuses
  self-hosted), with `id-token: write`. It builds, asserts `dist/index.js` and
  each shipped schema file exist (a mistyped `--filter` builds nothing and
  exits 0), and publishes only if the exact version is not already on the
  registry. "Cannot publish over" counts as success, because the registry can
  lag minutes behind a publish.

### Proposed packages/schema

```
packages/schema/
  package.json          name @onlooker-community/schema, version unchanged
  CHANGELOG.md          kept, hand-maintained from here on
  README.md             kept, repository and deploy sections rewritten
  biome.json            extends @onlooker/config-biome/library.json
  tsconfig.json         extends @onlooker/config-typescript/base.json, keeps
                        NodeNext + the stricter flags it has today
  tsconfig.build.json   excludes tests and scripts
  vitest.config.ts      unchanged
  wrangler.jsonc        unchanged: worker onlooker-schemas, same route
  public/_headers       unchanged
  schemas/              unchanged
  scripts/              generate-types, prepare-static-assets, validate-schemas
  src/                  unchanged
```

`package.json` changes:

- `repository`: `git+https://github.com/onlooker-community/onlooker.git`,
  `directory: packages/schema`. **Required, not tidying:** npm rejects a
  provenance publish whose `repository` doesn't match the repository the
  workflow ran in.
- Add `publishConfig.access: public` and `license`, as lesson-contract has.
- `exports`, `files`, `main`, `types`, `type`: unchanged. The `./schemas/*`
  subpath and the two browser entries keep their exact shape, which
  `browser-entries.test.ts` asserts.
- Scripts:
  - Drop `prepare`. `simple-git-hooks` would install hooks into this repo's
    `.git` on every `pnpm install`.
  - Drop `lint-staged`, `ci`, `format`, `prepublishOnly`, `deploy:schemas`.
  - Replace every `npx` with the workspace binary, which this repo's hooks
    require anyway.
  - `test` becomes `node scripts/validate-schemas.js && vitest run`, so turbo's
    `test` runs both.
- Devs: `vitest` ^1 → the repo's ^4.1.9, `@biomejs/biome` from the root (2.5.0),
  `typescript` ^5.6.3, `wrangler` ^4, `@types/node`, `json-schema-to-typescript`.
  vitest 1 → 4 is the one upgrade that can need test edits; it is checked in
  Phase 2, not assumed.
- Delete `package-lock.json`, `release-please-config.json`,
  `.release-please-manifest.json`, and the repo's own `.github/` and
  `.gitignore` (entries merge into the root `.gitignore`: `public/schemas`,
  `dist`, `coverage`).

Workspace and turbo: `packages/*` already covers it. turbo's `build`
(`^build`, outputs `dist/**`) and `test` (`^build`) need nothing new.
`typecheck` depends only on `^typecheck`, so a consumer typechecks against
schema's `dist/`. That is the same constraint lesson-contract already has, and
CI builds before typechecking.

## 3. Import, name and hosting

### Import with history: rewrite, then rebase-merge

`main` here has a ruleset with **`required_linear_history`**, and PRs may merge
only by **squash or rebase**. That rules out both options the brief named, as
written:

- `git subtree add` creates a merge commit, which linear history refuses.
- `git filter-repo` into `packages/schema` followed by
  `git merge --allow-unrelated-histories` also needs a merge commit.
- A squash merge of either would flatten the history to one commit, which
  defeats the point.

What fits the ruleset is a linear branch merged with **Rebase and merge**:

1. **Rewrite the clone** so every path lives under `packages/schema/`
   (`git filter-repo --to-subdirectory-filter packages/schema`). filter-repo
   is not installed here; Phase 2 adds it with `mise use` and asks first, per
   the global tool rule. `git filter-branch --index-filter` is the fallback
   that needs nothing installed, and is fast enough for 153 commits.
2. **Rewrite messages** in the same pass:
   - `(#N)` → `(onlooker-community/schema#N)`. 110 messages end in a PR
     number, and here `#120` would link to this repository's PR 120.
   - `Merge pull request #N from onlooker-community/…` gets the same prefix.
3. **Take the first-parent line only** (131 commits). Rebuild each first-parent
   commit with `git commit-tree` from its own tree, its message, its author
   and dates, and the previous rebuilt commit as its only parent. Each early
   merge becomes one commit holding exactly what it merged. Every tree is
   copied, never recomputed, so nothing can conflict. The 22 side-branch
   commits from May 8–22 are dropped as separate commits; their changes are
   inside the merges, and they stay reachable in the old repository.
4. **Put it on top of `main`**. Each rebuilt commit's tree is `main`'s tree
   plus that commit's `packages/schema/` subtree. Nothing outside
   `packages/schema/` changes, so this is mechanical too.
5. **Add the wiring commits** on top (package.json, turbo, CI, dependents).
6. Open the PR and merge it with **Rebase and merge**.

Effects to expect:

- `git log -- packages/schema/src/validate.ts` and `git blame` show the
  original authors and dates.
- Signatures don't survive the rewrite: 123 of the 153 commits were signed.
  Rulesets here don't require signed commits.
- Old SHAs change. The old repository still has them, and it stays up.
- 61 messages carry `Refs ONL-N` across 36 issues. None uses a closing
  keyword, so Linear's GitHub integration would attach those commits to the
  36 issues and change none of their states.
- Tags are not imported. `v3.16.0` here would be ambiguous next to `cli-v*`,
  and the CHANGELOG's compare links point at the old repository, which keeps
  its tags.

**Unverified:** whether GitHub's Rebase and merge accepts a PR of about 135
commits. If it refuses, the fallback is a fast-forward push by the repository
owner, who can bypass the ruleset. That is still linear and keeps the commits
exactly as built. Phase 2 checks this before relying on either path.

### The npm name

`@onlooker-community/schema` keeps its name and continues from 3.16.0. The
move itself publishes nothing: the publish job only publishes a version the
registry doesn't have, and 3.16.0 is already there. The first publish from
here is the next version bump, 3.17.0 or later.

**Trusted publishing must be repointed by hand on npmjs.com.** Today the
package trusts `onlooker-community/schema`, workflow `publish-npm.yml`. It
must trust `onlooker-community/onlooker`, workflow `deploy.yml`, as
lesson-contract does. npm allows one trusted publisher per package, so after
the switch the old repository can no longer publish, which is what we want.
The switch has to happen before the first version bump merges here, or that
publish fails with an OIDC error.

### Versioning from here

Follow lesson-contract: bump by hand in the PR, and let a guard keep it
honest. Extend the existing `contract-version` job, or add a twin, so a PR
that changes `packages/schema/schemas/` or `packages/schema/src/` without
bumping `packages/schema/package.json` fails, as does a version that moves
backward. The CHANGELOG gets a hand-written entry in the same PR. release-please
does not come along: this repository doesn't use it, and one release-please
config for one package is more machinery than the guard.

**Each publish gets a `schema-v*` tag and a GitHub Release** (decided
2026-12-16). lesson-contract has neither; the CLI tags `cli-v*`. The
`deploy-schema` job creates both after npm accepts the version and before the
site deploys, as `publish-npm.yml` did: tag `schema-v<version>` on the merged
commit, release notes from that version's CHANGELOG entry. It skips both when
the release already exists, so a rerun doesn't fail on them.

### schema.onlooker.dev

Keep the Worker exactly as it is. Same name `onlooker-schemas`, same route,
same `_headers`, deployed from here. Hosting it inside apps/website would
change the host and the `$id` URLs, which every validator resolves.

- A new `deploy-schema` job in `deploy.yml`, gated on `main` and `push` like
  the other deploys, in the GitHub environment `schema`. It publishes to npm
  and then deploys the site, in one job (§4 item 1 says why).
- It runs `validate-schemas`, `prepare:assets` and `wrangler deploy` from
  `packages/schema`.
- It deploys when `scripts/deployable.sh` says `packages/schema/` changed
  since the `schema` environment's last successful deployment. That is the
  same measure-from-what-deployed logic the other surfaces use
  (onlooker-txcu.7), plus the `--superseded` check.
- Ordering stays as it is today: npm first, then the site, so the site never
  serves a schema npm doesn't have.
- **Verify by fetching, not by reading the deploy log** (ONL-336's lesson):
  `curl` all eight paths, assert 200, valid JSON and the `$id`, and fail the
  job otherwise.

The first deploy from here serves the same 3.16.0 files, so ecosystem sees no
change.

## 4. CI changes

In this repository (`deploy.yml` unless noted):

1. **npm publish steps** in the `deploy-schema` job, copied from
   `publish-contract` for `packages/schema`. npm's trusted publisher for the
   package names repository `onlooker-community/onlooker`, workflow
   `deploy.yml` and environment `schema` (set 2026-12-16), so the publish
   must run in a job with `environment: schema` or npm rejects the OIDC
   token. Publish and deploy share one job because every job in that
   environment writes a deployment record, and `deployable.sh` measures from
   the last successful one: a separate publish job that succeeded ahead of a
   failed site deploy would mark the site deployed. In one job, a failed
   deploy fails the record, and the rerun skips the already-published
   version and retries the deploy. It must stay GitHub-hosted, have `id-token: write`, build
   with an output assertion on `dist/index.js`, `dist/event-roles.js`,
   `dist/event-types.js` and all eight schema files, and use publish-if-absent
   with "cannot publish over" counted as success. Publish with
   `--access public` (the version from `package.json`, dist-tag `latest`). The
   old workflow's Node 20/22 matrix goes; everything here runs on Node 24.
2. **Version guard** for `packages/schema`, as in §3.
3. **`deploy-schema` job** and a **`schema` GitHub environment** with no
   secrets of its own: `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are
   repository secrets here, and every other environment inherits them the
   same way. Check that the existing token can edit the `onlooker-schemas` Worker and its route on
   `onlooker.dev`. The website's deploy uses it for that zone already, but
   it's a different Worker.
4. **`scripts/deployable.sh`**: add the `schema` surface, with paths
   `^packages/schema/`, to `--match`, the env loop and `--superseded`.
   `scripts/deployable.test.sh` gets cases for it.
5. **`changes` job**: output a `schema` flag beside `staging`, `production`
   and `website`.
6. **`required`**: add the schema version guard beside `contract-version`. It
   is pull-request-only, so a skip on `main` counts as passing, as it does for
   the existing guard. `required` covers the pull request checks only (quality,
   test, the guards, changes). No publish or deploy job is in it, and
   `deploy-schema` stays out too: it runs after merge,
   and a failure there turns the `main` run red.
7. **Shared paths:** `packages/` is in `SHARED_PATHS`, so a schema change also
   redeploys the API, web and website. That is right for API and web, which
   bundle `event-roles`. The website doesn't use the package; carving
   `packages/schema/` out of `WEBSITE_PATHS` is optional, and I'd leave it
   until it costs something.
8. **`scripts/source-guards.test.sh`**: add a guard that `./event-roles` and
   `./event-types` stay in `exports`, and that nothing outside
   `packages/schema` imports the package root in a browser or Worker bundle
   (apps/web, apps/api). The browser-entries test covers the package's side
   only.

In the schema repository (not archived):

9. **Stop it publishing and deploying.** Done 2026-12-16: Actions are
   disabled on the schema repository. Otherwise a stray merge there opens a release PR,
   and merging that release would redeploy schema.onlooker.dev from a stale
   tree. The trusted-publisher switch already stops npm; nothing else stops
   the site.
10. **README banner** pointing to `packages/schema`, and the repository
    description updated.
11. Remove the schema repo's `CLOUDFLARE_API_TOKEN` once the deploy here has
    worked, so only one place can deploy the Worker.

Elsewhere, not blocking:

12. The org `.github` issue template `schema-change.md` and the CONTRIBUTING
    and PR-template mentions point at the schema repository. Update them to
    `packages/schema` here.
13. ecosystem's `CLAUDE.md`, `AGENTS.md` and `docs/architecture.md` describe
    the schema repository. Update them after the move; no code changes there.

## 5. What could break ecosystem during the cutover

| Risk | When | Guard |
|---|---|---|
| schema.onlooker.dev returns 404 or stale files, and `schema-published.test.mjs` fails | First deploy from here, or two deployers fighting (ONL-336 again) | The deploy here asserts all eight URLs after deploying. Disable `deploy-schemas.yml` in the old repo before the first deploy from here. Confirm Workers Builds is still disconnected. |
| A publish from here changes the package's shape (exports, `files`, the `schemas/` beside `dist/` layout `validate.ts` reads), breaking `test:schema` and `test:bus` on ecosystem's next `npm update` | The first version published from here | Phase 2 packs the build (`pnpm pack`), installs the tarball into an ecosystem checkout, and runs `test:schema` and `test:bus` against it. Compare the tarball's file list to 3.16.0's `npm pack --dry-run`. |
| No publish possible: OIDC rejected | The first version bump here, if npm still trusts the old repository | Repoint trusted publishing before that PR merges. The publish job's checks fail it loudly, not silently. |
| Provenance rejected | Same | `repository.url` and `directory` point here. |
| Two sources of truth: someone merges a schema change in the old repository | Any time after the move | Disable its workflows, add the README banner, and repoint trusted publishing. Then a stray change can't ship. |
| ecosystem's `^3.15.0` range picks up a broken 3.x from here | First publish | The tarball check above. Nothing publishes until a deliberate bump. |

Nothing in ecosystem has to change for the move: it resolves the package from
npm and fetches the site by URL, and both stay where they are.

## 6. Consumers here

Switch the two dependents that import it to `workspace:*`, and drop the
third:

- **plugin-health** (the brief asks for this one).
- **apps/api**, whose seed test imports `event-roles`. Left at 3.8.0, it would
  resolve a second copy beside plugin-health's, and the two copies could
  disagree on a role.
- **apps/web**, which imports nothing from the package. Drop the dependency
  instead.

3.8.0 to 3.16.0 changes no existing role. It adds eight:

- `cue.lesson.shown` → output
- `customs.destructive.flagged` → output
- `customs.destructive.passed` → skipped
- `librarian.lesson.kept_local` → output
- `librarian.lesson.self_checked` → output
- `tribunal.nudge.shown` → output
- `tribunal.nudge.skipped` → skipped
- `tribunal.session.resolved` → lifecycle

Sessions with those types stop reading as unclassified on the plugin pages.
That is a behavior change, but a correct one. Phase 2 runs the plugin-health,
API and web suites and reports any test it moves.

## 7. Phase 2 plan, once approved

1. Branch `meagan/onl-<n>-schema-into-monorepo` (needs the issue below).
2. In a scratch clone: filter-repo, message rewrite, first-parent rebuild onto
   `main`. Check:
   - The final `packages/schema/` tree equals the schema repo's `main` tree.
   - Nothing outside `packages/schema/` differs from `main`.
3. Wiring commits:
   - `package.json` and configs (§2).
   - pnpm lockfile.
   - Consumers (§6).
   - CI (§4 items 1–8).
4. Verify:
   - `pnpm install`, `pnpm build`, `pnpm test`, `pnpm typecheck`, `pnpm lint`,
     `bash scripts/source-guards.test.sh`, `bash scripts/deployable.test.sh`.
   - `pnpm --filter @onlooker-community/schema pack`. Diff the tarball's file
     list against `npm pack --dry-run` of 3.16.0, then install it into an
     ecosystem worktree with `npm install --no-save <tgz>` and run
     `test:schema` and `test:bus`.
   - `wrangler deploy --dry-run` from `packages/schema` after
     `prepare:assets`, and list the asset manifest.
5. Stop and report. You do:
   - Repoint trusted publishing. Done 2026-12-16, with environment `schema`.
   - Create the `schema` environment. Done 2026-12-16.
   - Merge.
   - Disable the old repository's workflows. Done 2026-12-16.

Tracked as ONL-370.

## 8. Phase 2 results (2026-12-16)

The import and the wiring were done as above, with these differences and
findings.

- **Message rewrite.** Every bare `#N` up to 128 became
  `onlooker-community/schema#N`, not only the `(#N)` suffixes: one body says
  `Closes #22`, which would otherwise have closed this repository's #22 on
  merge. `#391` names ecosystem's PR and became `onlooker-community/ecosystem#391`;
  `adapter-sdk #3` was left as written.
- **Rebuild.** 131 commits on `e38b6d4`, none empty, no merges, authors and
  dates kept. The last commit's `packages/schema/` tree equals schema `main`'s
  tree at `97df0b0`, and nothing outside it differs from `main`. Rebase and
  merge of 131 commits is still unverified until the PR exists.
- **tsconfig.** The shared base turns on `noUnusedLocals`, which rejects the
  type alias `types.ts` uses as its PayloadMap exhaustiveness check. The
  package's tsconfig turns it off, as the package had it before.
- **vitest 1 → 4** needed no test edits: 295 tests pass.
- **CI.** `deploy-schema` holds the publish, the tag and release
  (`--latest=false`, so the CLI keeps GitHub's "Latest" badge), the deploy and
  the eight-URL check. The URL check compares each served file to this
  commit's, not only its `$id`. `schema-version` also requires a
  `## [x.y.z]` CHANGELOG heading, because the release notes come from it. The
  `schema` surface in `deployable.sh` is `packages/schema/` plus `deploy.yml`
  only.
- **Pack.** `pnpm pack` refuses the `workspace:*` devDependencies; CI
  publishes with `npm publish`, as lesson-contract does, and `npm pack`
  matches it. Against the published 3.16.0 tarball: `dist/*.js` and every
  schema are byte-identical, `LICENSE` is added, and the manifest differs only
  in repository, license, publishConfig, scripts and devDependencies.
- **ecosystem against the packed build.** `test:schema` 396 of 397, the same
  one failure as with the published 3.16.0: ecosystem's bus manifest doesn't
  list `customs.destructive.flagged` and `.passed`, which 3.16.0 registered.
  `test:bats` 3046 of 3047; the failure is an ACL file-permission test in
  `librarian-author-key.bats`. Because bats exited 1, `test:bus` declines to
  check, but its report shows all 1,357 emissions validated against this
  build and all valid.
- **Site.** `wrangler deploy --dry-run` reads `_headers` and the eight
  schemas, and the live site already serves files identical to these. The
  first deploy from here changes nothing a consumer can see.
- **First run on main.** The `schema` environment has no deployments, so the
  first push to `main` runs `deploy-schema`: npm skips 3.16.0, the job
  creates `schema-v3.16.0` and its release, and redeploys the same files.
