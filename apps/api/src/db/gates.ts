import type { D1Database } from "@cloudflare/workers-types";
import {
	emptyGateTally,
	GATES,
	type Gate,
	type GateTally,
	gateTallies,
	installedOnlookerPlugins,
} from "@onlooker/plugin-health";
import { windowWeeks } from "../utils/weeks.js";
import {
	type FailedSession,
	type PluginWindow,
	place,
	projectsOf,
	readMachines,
	readWindow,
	reporting,
} from "./plugin-health.js";

/**
 * What each gate decided, by week (ONL-371).
 *
 * The same twelve weeks, the same machines and the same bad-row rule as the
 * Plugins page, classified with @onlooker/plugin-health's gate map instead of
 * roles. Counts only: sentences and the four-week period are the web app's,
 * so wording can change without an API deploy.
 *
 * Events, not sessions, are the unit, because a gate decides per tool call.
 * `sessions` is sent per week so a week built on one busy session reads as
 * one. Sessions synced by a CLI older than 2.12.0 carry no per-type counts and
 * add nothing, as on the Plugins page.
 */

export const RECENT_HOLDS_LIMIT = 25;

export interface GateWeek extends GateTally {
	week_start: string;
	/** Sessions that carried any decision of the gate. */
	sessions: number;
}

export interface GateHealth {
	name: Gate;
	/** Twelve, oldest first; zeros for a week with no decisions. */
	weeks: GateWeek[];
	/** Live, reporting machines with the gate enabled in some scope. */
	installed_machines: number;
}

export interface RecentHold {
	machine_id: string;
	session_id: string;
	started_at: string;
	machine_name: string;
	projects: FailedSession["projects"];
	/** In GATES order; only gates that blocked or flagged something. */
	holds: { gate: Gate; blocked: number; flagged: number }[];
}

export interface GatesOverview {
	window: PluginWindow;
	/** Always all five, in GATES order. */
	gates: GateHealth[];
	/** Live machines with any inventory reported. */
	reporting_machines: number;
	/** Newest first, at most RECENT_HOLDS_LIMIT. */
	recent_holds: RecentHold[];
}

export async function readGatesOverview(
	db: D1Database,
	userId: string,
	at: { tz: string; now: Date },
): Promise<GatesOverview> {
	const weeks = windowWeeks(at.now, at.tz);
	const [rows, machineRows] = await Promise.all([
		readWindow(db, userId, weeks),
		readMachines(db, userId),
	]);
	const placed = place(rows, weeks, at.tz).map(({ week, row, byType }) => ({
		week,
		row,
		gates: gateTallies(byType),
	}));

	const byGate = new Map(
		GATES.map((name) => [
			name,
			new Map(
				weeks.map((week_start) => [
					week_start,
					{ week_start, sessions: 0, ...emptyGateTally() },
				]),
			),
		]),
	);
	for (const { week, gates } of placed) {
		for (const [name, tally] of gates) {
			const bucket = byGate.get(name)?.get(week);
			if (!bucket) continue;
			bucket.sessions += 1;
			bucket.blocked += tally.blocked;
			bucket.flagged += tally.flagged;
			bucket.passed += tally.passed;
			bucket.skipped += tally.skipped;
			bucket.overridden += tally.overridden;
			bucket.errored += tally.errored;
			bucket.checked += tally.checked;
		}
	}

	const live = reporting(machineRows);
	const perMachine = live.map(
		(machine) => new Set(installedOnlookerPlugins([machine.inventory])),
	);

	// Every machine, revoked ones included: a session outlives the credential
	// that reported it, and its row still deserves the machine's name.
	const names = new Map(machineRows.map((m) => [m.id, m.name]));
	const recent_holds = placed
		.map(({ row, gates }) => ({
			row,
			holds: GATES.flatMap((gate) => {
				const t = gates.get(gate);
				return t && t.blocked + t.flagged > 0
					? [{ gate, blocked: t.blocked, flagged: t.flagged }]
					: [];
			}),
		}))
		.filter(({ holds }) => holds.length > 0)
		.sort((a, b) => b.row.started_at.localeCompare(a.row.started_at))
		.slice(0, RECENT_HOLDS_LIMIT)
		.map(({ row, holds }) => ({
			machine_id: row.machine_id,
			session_id: row.session_id,
			started_at: row.started_at,
			machine_name: names.get(row.machine_id) ?? row.machine_id,
			projects: projectsOf(row.counts_by_project),
			holds,
		}));

	return {
		window: { start: weeks[0], weeks: weeks.length },
		gates: GATES.map((name) => ({
			name,
			weeks: [...(byGate.get(name)?.values() ?? [])],
			installed_machines: perMachine.filter((set) => set.has(name)).length,
		})),
		reporting_machines: live.length,
		recent_holds,
	};
}
