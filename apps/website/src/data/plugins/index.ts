import type { MarketplacePlugin } from "../../lib/marketplace";
import { archivist } from "./archivist";
import { assayer } from "./assayer";
import { bursar } from "./bursar";
import { cartographer } from "./cartographer";
import { compass } from "./compass";
import { counsel } from "./counsel";
import { cue } from "./cue";
import { curator } from "./curator";
import { customs } from "./customs";
import { echo } from "./echo";
import { ecosystem } from "./ecosystem";
import { governor } from "./governor";
import { historian } from "./historian";
import { inspector } from "./inspector";
import { librarian } from "./librarian";
import { lineage } from "./lineage";
import fixture from "./marketplace.fixture.json";
import { scribe } from "./scribe";
import { tribunal } from "./tribunal";
import type { PluginPage, PluginProse } from "./types";
import { warden } from "./warden";

export type { PluginCategory, PluginPage, PluginProse } from "./types";

export const allProse: PluginProse[] = [
	ecosystem,
	archivist,
	assayer,
	bursar,
	cartographer,
	compass,
	counsel,
	cue,
	curator,
	customs,
	echo,
	governor,
	historian,
	inspector,
	librarian,
	lineage,
	scribe,
	tribunal,
	warden,
];

const proseBySlug = new Map(allProse.map((p) => [p.slug, p]));

/** The plugins the last ecosystem sync brought in, and so must have a page. */
const synced = new Set(fixture.plugins.map((p) => p.name));

interface JoinOptions {
	/** MARKETPLACE_REQUIRED: on only in the production website build. */
	required: boolean;
	/** Plugins whose missing page fails a strict build. Defaults to the fixture's. */
	known?: ReadonlySet<string>;
	warn?: (message: string) => void;
}

/**
 * One page per marketplace entry, in marketplace order. A skipped plugin is how
 * customs went without a page and nothing said so, so an entry with no prose
 * is never dropped quietly.
 *
 * In the strict production build a plugin the committed fixture lists throws,
 * naming the plugin, so onlooker.dev cannot ship without its page. A plugin
 * the fixture does not list yet is new on ecosystem's main since the last
 * sync: it warns and is left off, like everywhere else. Throwing for it failed
 * every website deploy, unrelated ones included, from cue's release until its
 * page landed (ONL-354). It reaches the site with the sync PR that adds it to
 * the fixture, and that PR's CI fails until it has a page.
 */
export function joinPlugins(
	plugins: MarketplacePlugin[],
	{
		required,
		known = synced,
		warn = (message) => console.warn(message),
	}: JoinOptions,
): PluginPage[] {
	return plugins.flatMap((plugin) => {
		const prose = proseBySlug.get(plugin.name);
		if (prose) return [{ ...prose, ...plugin }];
		const missing = `The marketplace lists ${plugin.name}, and src/data/plugins/ has no page for it.`;
		if (required && known.has(plugin.name)) throw new Error(missing);
		warn(`[marketplace] ${missing} Leaving it off the site.`);
		return [];
	});
}
