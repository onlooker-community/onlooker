import type { D1Database, D1Result } from "@cloudflare/workers-types";
import {
	MAX_ACTIVE_PER_LESSON,
	type TTrigger,
	type TTriggerAuthor,
	type TTriggerKind,
	type TTriggerStatus,
	ZTrigger,
} from "@onlooker/lesson-triggers";
import { newUlid } from "../utils/ulid.js";
import { isOwnLesson } from "./lessons.js";

const COLUMNS =
	"id, lesson_id, kind, pattern, timing, revision, status, author, created_at, updated_at";

// A row read back is parsed rather than cast: the table stores plain text, and
// ZTrigger is what the routes and the CLI promise to send.
function toTrigger(row: unknown): TTrigger {
	return ZTrigger.parse(row);
}

/** Every trigger this user has, grouped by lesson in the order they were made. */
export async function listTriggers(
	db: D1Database,
	userId: string,
): Promise<TTrigger[]> {
	const { results } = await db
		.prepare(
			`SELECT ${COLUMNS} FROM lesson_triggers
			  WHERE user_id = ?
			  ORDER BY lesson_id, created_at, id`,
		)
		.bind(userId)
		.all();
	return results.map(toTrigger);
}

export type CreateResult =
	| { kind: "created"; trigger: TTrigger }
	| { kind: "lesson_not_found" }
	| { kind: "limit" };

/**
 * Add a trigger to one of this user's lessons.
 *
 * The limit check is part of the INSERT, not a read ahead of it. Two creates
 * that each counted 19 before either inserted would both succeed; as one
 * statement, D1 serializes them and the second sees 20.
 *
 * Ownership is asked of db/lessons.ts first, since only it and db/pool.ts may
 * query the lessons table. Splitting that check out is safe: a lesson's owner
 * never changes, and a lesson deleted in between fails the INSERT's foreign
 * key, which answers the same as a lesson that was never there.
 * A retracted lesson still takes triggers - the owner may be tidying one.
 *
 * Input is trusted: the route has already checked the pattern and the enums.
 */
export async function createTrigger(
	db: D1Database,
	userId: string,
	input: {
		lesson_id: string;
		kind: TTriggerKind;
		pattern: string;
		author: TTriggerAuthor;
	},
	now: Date,
): Promise<CreateResult> {
	if (!(await isOwnLesson(db, userId, input.lesson_id))) {
		return { kind: "lesson_not_found" };
	}

	const id = newUlid(now);
	const at = now.toISOString();
	let result: D1Result;
	try {
		result = await db
			.prepare(
				`INSERT INTO lesson_triggers
				   (id, user_id, lesson_id, kind, pattern, timing, status, author, revision, created_at, updated_at)
				 SELECT ?1, ?2, ?3, ?4, ?5, 'after', 'active', ?6, 1, ?7, ?7
				  WHERE (SELECT COUNT(*) FROM lesson_triggers
				          WHERE lesson_id = ?3 AND user_id = ?2 AND status = 'active') < ?8`,
			)
			.bind(
				id,
				userId,
				input.lesson_id,
				input.kind,
				input.pattern,
				input.author,
				at,
				MAX_ACTIVE_PER_LESSON,
			)
			.run();
	} catch (error) {
		if (isForeignKeyViolation(error)) return { kind: "lesson_not_found" };
		throw error;
	}

	if (result.meta.changes === 0) return { kind: "limit" };

	const row = await db
		.prepare(`SELECT ${COLUMNS} FROM lesson_triggers WHERE id = ?`)
		.bind(id)
		.first();
	return { kind: "created", trigger: toTrigger(row) };
}

// SQLite's text for the one failure the create expects: the lesson went away
// between the ownership check and the INSERT.
function isForeignKeyViolation(error: unknown): boolean {
	return (
		error instanceof Error &&
		error.message.includes("FOREIGN KEY constraint failed")
	);
}

export type UpdateResult =
	| { kind: "updated"; trigger: TTrigger }
	| { kind: "not_found" }
	| { kind: "limit" };

/**
 * Change a trigger's pattern, its status, or both.
 *
 * A pattern change bumps `revision`, which is what tells a client its cached
 * compile of the pattern is stale; a status change does not. Bringing a
 * retired trigger back to active carries the same limit check as a create, in
 * the same statement, for the same reason.
 */
export async function updateTrigger(
	db: D1Database,
	userId: string,
	id: string,
	patch: { pattern?: string; status?: TTriggerStatus },
	now: Date,
): Promise<UpdateResult> {
	const at = now.toISOString();
	const result = await db
		.prepare(
			`UPDATE lesson_triggers
			    SET revision = CASE WHEN ?3 IS NOT NULL AND pattern <> ?3
			                        THEN revision + 1 ELSE revision END,
			        pattern = COALESCE(?3, pattern),
			        status = COALESCE(?4, status),
			        updated_at = ?5
			  WHERE id = ?1 AND user_id = ?2
			    AND (status = 'active'
			         OR COALESCE(?4, status) <> 'active'
			         OR (SELECT COUNT(*) FROM lesson_triggers t
			              WHERE t.lesson_id = lesson_triggers.lesson_id
			                AND t.user_id = ?2 AND t.status = 'active') < ?6)`,
		)
		.bind(
			id,
			userId,
			patch.pattern ?? null,
			patch.status ?? null,
			at,
			MAX_ACTIVE_PER_LESSON,
		)
		.run();

	const row = await db
		.prepare(
			`SELECT ${COLUMNS} FROM lesson_triggers WHERE id = ? AND user_id = ?`,
		)
		.bind(id, userId)
		.first();
	if (!row) return { kind: "not_found" };
	if (result.meta.changes === 0) return { kind: "limit" };
	return { kind: "updated", trigger: toTrigger(row) };
}
