import type { IconName } from "./Icon";

// Exported so the heading test can be driven off this list rather than a
// hand-written copy of it: a route added here is covered without anyone
// remembering to extend the test.
export const SECTIONS = [
	// Sun: the week at a glance. Home is Orgs' already, and Sun clears the
	// coverage floor in packages/brand/assets.test.ts on every moving ground
	// (probed 2026-11-18, with Briefcase failing at 5% to prove the probe
	// measured). See ONL-298.
	{ to: "/home", label: "Home", icon: "Sun" },
	// Basket, not ChestTreasure: the brand doc's mapping named ChestTreasure
	// for the approved pool, but it measures 9% legible against the night
	// panel this renders on. See onlooker-1kr, and the amendment on the
	// 2026-08-11 brand spec.
	{ to: "/lessons", label: "Lessons", icon: "Basket" },
	{ to: "/machines", label: "Machines", icon: "Key" },
	// Book: the log-shaped icon in the brand set, and the one not already
	// spoken for by lessons, machines, settings or profile.
	{ to: "/activity", label: "Activity", icon: "Book" },
	// Monitor: a session summary is time spent on a machine's screen, and
	// nothing else in the set names that. Clears the coverage floor with
	// margin on every moving ground (52%/47%/53%/47% against night panel,
	// day panel, night ground, day ground - all comfortably over the 25%
	// floor in packages/brand/assets.test.ts), and is not already used by
	// another section.
	{ to: "/sessions", label: "Sessions", icon: "Monitor" },
	// Plug, the icon the home page's Plugins panel already uses. It is in
	// packages/brand's UNPLATED_ICONS, so assets.test.ts already holds it to
	// the coverage floor on every moving ground (ONL-327).
	{ to: "/plugins", label: "Plugins", icon: "Plug" },
	// Locked: a gate is what keeps a call shut. It is already in packages/brand's
	// UNPLATED_ICONS for Settings' password panel, so assets.test.ts holds it to
	// the coverage floor on every moving ground. After Plugins, whose counts
	// this page splits (ONL-371). Its own route rather than /plugins/gates,
	// which /plugins/:name would claim.
	{ to: "/gates", label: "Gates", icon: "Locked" },
	// Document, not Briefcase: Briefcase measures 5% on the night panel against
	// the 25% floor in packages/brand/assets.test.ts, and Document clears it
	// (48% at worst). The By repository panel uses Document too (ONL-234).
	{ to: "/projects", label: "Projects", icon: "Document" },
	// Cash over Coin, both unused before this: measured 2026-12-12 with the
	// probe in packages/brand/assets.test.ts, Cash's worst ground is 41% (the
	// day panel and day ground) where Coin's is 31%, against the 25% floor.
	// Placed after Projects, the page whose costs it adds up (ONL-343).
	{ to: "/spend", label: "Spend", icon: "Cash" },
	// Home over Letter: Letter already passes the contrast floor with no
	// brand change needed, but it reads as mail - and this page is more than
	// its invitation flow, so a mail icon would mislabel it. Home costs one
	// line in packages/brand's UNPLATED_ICONS and does not carry that
	// reading. Placed after Sessions and before Settings - account-shaped
	// rather than data-shaped, the same half of the nav as Settings/Profile.
	{ to: "/orgs", label: "Orgs", icon: "Home" },
	{ to: "/settings", label: "Settings", icon: "Gear" },
	// CatHead is an extension of the brand doc's mapping, not one of its
	// entries - the set has no person icon, and it is the most person-like
	// thing in it. See the doc's Icons section.
	{ to: "/profile", label: "Profile", icon: "CatHead" },
] as const satisfies readonly { to: string; label: string; icon: IconName }[];

/**
 * Which sections the header treats as account rather than product.
 *
 * A presentation split, derived here rather than by reordering SECTIONS or
 * giving it a `group` field. SECTIONS is also what `sectionFor` matches paths
 * against and what shell-headings.test.tsx drives its cases from, so its order
 * and shape answer questions that have nothing to do with where a link sits in
 * the header - and a reorder for layout's sake would quietly change both.
 *
 * The split follows the design this header was taken from, which puts what the
 * product does on one side and who you are on the other. See ONL-178. Orgs
 * joined the account side in ONL-218, when that side became a dropdown under
 * the signed-in person's name: which orgs you belong to is about who you are.
 */
export const ACCOUNT_SECTION_PATHS: readonly string[] = [
	// ONL-372: registering and revoking machine tokens is setup, like
	// Settings, not somewhere you go every day, and the bar had nine links.
	"/machines",
	"/orgs",
	"/settings",
	"/profile",
];

/**
 * Sections the header reaches through another section's tabs (ONL-372).
 *
 * Keyed by the section the header shows; the first member is that section.
 * A layout grouping like ACCOUNT_SECTION_PATHS, kept out of SECTIONS for the
 * reason that one gives: Gates and Spend keep their own h1 and title, and
 * only the header stops listing them. ViewTabs draws the tabs themselves.
 */
export const TAB_GROUPS = {
	"/plugins": ["/plugins", "/gates"],
	"/projects": ["/projects", "/spend"],
} as const satisfies Record<string, readonly string[]>;

/** Sections that appear only as a tab, never as a header link. */
const TAB_ONLY: ReadonlySet<string> = new Set(
	Object.values(TAB_GROUPS).flatMap((members) => members.slice(1)),
);

/** Whether the header shows this section as a link of its own. */
export function inHeader(to: string): boolean {
	return !TAB_ONLY.has(to);
}

/**
 * The header link a path marks as current: its section, or, for a section
 * reached through tabs, the group's. NavLink only matches its own path, so it
 * can't know that /gates belongs to Plugins.
 */
export function headerSectionFor(
	pathname: string,
): (typeof SECTIONS)[number] | undefined {
	const section = sectionFor(pathname);
	if (!section || inHeader(section.to)) return section;
	const [group] =
		Object.entries(TAB_GROUPS).find(([, members]) =>
			(members as readonly string[]).includes(section.to),
		) ?? [];
	return SECTIONS.find((candidate) => candidate.to === group);
}

/**
 * Which section a path belongs to, or undefined for a path outside the shell.
 *
 * Exact match or a `to`-plus-slash prefix, so /lessons/:id resolves to Lessons.
 * Prefix alone would be wrong in principle - /lessons would also match a future
 * /lessons-archive - and the slash costs nothing.
 *
 * Lives here rather than inside AppShell because titles.ts asks the same
 * question. Two copies of this rule is exactly the drift that onlooker-eqb was
 * filed about, one level down.
 */
export function sectionFor(
	pathname: string,
): (typeof SECTIONS)[number] | undefined {
	return SECTIONS.find(
		(candidate) =>
			pathname === candidate.to || pathname.startsWith(`${candidate.to}/`),
	);
}
