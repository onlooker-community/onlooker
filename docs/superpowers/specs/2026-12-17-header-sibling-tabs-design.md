# Header: sibling pages as tabs, Machines in the account menu

Status: approved 2026-12-17; built under ONL-372. One test outside §4
changed: `machines-route.test.tsx` asserted the Machines bar link was current,
and now asserts the h1 and that no bar link claims the page.

After the Gates page (ONL-371), the header has nine product links:
Home, Lessons, Machines, Activity, Sessions, Plugins, Gates, Projects and
Spend. Two of them are breakdowns of their neighbor: Gates splits the Plugins
page's counts, and Spend adds up the Projects page's costs. Nothing on either
page in those pairs points to the other.

This change makes the header six links:
**Home · Lessons · Activity · Sessions · Plugins · Projects**. Gates and Spend
become tabs on their pair, and Machines joins Orgs, Settings and Profile in
the account menu. No URL changes.

Read from this repository at `fcce87f`, the ONL-371 branch, which this branch
stacks on. Gates exists only there.

## 1. What decides each thing today

- **`SECTIONS`** (`apps/web/src/components/sections.ts`) is one list with
  three jobs:
  - the header's links
  - each shell page's h1, which AppShell renders from `sectionFor(pathname)`
  - the document title, which `titles.ts` builds the same way

  `shell-headings.test.tsx` drives its cases off it.
- **`ACCOUNT_SECTION_PATHS`** picks which sections go in the account menu
  instead of the bar. The narrow layout's Menu panel renders the same two
  lists.
- **`SessionViewTabs`** is the only tab strip. App's route table renders it
  above each Sessions view rather than inside the pages, so a failed or empty
  page keeps its way to the others. It uses NavLink with `end`, which gives
  the current tab `aria-current="page"`, and it marks that tab by weight and
  underline, not color alone.

## 2. Decisions

### Activity stays in the header

`ActivityPage` reads `listActivity` from `lessonsApi`. It is the lesson feed
(published, status changed), not a session log, so it doesn't belong under
Sessions. Putting it under Lessons would mean tabs on a layout route whose
`:id` child renders in place, which is a larger change than this one. It
stays top-level.

### `SECTIONS` stays the source of headings and titles

Gates and Spend keep their own `SECTIONS` entries, so `/gates` still renders
the h1 "Gates" and the title "Gates · Onlooker". Only the header stops
showing them. This differs from the Sessions views, where `/sessions/time`
is titled "Sessions". Those are three readings of one list, while Gates and
Spend are pages with a subject of their own, and a browser tab or history
entry that read "Plugins" for the Gates page would be wrong.

Because of this, `shell-headings.test.tsx`, `titles.ts` and `sectionFor`
don't change.

### What the header shows: one table in `sections.ts`

```ts
/** Pages the header reaches through another section's tabs (ONL-372). */
export const TAB_GROUPS = {
	"/plugins": ["/plugins", "/gates"],
	"/projects": ["/projects", "/spend"],
} as const;

/** The header link a path lights up: its section, or the group that holds it. */
export function headerSectionFor(pathname: string) { ... }
```

- **The bar** shows the sections that are neither in the account menu nor a
  non-first member of a group.
- **The current link.** `headerSectionFor` runs `sectionFor`, then maps a
  group member to the group's first page, so `/gates` and `/plugins/compass`
  both light up Plugins.
- **Links become plain `Link`s.** The header renders `Link` with
  `aria-current` set from `headerSectionFor`, not `NavLink`, because NavLink
  only matches its own path and can't know that `/gates` belongs to Plugins.
  The active styling (`sectionLink`) is unchanged: it still takes
  `{ isActive }`.

The table lives beside `ACCOUNT_SECTION_PATHS`, for the reason that constant
gives: a layout grouping must not reorder or reshape `SECTIONS`.

### Tabs: one component, three callers

`SessionViewTabs` becomes `ViewTabs({ label, testId, views })`, with the same
markup and styles. Its three callers are:

| Wrapper | `aria-label` | Tabs | Rendered above |
|---|---|---|---|
| `SessionViewTabs` | Session views | List · By time · By starter | `/sessions`, `/sessions/time`, `/sessions/starters` |
| `PluginViewTabs` | Plugin views | Plugins · Gates | `/plugins`, `/gates` |
| `ProjectViewTabs` | Project views | Projects · Spend | `/projects`, `/spend` |

- **Detail pages get no tabs.** `/plugins/:name` and `/projects/:key` drill
  into one item, the way `/sessions/:machineId/:sessionId` already does.
- **The route table renders the tabs.** App's route table renders each
  wrapper the way it renders `SessionViewTabs` today, so an empty or failed
  page keeps its tabs.
- **The existing test id stays.** `data-testid="session-view-tabs"` is kept
  for Sessions, because `time-view-page.test.tsx` and
  `starters-page.test.tsx` query it. The new strips get `plugin-view-tabs`
  and `project-view-tabs`.

### Machines moves to the account menu

`ACCOUNT_SECTION_PATHS` gains `/machines`. Registering and revoking machine
tokens is setup, like Settings, and isn't something you visit every day.
Its Key icon comes along. The narrow Menu panel lists it under the account
group, because that panel renders the same two lists.

### Not in scope

- Moving Activity, which stays top-level as decided above.
- Any URL change. `/gates` can't become `/plugins/gates`, because
  `/plugins/:name` already matches that path.
- Icons on tabs. Sessions' tabs have none, and the brand set's legibility
  floor applies to every icon drawn.

## 3. What a person sees

**On `/gates`:**
- The header marks **Plugins** as the current page.
- The h1 reads "Gates".
- A **PLUGINS · GATES** tab strip sits under the h1, with GATES current.
- The page is otherwise unchanged.

**On `/machines`:**
- No header link is marked current, because Machines is inside the closed
  account menu. Settings, Profile and Orgs behave the same way today.
- Open the menu and Machines is marked.
- The h1 still reads "Machines".

## 4. Tests

- **`sections.test.ts`:**
  - `headerSectionFor` maps `/gates` to Plugins, `/spend` to Projects and
    `/plugins/compass` to Plugins.
  - It leaves `/sessions/time` as Sessions.
  - It returns undefined for `/login`.
  - Every `TAB_GROUPS` member is a `SECTIONS` path, so a typo can't silently
    hide a page.
- **`app-shell.test.tsx`:**
  - The bar's links are exactly the six, in order.
  - Machines is inside the account menu.
  - On `/gates`, Plugins has `aria-current="page"` and Gates appears nowhere
    in the header.
  - The current-section and bold tests move from `/machines` to a bar route.
  - The icon count goes from 13 to 11 (wordmark + 6 + 4).
  - The narrow menu's test checks that each label is present, not their
    order, and Machines is still in that panel, so it should pass as is. It
    gains Home, Plugins and Projects, and asserts Gates and Spend are absent.
- **New `view-tabs.test.tsx`:**
  - Each wrapper's tabs link to the right paths.
  - Exactly one tab is current on each path.
  - No wrapper renders tabs on a detail route.
- **Unchanged:** `account-routes-in-shell.test.tsx` already opens the
  account menu before it reads the Machines link, so it should pass as is.
  `shell-headings.test.tsx` and `titles.test.ts` should pass unchanged too.
- **Browser check:** walk all six header links against the seeded API at
  phone width and at 1100px, plus `/gates`, `/spend` and `/machines`.

## 5. Open questions

None blocking. One to watch: Home reads machine data but has no link to
`/machines`, so after this change the account menu is the only way there.
If that turns out to be missed, a link from Home's machines panel is the
follow-up. It's left out here to keep this change to the header.
