import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TTrigger } from "@onlooker/lesson-triggers";
import { describe, expect, it } from "vitest";
import { playbook } from "../commands/playbook";
import { CliError } from "../errors";
import { triggersPath, writeTriggers } from "../triggers";

const FIXTURE = JSON.parse(
	readFileSync(join(__dirname, "fixtures", "lesson.json"), "utf8"),
);

const LESSON = "01KZ45MKAM734ZS7JK24D2DK0R";
const OTHER = "01KZ45MKAM734ZS7JK24D2DK0S";

/** An ONLOOKER_DIR whose mirror holds these lessons. */
function mirrored(lessons: unknown[]): NodeJS.ProcessEnv {
	const dir = mkdtempSync(join(tmpdir(), "onlooker-armed-"));
	mkdirSync(join(dir, "mirror"), { recursive: true });
	for (const lesson of lessons) {
		const { id } = lesson as { id: string };
		writeFileSync(join(dir, "mirror", `${id}.json`), JSON.stringify(lesson));
	}
	return { ONLOOKER_DIR: dir };
}

/** A real repository: `repo_root` comes from git, so `.git` alone is not enough. */
function repo(): string {
	const root = realpathSync(
		mkdtempSync(join(tmpdir(), "onlooker-armed-repo-")),
	);
	execFileSync("git", ["init", "-q", root], { stdio: "ignore" });
	return root;
}

function trigger(over: Partial<TTrigger> & Pick<TTrigger, "id">): TTrigger {
	return {
		lesson_id: LESSON,
		kind: "file",
		pattern: "**/schema.ts",
		timing: "after",
		revision: 1,
		status: "active",
		author: "person",
		created_at: "2026-12-13T10:00:00.000Z",
		updated_at: "2026-12-13T10:00:00.000Z",
		...over,
	} as TTrigger;
}

const T1 = "01KZ45MKAM734ZS7JK24D2DK1A";
const T2 = "01KZ45MKAM734ZS7JK24D2DK1B";

function armedOf(out: string) {
	return JSON.parse(out) as {
		armed_version: number;
		repo_root: string | null;
		lessons: {
			id: string;
			claim: string;
			triggers: {
				id: string;
				revision: number;
				kind: string;
				regex: string;
			}[];
		}[];
	};
}

describe("playbook --json --armed", () => {
	it("arms an active lesson whose stack cannot be told here", async () => {
		const env = mirrored([
			{
				...FIXTURE,
				id: LESSON,
				applies_to: { ...FIXTURE.applies_to, stack: ["database"] },
			},
		]);
		writeTriggers(
			{ pulled_at: "", triggers: [trigger({ id: T1, revision: 2 })] },
			env,
		);
		const cwd = repo();

		const armed = armedOf(
			await playbook({ env, cwd, json: true, armed: true }),
		);

		expect(armed.armed_version).toBe(1);
		expect(armed.repo_root).toBe(cwd);
		expect(armed.lessons).toHaveLength(1);
		expect(armed.lessons[0]?.id).toBe(LESSON);
		expect(armed.lessons[0]?.claim).toBe(FIXTURE.claim);
		expect(armed.lessons[0]?.triggers[0]).toMatchObject({
			id: T1,
			revision: 2,
			kind: "file",
		});
	});

	it("does not arm an excluded lesson", async () => {
		const env = mirrored([{ ...FIXTURE, id: LESSON, status: "retracted" }]);
		writeTriggers({ pulled_at: "", triggers: [trigger({ id: T1 })] }, env);

		const armed = armedOf(
			await playbook({ env, cwd: repo(), json: true, armed: true }),
		);

		expect(armed.lessons).toEqual([]);
	});

	it("does not arm a lesson with only retired triggers", async () => {
		const env = mirrored([{ ...FIXTURE, id: LESSON }]);
		writeTriggers(
			{
				pulled_at: "",
				triggers: [trigger({ id: T1, status: "retired" })],
			},
			env,
		);

		const armed = armedOf(
			await playbook({ env, cwd: repo(), json: true, armed: true }),
		);

		expect(armed.lessons).toEqual([]);
	});

	it("lists only active triggers, with compiled regexes that match the pattern's paths", async () => {
		const env = mirrored([
			{ ...FIXTURE, id: LESSON },
			{ ...FIXTURE, id: OTHER },
		]);
		writeTriggers(
			{
				pulled_at: "",
				triggers: [
					trigger({ id: T1, pattern: "**/schema.ts" }),
					trigger({ id: T2, status: "retired", pattern: "old.ts" }),
					trigger({
						id: "01KZ45MKAM734ZS7JK24D2DK1C",
						kind: "command",
						pattern: "git push *",
					}),
					// Belongs to a lesson that is not in the mirror: never listed.
					trigger({
						id: "01KZ45MKAM734ZS7JK24D2DK1D",
						lesson_id: "01KZ45MKAM734ZS7JK24D2DK0Z",
					}),
				],
			},
			env,
		);

		const armed = armedOf(
			await playbook({ env, cwd: repo(), json: true, armed: true }),
		);

		expect(armed.lessons.map((l) => l.id)).toEqual([LESSON]);
		const triggers = armed.lessons[0]?.triggers ?? [];
		expect(triggers.map((t) => t.id)).toEqual([
			T1,
			"01KZ45MKAM734ZS7JK24D2DK1C",
		]);
		const file = new RegExp(triggers[0]?.regex ?? "");
		expect(file.test("packages/db/src/schema.ts")).toBe(true);
		expect(file.test("schema.ts")).toBe(true);
		expect(file.test("src/schema.tsx")).toBe(false);
		const command = new RegExp(triggers[1]?.regex ?? "");
		expect(command.test("git push origin main")).toBe(true);
		expect(command.test("git pull")).toBe(false);
	});

	it("has an empty list and exits clean when there is no triggers.json", async () => {
		const env = mirrored([{ ...FIXTURE, id: LESSON }]);

		const armed = armedOf(
			await playbook({ env, cwd: repo(), json: true, armed: true }),
		);

		expect(armed.lessons).toEqual([]);
	});

	it("is empty with a null repo_root outside a git repository", async () => {
		const env = mirrored([{ ...FIXTURE, id: LESSON }]);
		writeTriggers({ pulled_at: "", triggers: [trigger({ id: T1 })] }, env);
		const cwd = mkdtempSync(join(tmpdir(), "onlooker-armed-nogit-"));

		const armed = armedOf(
			await playbook({ env, cwd, json: true, armed: true }),
		);

		expect(armed.repo_root).toBeNull();
		expect(armed.lessons).toEqual([]);
	});

	it("refuses a corrupt triggers.json, naming the path", async () => {
		const env = mirrored([{ ...FIXTURE, id: LESSON }]);
		mkdirSync(join(env.ONLOOKER_DIR as string, "triggers"), {
			recursive: true,
		});
		writeFileSync(triggersPath(env), "{ not json");

		const run = playbook({ env, cwd: repo(), json: true, armed: true });

		await expect(run).rejects.toBeInstanceOf(CliError);
		await expect(run).rejects.toThrow(triggersPath(env));
	});

	it("leaves plain playbook alone when triggers.json is corrupt", async () => {
		const env = mirrored([{ ...FIXTURE, id: LESSON }]);
		mkdirSync(join(env.ONLOOKER_DIR as string, "triggers"), {
			recursive: true,
		});
		writeFileSync(triggersPath(env), "{ not json");

		const out = await playbook({ env, cwd: repo(), json: true });

		expect(JSON.parse(out)).toHaveProperty("applies");
	});

	it("skips a trigger of a timing or kind this version does not know, and arms the others", async () => {
		const env = mirrored([{ ...FIXTURE, id: LESSON }]);
		mkdirSync(join(env.ONLOOKER_DIR as string, "triggers"), {
			recursive: true,
		});
		writeFileSync(
			triggersPath(env),
			JSON.stringify({
				pulled_at: "",
				triggers: [
					{ ...trigger({ id: T1 }), timing: "before" },
					{ ...trigger({ id: T2 }), kind: "prompt" },
					{ ...trigger({ id: "01KZ45MKAM734ZS7JK24D2DK1C" }), owner: "x" },
				],
			}),
		);

		const armed = armedOf(
			await playbook({ env, cwd: repo(), json: true, armed: true }),
		);

		expect(armed.lessons).toHaveLength(1);
		expect(armed.lessons[0]?.triggers.map((t) => t.id)).toEqual([
			"01KZ45MKAM734ZS7JK24D2DK1C",
		]);
	});

	it("hands over the claim's first line, cut to 200 characters", async () => {
		const long = `${"a".repeat(250)}\nsecond line`;
		const short = "Short claim\nsecond line";
		const env = mirrored([
			{ ...FIXTURE, id: LESSON, claim: long },
			{ ...FIXTURE, id: OTHER, claim: short },
		]);
		writeTriggers(
			{
				pulled_at: "",
				triggers: [trigger({ id: T1 }), trigger({ id: T2, lesson_id: OTHER })],
			},
			env,
		);

		const armed = armedOf(
			await playbook({ env, cwd: repo(), json: true, armed: true }),
		);
		const claims = Object.fromEntries(
			armed.lessons.map((l) => [l.id, l.claim]),
		);

		expect(claims[LESSON]).toBe(`${"a".repeat(200)}…`);
		expect(claims[OTHER]).toBe("Short claim");
	});

	it("refuses --armed without --json", async () => {
		const env = mirrored([]);

		await expect(
			playbook({ env, cwd: repo(), armed: true }),
		).rejects.toBeInstanceOf(CliError);
	});
});
