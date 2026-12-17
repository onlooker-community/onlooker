import type { Bucketed, QualityCounts } from "@onlooker/plugin-health";
import { apiClient } from "./client";
import type { InventoryScope } from "./machinesApi";

// The plugin pages' reads (ONL-327). Mirrors the types in
// apps/api/src/db/plugin-health.ts, the way sessionsApi.ts mirrors
// session-summaries.ts: no contract package backs these shapes, only
// packages/api-contract's cases, which both sides run.

export const PLUGIN_ENDPOINTS = {
	plugins: "/api/plugins",
	plugin: (name: string) => `/api/plugins/${encodeURIComponent(name)}`,
} as const;

export interface PluginWeek {
	/** The Monday the week starts on, in the reader's zone: "2026-09-14". */
	week_start: string;
	sessions: number;
	failed_sessions: number;
}

export interface PluginWindow {
	start: string;
	weeks: number;
}

/**
 * One week's successful runs of a plugin, every kind summed (ONL-368):
 * counts, which lib/pluginSpeed.ts estimates from.
 */
export interface TimingWeek extends Bucketed {
	week_start: string;
}

export interface PluginHealth {
	name: string;
	weeks: PluginWeek[];
	installed_machines: number;
	/**
	 * Twelve weeks oldest first, or null when no session carried a timed run:
	 * the plugin reports no durations, or timing is off. Never zeros. Absent
	 * from an API older than ONL-368, which reads the same as null.
	 */
	timing?: TimingWeek[] | null;
}

/** One machine's runs in the last four weeks. */
export interface MachineTiming extends Bucketed {
	machine_id: string;
	machine_name: string;
	/** Newest first. */
	versions: string[];
}

/** A session's longest single run. */
export interface SlowRun {
	machine_id: string;
	session_id: string;
	started_at: string;
	machine_name: string;
	projects: { key: string; basis: "remote" | "root" }[];
	max_ms: number;
}

export interface PluginTimingDetail {
	weeks: TimingWeek[];
	machines: MachineTiming[];
	slowest: SlowRun[];
}

/**
 * One week of how tribunal or assayer judged work (ONL-374): the quality
 * metrics its sessions sent, summed, and how many sessions sent any. Three
 * metrics aren't sums: tribunal.iterations.max and tribunal.threshold.max are
 * the week's largest, and tribunal.threshold.min its smallest. An empty week
 * is sessions 0 and counts {}.
 */
export interface QualityWeek {
	week_start: string;
	sessions: number;
	counts: QualityCounts;
}

/** Twelve weeks oldest first, every week present. lib/quality.ts words it. */
export interface PluginQuality {
	weeks: QualityWeek[];
}

export interface PluginsOverview {
	window: PluginWindow;
	plugins: PluginHealth[];
	unclassified: string[];
	silent: string[];
}

export interface FailedSession {
	machine_id: string;
	session_id: string;
	started_at: string;
	failed: number;
	machine_name: string;
	projects: { key: string; basis: "remote" | "root" }[];
	/** Null when the session's version wasn't recorded. */
	versions: string[] | null;
}

/** One version's sessions in the window (ONL-331). */
export interface VersionCount {
	/** Null for the sessions whose version wasn't recorded. */
	version: string | null;
	sessions: number;
	failed: number;
	first_seen: string;
	last_seen: string;
}

export interface MachineVersions {
	machine_id: string;
	machine_name: string;
	inventory_at: string;
	scopes: InventoryScope[];
}

export interface PluginDetail {
	name: string;
	window: PluginWindow;
	weeks: PluginWeek[];
	failed_sessions: FailedSession[];
	/** Newest first, unknown last: the API's order, which the page keeps. */
	versions: VersionCount[];
	machines: MachineVersions[];
	reporting_machines: number;
	/** Null or absent on the same terms as PluginHealth's `timing`. */
	timing?: PluginTimingDetail | null;
	/**
	 * Only for the plugins in QUALITY_PLUGINS, and absent for every other.
	 * Null when no session sent quality data in the twelve weeks: the switch
	 * is off, or it's on and nothing was judged. The API can't tell those
	 * apart, so the page's copy names both. Absent from an API older than
	 * ONL-374, which reads the same as null.
	 */
	quality?: PluginQuality | null;
}

const withTz = (path: string, tz: string) =>
	`${path}?tz=${encodeURIComponent(tz)}`;

export function listPlugins(tz: string): Promise<PluginsOverview> {
	return apiClient.get<PluginsOverview>(withTz(PLUGIN_ENDPOINTS.plugins, tz));
}

/** An unknown plugin, or someone else's, rejects with AuthApiError status 404. */
export function getPlugin(name: string, tz: string): Promise<PluginDetail> {
	return apiClient.get<PluginDetail>(withTz(PLUGIN_ENDPOINTS.plugin(name), tz));
}
