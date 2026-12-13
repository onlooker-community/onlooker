import { env } from "cloudflare:workers";
import type { D1Database } from "@cloudflare/workers-types";
import { MAX_ACTIVE_PER_LESSON, ZTrigger } from "@onlooker/lesson-triggers";
import { beforeEach, describe, expect, it } from "vitest";
import { lesson, mintMachine, push } from "../test-support/lessons.js";
import {
	createTrigger,
	listTriggers,
	updateTrigger,
} from "./lesson-triggers.js";

const db = () => env.DB;
const NOW = new Date("2026-12-13T10:00:00.000Z");
const LATER = new Date("2026-12-13T11:00:00.000Z");

let userId: string;
let lessonId: string;

async function userIdFor(email: string): Promise<string> {
	const row = await db()
		.prepare("SELECT id FROM users WHERE email = ?")
		.bind(email)
		.first<{ id: string }>();
	return row?.id as string;
}

async function ownLesson(
	email: string,
	overrides: Record<string, unknown> = {},
): Promise<{ userId: string; lessonId: string }> {
	const machine = await mintMachine(email);
	const l = lesson(overrides);
	const res = await push(machine.token, [l]);
	expect(res.status).toBe(200);
	return { userId: await userIdFor(email), lessonId: l.id };
}

const input = (id: string, pattern = "src/**") => ({
	lesson_id: id,
	kind: "file" as const,
	pattern,
	author: "person" as const,
});

async function fill(count: number): Promise<void> {
	for (let i = 0; i < count; i++) {
		const r = await createTrigger(
			db(),
			userId,
			input(lessonId, `a${i}/**`),
			NOW,
		);
		expect(r.kind).toBe("created");
	}
}

async function activeCount(): Promise<number> {
	const row = await db()
		.prepare(
			"SELECT COUNT(*) AS n FROM lesson_triggers WHERE lesson_id = ? AND status = 'active'",
		)
		.bind(lessonId)
		.first<{ n: number }>();
	return row?.n ?? 0;
}

beforeEach(async () => {
	await db().prepare("DELETE FROM lesson_triggers").run();
	await db().prepare("DELETE FROM lesson_feed").run();
	await db().prepare("DELETE FROM lessons").run();
	await db().prepare("DELETE FROM machine_tokens").run();
	await db().prepare("DELETE FROM sessions").run();
	await db().prepare("DELETE FROM users").run();
	({ userId, lessonId } = await ownLesson("a@example.com"));
});

describe("createTrigger", () => {
	it("creates a trigger on your own lesson at revision 1, active, timing after", async () => {
		const r = await createTrigger(db(), userId, input(lessonId), NOW);

		expect(r.kind).toBe("created");
		if (r.kind !== "created") return;
		expect(ZTrigger.safeParse(r.trigger).success).toBe(true);
		expect(r.trigger).toMatchObject({
			lesson_id: lessonId,
			kind: "file",
			pattern: "src/**",
			timing: "after",
			status: "active",
			author: "person",
			revision: 1,
			created_at: NOW.toISOString(),
			updated_at: NOW.toISOString(),
		});
		expect(await listTriggers(db(), userId)).toEqual([r.trigger]);
	});

	it("refuses another account's lesson as lesson_not_found", async () => {
		const other = await ownLesson("b@example.com");

		const r = await createTrigger(db(), userId, input(other.lessonId), NOW);

		expect(r).toEqual({ kind: "lesson_not_found" });
		expect(await listTriggers(db(), other.userId)).toEqual([]);
	});

	it("refuses a lesson id that does not exist as lesson_not_found", async () => {
		const r = await createTrigger(
			db(),
			userId,
			input("01KZ45MKAM734ZS7JK24D2DZZZ"),
			NOW,
		);
		expect(r).toEqual({ kind: "lesson_not_found" });
	});

	it("a lesson gone between the ownership check and the insert is lesson_not_found", async () => {
		// The ownership probe answers yes, as it would have a moment before the
		// lesson was deleted; the INSERT then meets the foreign key.
		const real = db();
		const racing = {
			prepare(sql: string) {
				if (sql.includes("FROM lessons WHERE id = ? AND user_id = ?")) {
					return { bind: () => ({ first: async () => ({ ok: 1 }) }) };
				}
				return real.prepare(sql);
			},
		} as unknown as D1Database;

		const r = await createTrigger(
			racing,
			userId,
			input("01KZ45MKAM734ZS7JK24D2DZZZ"),
			NOW,
		);
		expect(r).toEqual({ kind: "lesson_not_found" });
		expect(await listTriggers(real, userId)).toEqual([]);
	});

	it("allows a trigger on your retracted lesson", async () => {
		const mine = await ownLesson("c@example.com", { status: "retracted" });

		const r = await createTrigger(db(), mine.userId, input(mine.lessonId), NOW);

		expect(r.kind).toBe("created");
	});

	it("the 21st active trigger on one lesson is refused as limit; a retired one doesn't count", async () => {
		await fill(MAX_ACTIVE_PER_LESSON);
		expect(
			await createTrigger(db(), userId, input(lessonId, "z/**"), NOW),
		).toEqual({ kind: "limit" });

		const [first] = await listTriggers(db(), userId);
		await updateTrigger(db(), userId, first.id, { status: "retired" }, LATER);

		const r = await createTrigger(db(), userId, input(lessonId, "z/**"), LATER);
		expect(r.kind).toBe("created");
	});

	// The check and the insert are one statement. With 19 active, three racing
	// creates would all read 19 if they were separate, and all insert.
	it("racing creates cannot exceed 20", async () => {
		await fill(MAX_ACTIVE_PER_LESSON - 1);

		const results = await Promise.all(
			["x", "y", "z"].map((p) =>
				createTrigger(db(), userId, input(lessonId, `${p}/**`), NOW),
			),
		);

		expect(results.filter((r) => r.kind === "created")).toHaveLength(1);
		expect(results.filter((r) => r.kind === "limit")).toHaveLength(2);
		expect(await activeCount()).toBe(MAX_ACTIVE_PER_LESSON);
	});
});

describe("updateTrigger", () => {
	async function one() {
		const r = await createTrigger(db(), userId, input(lessonId), NOW);
		if (r.kind !== "created") throw new Error("setup failed");
		return r.trigger;
	}

	it("a pattern change bumps revision; a status change does not", async () => {
		const t = await one();

		const p = await updateTrigger(
			db(),
			userId,
			t.id,
			{ pattern: "lib/**" },
			LATER,
		);
		expect(p.kind).toBe("updated");
		if (p.kind !== "updated") return;
		expect(p.trigger).toMatchObject({
			pattern: "lib/**",
			revision: 2,
			updated_at: LATER.toISOString(),
			created_at: NOW.toISOString(),
		});

		const s = await updateTrigger(
			db(),
			userId,
			t.id,
			{ status: "retired" },
			LATER,
		);
		expect(s.kind).toBe("updated");
		if (s.kind !== "updated") return;
		expect(s.trigger).toMatchObject({ status: "retired", revision: 2 });
	});

	it("sending the current pattern leaves revision at 1", async () => {
		const t = await one();

		const r = await updateTrigger(
			db(),
			userId,
			t.id,
			{ pattern: t.pattern },
			LATER,
		);

		expect(r.kind).toBe("updated");
		if (r.kind !== "updated") return;
		expect(r.trigger.revision).toBe(1);
	});

	it("re-activating a retired trigger at the limit is refused as limit", async () => {
		const t = await one();
		await updateTrigger(db(), userId, t.id, { status: "retired" }, NOW);
		await fill(MAX_ACTIVE_PER_LESSON);

		const r = await updateTrigger(
			db(),
			userId,
			t.id,
			{ status: "active" },
			LATER,
		);

		expect(r).toEqual({ kind: "limit" });
		expect(await activeCount()).toBe(MAX_ACTIVE_PER_LESSON);
	});

	it("re-activates a retired trigger when there is room", async () => {
		const t = await one();
		await updateTrigger(db(), userId, t.id, { status: "retired" }, NOW);

		const r = await updateTrigger(
			db(),
			userId,
			t.id,
			{ status: "active" },
			LATER,
		);

		expect(r.kind).toBe("updated");
	});

	it("an update that changes nothing about status works at the limit", async () => {
		await fill(MAX_ACTIVE_PER_LESSON);
		const [t] = await listTriggers(db(), userId);

		const r = await updateTrigger(
			db(),
			userId,
			t.id,
			{ pattern: "new/**" },
			LATER,
		);

		expect(r.kind).toBe("updated");
	});

	it("update of another account's trigger is not_found", async () => {
		const t = await one();
		const other = await ownLesson("b@example.com");

		const r = await updateTrigger(
			db(),
			other.userId,
			t.id,
			{ pattern: "x/**" },
			LATER,
		);

		expect(r).toEqual({ kind: "not_found" });
		expect((await listTriggers(db(), userId))[0].pattern).toBe("src/**");
	});
});

describe("listTriggers", () => {
	it("orders by lesson_id, then created_at", async () => {
		await createTrigger(db(), userId, input(lessonId, "b/**"), LATER);
		await createTrigger(db(), userId, input(lessonId, "a/**"), NOW);

		const list = await listTriggers(db(), userId);

		expect(list.map((t) => t.pattern)).toEqual(["a/**", "b/**"]);
	});
});

describe("cascade", () => {
	it("deleting the user removes their triggers", async () => {
		await createTrigger(db(), userId, input(lessonId), NOW);

		await db().prepare("DELETE FROM users WHERE id = ?").bind(userId).run();

		const row = await db()
			.prepare("SELECT COUNT(*) AS n FROM lesson_triggers")
			.first<{ n: number }>();
		expect(row?.n).toBe(0);
	});
});
