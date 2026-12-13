import { env, exports } from "cloudflare:workers";
import { MAX_ACTIVE_PER_LESSON } from "@onlooker/lesson-triggers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	BASE,
	lesson,
	type MintedMachine,
	mintMachine,
	push,
} from "../test-support/lessons.js";

const db = () => env.DB;

async function call(
	token: string,
	method: string,
	path: string,
	body?: unknown,
	raw?: string,
): Promise<Response> {
	return exports.default.fetch(`${BASE}${path}`, {
		method,
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${token}`,
		},
		body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
	});
}

async function owner(
	email: string,
): Promise<{ machine: MintedMachine; lessonId: string }> {
	const machine = await mintMachine(email);
	const l = lesson();
	expect((await push(machine.token, [l])).status).toBe(200);
	return { machine, lessonId: l.id };
}

/** The error envelope is { error: { code, message } }. */
async function code(response: Response): Promise<string> {
	const body = (await response.json()) as { error: { code: string } };
	return body.error.code;
}

const newTrigger = (lessonId: string, over: Record<string, unknown> = {}) => ({
	lesson_id: lessonId,
	kind: "file",
	pattern: "src/**",
	author: "person",
	...over,
});

async function create(
	token: string,
	lessonId: string,
	over: Record<string, unknown> = {},
): Promise<Response> {
	return call(
		token,
		"POST",
		"/machine/lesson-triggers",
		newTrigger(lessonId, over),
	);
}

beforeEach(async () => {
	await db().prepare("DELETE FROM lesson_triggers").run();
	await db().prepare("DELETE FROM lesson_feed").run();
	await db().prepare("DELETE FROM lessons").run();
	await db().prepare("DELETE FROM machine_tokens").run();
	await db().prepare("DELETE FROM sessions").run();
	await db().prepare("DELETE FROM users").run();
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("/machine/lesson-triggers", () => {
	it("POST then GET returns the trigger, owner-scoped", async () => {
		const a = await owner("a@example.com");
		const created = await create(a.machine.token, a.lessonId);
		expect(created.status).toBe(201);
		const { trigger } = (await created.json()) as {
			trigger: { id: string; pattern: string; revision: number };
		};
		expect(trigger.pattern).toBe("src/**");
		expect(trigger.revision).toBe(1);

		const listed = await call(
			a.machine.token,
			"GET",
			"/machine/lesson-triggers",
		);
		expect(listed.status).toBe(200);
		const body = (await listed.json()) as { triggers: { id: string }[] };
		expect(body.triggers.map((t) => t.id)).toEqual([trigger.id]);

		const b = await mintMachine("b@example.com");
		const other = await call(b.token, "GET", "/machine/lesson-triggers");
		expect(((await other.json()) as { triggers: unknown[] }).triggers).toEqual(
			[],
		);
	});

	it.each([
		["unknown kind", { kind: "regex" }, "invalid_trigger"],
		["unknown author", { author: "robot" }, "invalid_trigger"],
		["missing lesson_id", { lesson_id: undefined }, "invalid_trigger"],
		["a ./ file pattern", { pattern: "./schema.ts" }, "invalid_pattern"],
		["201 characters", { pattern: "a".repeat(201) }, "invalid_pattern"],
		[
			"a command with ;",
			{ kind: "command", pattern: "a;b" },
			"invalid_pattern",
		],
	])("POST refuses %s", async (_name, over, expected) => {
		const a = await owner("a@example.com");
		const response = await create(a.machine.token, a.lessonId, over);
		expect(response.status).toBe(400);
		expect(await code(response)).toBe(expected);
	});

	it("POST on bad JSON answers 400 invalid_trigger", async () => {
		const a = await owner("a@example.com");
		const response = await call(
			a.machine.token,
			"POST",
			"/machine/lesson-triggers",
			undefined,
			"{nope",
		);
		expect(response.status).toBe(400);
		expect(await code(response)).toBe("invalid_trigger");
	});

	it("POST on another account's lesson answers 404 lesson_not_found", async () => {
		const a = await owner("a@example.com");
		const b = await mintMachine("b@example.com");
		const response = await create(b.token, a.lessonId);
		expect(response.status).toBe(404);
		expect(await code(response)).toBe("lesson_not_found");
	});

	it.each([
		["not a ULID", "not-a-lesson"],
		["a lowercase ULID", "01kz45mkam734zs7jk24d2dk0r"],
		["a ULID with a padding space", " 01KZ45MKAM734ZS7JK24D2DK0R"],
	])("POST with a lesson_id that is %s answers 404 lesson_not_found", async (_name, lessonId) => {
		const a = await owner("a@example.com");
		const response = await create(a.machine.token, lessonId);
		expect(response.status).toBe(404);
		expect(await code(response)).toBe("lesson_not_found");
		const { n } = (await db()
			.prepare("SELECT count(*) AS n FROM lesson_triggers")
			.first()) as { n: number };
		expect(n).toBe(0);
	});

	it("the 21st active POST answers 409 trigger_limit", async () => {
		const a = await owner("a@example.com");
		for (let i = 0; i < MAX_ACTIVE_PER_LESSON; i++) {
			const r = await create(a.machine.token, a.lessonId, {
				pattern: `a${i}/**`,
			});
			expect(r.status).toBe(201);
		}
		const response = await create(a.machine.token, a.lessonId, {
			pattern: "over/**",
		});
		expect(response.status).toBe(409);
		expect(await code(response)).toBe("trigger_limit");
	});

	it("PATCH pattern bumps revision; PATCH status retires; PATCH {} is invalid_trigger", async () => {
		const a = await owner("a@example.com");
		const { trigger } = (await (
			await create(a.machine.token, a.lessonId)
		).json()) as { trigger: { id: string } };
		const path = `/machine/lesson-triggers/${trigger.id}`;

		const edited = await call(a.machine.token, "PATCH", path, {
			pattern: "lib/**",
		});
		expect(edited.status).toBe(200);
		const e = (
			(await edited.json()) as {
				trigger: { pattern: string; revision: number };
			}
		).trigger;
		expect(e.pattern).toBe("lib/**");
		expect(e.revision).toBe(2);

		const retired = await call(a.machine.token, "PATCH", path, {
			status: "retired",
		});
		expect(retired.status).toBe(200);
		const r = (
			(await retired.json()) as {
				trigger: { status: string; revision: number };
			}
		).trigger;
		expect(r.status).toBe("retired");
		expect(r.revision).toBe(2);

		for (const body of [{}, { nonsense: 1 }, { status: "gone" }]) {
			const response = await call(a.machine.token, "PATCH", path, body);
			expect(response.status).toBe(400);
			expect(await code(response)).toBe("invalid_trigger");
		}

		const bad = await call(a.machine.token, "PATCH", path, {
			pattern: "./x",
		});
		expect(bad.status).toBe(400);
		expect(await code(bad)).toBe("invalid_pattern");
	});

	it("PATCH another account's trigger answers 404 trigger_not_found", async () => {
		const a = await owner("a@example.com");
		const { trigger } = (await (
			await create(a.machine.token, a.lessonId)
		).json()) as { trigger: { id: string } };
		const b = await mintMachine("b@example.com");
		const response = await call(
			b.token,
			"PATCH",
			`/machine/lesson-triggers/${trigger.id}`,
			{ status: "retired" },
		);
		expect(response.status).toBe(404);
		expect(await code(response)).toBe("trigger_not_found");
	});

	it("a body over 4 KB answers 413 before parsing", async () => {
		const a = await owner("a@example.com");
		const response = await call(
			a.machine.token,
			"POST",
			"/machine/lesson-triggers",
			undefined,
			`{"x":"${"a".repeat(5000)}`,
		);
		expect(response.status).toBe(413);
		expect(await code(response)).toBe("trigger_too_large");
	});

	it("no refusal echoes the pattern", async () => {
		const MARK = "SECRETMARKER";
		const spies = [
			vi.spyOn(console, "log"),
			vi.spyOn(console, "warn"),
			vi.spyOn(console, "error"),
		];
		const a = await owner("a@example.com");
		const { trigger } = (await (
			await create(a.machine.token, a.lessonId)
		).json()) as { trigger: { id: string } };

		const responses = [
			await create(a.machine.token, a.lessonId, {
				kind: "command",
				pattern: `${MARK};x`,
			}),
			await create(a.machine.token, a.lessonId, {
				pattern: `./${MARK}`,
			}),
			await create(a.machine.token, a.lessonId, {
				pattern: MARK.repeat(30),
			}),
			await create(a.machine.token, a.lessonId, {
				kind: MARK,
				pattern: MARK,
			}),
			await call(
				a.machine.token,
				"PATCH",
				`/machine/lesson-triggers/${trigger.id}`,
				{ pattern: `./${MARK}` },
			),
			await call(
				a.machine.token,
				"POST",
				"/machine/lesson-triggers",
				undefined,
				`{${MARK}`,
			),
		];
		for (const response of responses) {
			expect(response.status).toBeGreaterThanOrEqual(400);
			expect(await response.text()).not.toContain(MARK);
		}
		for (const spy of spies) {
			expect(JSON.stringify(spy.mock.calls)).not.toContain(MARK);
		}
	});

	it("every route needs a machine token", async () => {
		const a = await owner("a@example.com");
		for (const [method, path] of [
			["GET", "/machine/lesson-triggers"],
			["POST", "/machine/lesson-triggers"],
			["PATCH", "/machine/lesson-triggers/01KZ45MKAM734ZS7JK24D2DK0R"],
		]) {
			const response = await call(
				a.machine.accessToken,
				method as string,
				path as string,
				method === "GET" ? undefined : {},
			);
			expect(response.status).toBe(401);
		}
	});
});
