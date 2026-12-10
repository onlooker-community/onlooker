/**
 * Did a version break it (ONL-331)? The API counts sessions per version; the
 * sentence and the labels the plugin page shows are made here, with the same
 * thresholds and rounding as the weekly trend in pluginTrend.ts.
 *
 * Takes the versions in the API's order, newest first and unknown last, and
 * doesn't sort them again: compareVersions lives in packages/plugin-health
 * and the API has already applied it.
 */

import type { VersionCount } from "../api/pluginsApi";
import { FLAT_POINTS, MIN_SESSIONS, percent } from "./pluginTrend";

const DECLINE = "Not enough sessions on two versions to compare yet.";

/** Whether any session recorded a version. If none did, the page says why. */
export function hasKnownVersions(versions: VersionCount[]): boolean {
	return versions.some((v) => v.version !== null);
}

/**
 * The newest known version against the next one down. Both need
 * MIN_SESSIONS, and a change under FLAT_POINTS reads as "about as often".
 */
export function versionFinding(versions: VersionCount[]): string {
	const [newest, previous] = versions.filter((v) => v.version !== null);
	if (
		!newest ||
		!previous ||
		newest.sessions < MIN_SESSIONS ||
		previous.sessions < MIN_SESSIONS
	) {
		return DECLINE;
	}
	const now = newest.failed / newest.sessions;
	const was = previous.failed / previous.sessions;
	// trendOf's rounding: 0.15 - 0.10 is 4.999999999999999 points otherwise.
	const points = Math.round((now - was) * 1e8) / 1e6;
	if (Math.abs(points) < FLAT_POINTS) {
		return `${newest.version} fails about as often as ${previous.version}.`;
	}
	return `${newest.version} failed in ${percent(now)} of its sessions, ${points > 0 ? "up" : "down"} from ${percent(was)} on ${previous.version}.`;
}

/** A version's rate, or "too few to call" under MIN_SESSIONS. */
export function versionRateLabel(version: VersionCount): string {
	return version.sessions < MIN_SESSIONS
		? "too few to call"
		: percent(version.failed / version.sessions);
}
