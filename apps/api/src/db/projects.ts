import type { D1Database } from "@cloudflare/workers-types";
import { listLessonProjectKeys } from "./lessons.js";
import { listProjectLabels } from "./project-labels.js";
import { readProjectCosts } from "./session-usage.js";

/**
 * One project as the Projects page lists it (ONL-209).
 *
 * A remote key means the same repository on every machine, so it has one row.
 * A root key hashes a local path, so it has one per machine.
 *
 * `basis` is null for a key known only from a lesson, which records none.
 */
export interface Project {
	project_key: string;
	basis: "remote" | "root" | null;
	machine_id: string | null;
	sessions: number;
	events: number;
	last_seen_at: string | null;
	/** Of `sessions`, the ones with token counts on record (ONL-343). */
	sessions_with_usage: number;
	/**
	 * Estimated USD at list prices for those sessions, split by event share,
	 * or null when none has usage on record. Never 0 for "unknown".
	 */
	cost: number | null;
	/** Whether some of its usage has no price, and so is not in `cost`. */
	cost_has_unpriced: boolean;
}

/** A project before its cost is added. */
type ProjectRow = Omit<
	Project,
	"sessions_with_usage" | "cost" | "cost_has_unpriced"
>;

/**
 * This user's projects, most recently seen first.
 *
 * Labels and lessons are read too, so a project does not vanish once its
 * sessions pass retention: the name is the user's, and a lesson filed under
 * the key should stay findable.
 */
export async function listProjects(
	db: D1Database,
	userId: string,
): Promise<Project[]> {
	const { results } = await db
		.prepare(
			`SELECT p.project_key, p.basis,
			        CASE p.basis WHEN 'root' THEN p.machine_id END AS machine_id,
			        COUNT(*) AS sessions,
			        SUM(p.event_count) AS events,
			        MAX(s.started_at) AS last_seen_at
			   FROM session_projects p
			   JOIN session_summaries s
			     ON s.machine_id = p.machine_id AND s.session_id = p.session_id
			  WHERE p.user_id = ?
			  GROUP BY p.project_key, p.basis,
			           CASE p.basis WHEN 'root' THEN p.machine_id END`,
		)
		.bind(userId)
		.all<ProjectRow>();

	const identity = (key: string, machineId: string | null) =>
		`${machineId ?? ""}\n${key}`;
	const seen = new Set(
		results.map((row) => identity(row.project_key, row.machine_id)),
	);
	const labeled: ProjectRow[] = (await listProjectLabels(db, userId))
		.filter((label) => !seen.has(identity(label.project_key, label.machine_id)))
		.map((label) => ({
			project_key: label.project_key,
			basis: label.machine_id === null ? "remote" : "root",
			machine_id: label.machine_id,
			sessions: 0,
			events: 0,
			last_seen_at: null,
		}));

	// By key, not identity: a lesson stores no machine, so its key is already
	// listed if any machine's sessions or any label hold it.
	const listed = new Set(
		[...results, ...labeled].map((row) => row.project_key),
	);
	const fromLessons: ProjectRow[] = (await listLessonProjectKeys(db, userId))
		.filter((key) => !listed.has(key))
		.map((key) => ({
			project_key: key,
			basis: null,
			machine_id: null,
			sessions: 0,
			events: 0,
			last_seen_at: null,
		}));

	// A project known only from a label or a lesson has no sessions, so no
	// cost: the same null as a project whose sessions carry no usage.
	const costs = await readProjectCosts(db, userId);

	// ISO timestamps sort as text. Never seen goes last, then by key so the
	// order is stable.
	return [...results, ...labeled, ...fromLessons]
		.sort(
			(a, b) =>
				(b.last_seen_at ?? "").localeCompare(a.last_seen_at ?? "") ||
				a.project_key.localeCompare(b.project_key) ||
				(a.machine_id ?? "").localeCompare(b.machine_id ?? ""),
		)
		.map((row) => {
			const cost = costs.get(identity(row.project_key, row.machine_id));
			return {
				...row,
				sessions_with_usage: cost?.sessions_with_usage ?? 0,
				cost: cost ? cost.usd : null,
				cost_has_unpriced: cost?.has_unpriced ?? false,
			};
		});
}
