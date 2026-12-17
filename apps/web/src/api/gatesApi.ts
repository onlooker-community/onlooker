import type { Gate, GateTally } from "@onlooker/plugin-health";
import { apiClient } from "./client";
import type { PluginWindow } from "./pluginsApi";

// The Gates page's read (ONL-371). Mirrors the types in
// apps/api/src/db/gates.ts, as pluginsApi.ts mirrors plugin-health.ts: no
// contract package backs these shapes, only packages/api-contract's cases,
// which both sides run.

export const GATES_ENDPOINT = "/api/gates";

export interface GateWeek extends GateTally {
	/** The Monday the week starts on, in the reader's zone: "2026-09-14". */
	week_start: string;
	/** Sessions that carried any decision of the gate. */
	sessions: number;
}

export interface GateHealth {
	name: Gate;
	/** Twelve, oldest first. */
	weeks: GateWeek[];
	installed_machines: number;
}

export interface RecentHold {
	machine_id: string;
	session_id: string;
	started_at: string;
	machine_name: string;
	projects: { key: string; basis: "remote" | "root" }[];
	/** In the page's gate order; only gates that blocked or flagged. */
	holds: { gate: Gate; blocked: number; flagged: number }[];
}

export interface GatesOverview {
	window: PluginWindow;
	/** Always all five, in GATES order. */
	gates: GateHealth[];
	reporting_machines: number;
	/** Newest first, at most 25. */
	recent_holds: RecentHold[];
}

export function getGates(tz: string): Promise<GatesOverview> {
	return apiClient.get<GatesOverview>(
		`${GATES_ENDPOINT}?tz=${encodeURIComponent(tz)}`,
	);
}
