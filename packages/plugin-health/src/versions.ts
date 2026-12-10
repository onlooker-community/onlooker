/**
 * Which plugin versions ran in a session (ONL-331), as the API checks and
 * orders them.
 *
 * The CLI holds the same patterns and caps in apps/cli/src/sessions.ts. It is
 * published on its own and can't depend on this package, so
 * scripts/source-guards.test.sh keeps the two copies identical: a narrower
 * copy here would refuse whole chunks of a machine's sessions.
 */

/**
 * The plugin segment of what ingest accepts as an event type (EVENT_TYPE_PATTERN
 * in apps/api/src/routes/sessions.ts), so every listed name has a page.
 */
export const PLUGIN_NAME_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;

/** The schema's `plugin_version`: 1 to 64 letters, digits, `.`, `+` or `-`. */
export const PLUGIN_VERSION_PATTERN = /^(?=.{1,64}$)[0-9A-Za-z.+-]+$/;

/** Plugins with versions in one session. The CLI drops any past this. */
export const MAX_VERSIONED_PLUGINS = 64;

/** One plugin's versions in one session. An upgrade mid-session makes two. */
export const MAX_VERSIONS_PER_PLUGIN = 8;

const NUMERIC = /^\d+$/;

/**
 * Negative when `a` is the older version. Dotted parts compare as numbers, so
 * 0.10.0 is newer than 0.9.2, which a string sort gets backwards. A numeric part
 * is newer than one that isn't, so a release beats its prerelease; two
 * non-numeric parts compare as strings; a version that runs out of parts first
 * is older.
 *
 * Zero only for identical strings: "1.01" and "1.1" are equal part by part, and
 * the final string comparison still orders them, so a sort is stable whatever
 * order its input arrived in.
 */
export function compareVersions(a: string, b: string): number {
	const as = a.split(".");
	const bs = b.split(".");
	for (let i = 0; i < Math.max(as.length, bs.length); i++) {
		const x = as[i];
		const y = bs[i];
		if (x === y) continue;
		if (x === undefined) return -1;
		if (y === undefined) return 1;
		const xNumeric = NUMERIC.test(x);
		const yNumeric = NUMERIC.test(y);
		if (xNumeric && yNumeric) {
			const difference = Number(x) - Number(y);
			if (difference !== 0) return difference < 0 ? -1 : 1;
			continue;
		}
		if (xNumeric !== yNumeric) return xNumeric ? 1 : -1;
		return x < y ? -1 : 1;
	}
	return a < b ? -1 : a > b ? 1 : 0;
}
