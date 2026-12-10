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

export interface PluginHealth {
	name: string;
	weeks: PluginWeek[];
	installed_machines: number;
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
