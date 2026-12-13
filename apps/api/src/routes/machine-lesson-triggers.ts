import {
	isUlid,
	validatePattern,
	ZTriggerAuthor,
	ZTriggerKind,
	ZTriggerStatus,
} from "@onlooker/lesson-triggers";
import {
	createTrigger,
	listTriggers,
	updateTrigger,
} from "../db/lesson-triggers.js";
import { requireMachineToken } from "../middleware/machine-auth.js";
import type { RouteParams, WorkerEnv } from "../types";
import { ApiError } from "../types";

/**
 * A trigger body is a lesson id, a kind, a pattern of at most 200 characters
 * and an author: well under 1 KB. 4 KB bounds what is read and parsed.
 */
const MAX_TRIGGER_BYTES = 4 * 1024;

/**
 * Read the body as a JSON object. The byte cap is measured before parsing, and
 * no error here says anything about the body: a pattern is whatever a person
 * typed, and a message can reach a log.
 */
async function readObject(request: Request): Promise<Record<string, unknown>> {
	const raw = await request.text();
	if (new TextEncoder().encode(raw).length > MAX_TRIGGER_BYTES) {
		throw new ApiError(413, "trigger_too_large", "Trigger is too large");
	}
	let body: unknown;
	try {
		body = JSON.parse(raw);
	} catch {
		throw new ApiError(400, "invalid_trigger", "Trigger must be JSON");
	}
	if (body === null || typeof body !== "object" || Array.isArray(body)) {
		throw new ApiError(400, "invalid_trigger", "Trigger must be an object");
	}
	return body as Record<string, unknown>;
}

function checkPattern(kind: string, raw: unknown): string {
	if (typeof raw !== "string") {
		throw new ApiError(400, "invalid_trigger", "pattern must be a string");
	}
	const result = validatePattern(kind as "file" | "command", raw);
	if (!result.ok) throw new ApiError(400, "invalid_pattern", result.reason);
	return result.pattern;
}

/** GET /machine/lesson-triggers: every trigger this account has. */
export async function handleListLessonTriggers(
	request: Request,
	env: WorkerEnv,
): Promise<Response> {
	const { userId } = await requireMachineToken(request, env);
	return Response.json({ triggers: await listTriggers(env.DB, userId) });
}

/** POST /machine/lesson-triggers */
export async function handleCreateLessonTrigger(
	request: Request,
	env: WorkerEnv,
): Promise<Response> {
	const { userId } = await requireMachineToken(request, env);
	const body = await readObject(request);

	const kind = ZTriggerKind.safeParse(body.kind);
	const author = ZTriggerAuthor.safeParse(body.author);
	if (
		typeof body.lesson_id !== "string" ||
		body.lesson_id === "" ||
		!kind.success ||
		!author.success
	) {
		throw new ApiError(
			400,
			"invalid_trigger",
			"A trigger needs lesson_id, kind, pattern and author",
		);
	}
	const pattern = checkPattern(kind.data, body.pattern);
	// Every lesson id is a ULID, so anything else names no lesson. Answered
	// before the store, the same way a missing lesson is.
	if (!isUlid(body.lesson_id)) {
		throw new ApiError(404, "lesson_not_found", "No such lesson");
	}

	const result = await createTrigger(
		env.DB,
		userId,
		{
			lesson_id: body.lesson_id,
			kind: kind.data,
			pattern,
			author: author.data,
		},
		new Date(),
	);
	if (result.kind === "lesson_not_found") {
		throw new ApiError(404, "lesson_not_found", "No such lesson");
	}
	if (result.kind === "limit") {
		throw new ApiError(
			409,
			"trigger_limit",
			"This lesson has as many active triggers as it can take",
		);
	}
	return Response.json({ trigger: result.trigger }, { status: 201 });
}

/** PATCH /machine/lesson-triggers/:id */
export async function handlePatchLessonTrigger(
	request: Request,
	env: WorkerEnv,
	params: RouteParams,
): Promise<Response> {
	const { userId } = await requireMachineToken(request, env);
	const body = await readObject(request);

	// Only the two fields a client may change count. A patch with neither would
	// reach the store as a write that touches nothing but updated_at.
	const hasPattern = body.pattern !== undefined;
	const hasStatus = body.status !== undefined;
	if (!hasPattern && !hasStatus) {
		throw new ApiError(
			400,
			"invalid_trigger",
			"A patch needs a pattern or a status",
		);
	}
	const patch: Parameters<typeof updateTrigger>[3] = {};
	if (hasStatus) {
		const status = ZTriggerStatus.safeParse(body.status);
		if (!status.success) {
			throw new ApiError(400, "invalid_trigger", "Unknown status");
		}
		patch.status = status.data;
	}

	// A pattern is checked against the kind the trigger already has, so the
	// kind has to be read, scoped to the caller: someone else's is not found.
	const existing = (await listTriggers(env.DB, userId)).find(
		(t) => t.id === params.id,
	);
	if (!existing) {
		throw new ApiError(404, "trigger_not_found", "No such trigger");
	}
	if (hasPattern) patch.pattern = checkPattern(existing.kind, body.pattern);

	const result = await updateTrigger(
		env.DB,
		userId,
		existing.id,
		patch,
		new Date(),
	);
	if (result.kind === "not_found") {
		throw new ApiError(404, "trigger_not_found", "No such trigger");
	}
	if (result.kind === "limit") {
		throw new ApiError(
			409,
			"trigger_limit",
			"This lesson has as many active triggers as it can take",
		);
	}
	return Response.json({ trigger: result.trigger });
}
