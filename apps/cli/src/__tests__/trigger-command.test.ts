import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TTrigger } from "@onlooker/lesson-triggers";
import { describe, expect, it } from "vitest";
import { trigger } from "../commands/trigger";
import { writeConfig } from "../config";
import { CliError } from "../errors";
import { readTriggers, writeTriggers } from "../triggers";

const API = "https://api.onlooker.dev";
const LESSON = "01KZ45MKAM734ZS7JK24D2DK0R";
const TRIGGER = "01KZ45MKAM734ZS7JK24D2DK0S";

function linked(): NodeJS.ProcessEnv {
	const env = { ONLOOKER_DIR: mkdtempSync(join(tmpdir(), "onlooker-trg-")) };
	writeConfig({ apiBaseUrl: API, machineToken: "t" }, env);
	return env;
}

function stored(over: Partial<TTrigger> = {}): TTrigger {
	return {
		id: TRIGGER,
		lesson_id: LESSON,
		kind: "file",
		pattern: "src/posts/*.md",
		timing: "after",
		revision: 1,
		status: "active",
		author: "person",
		created_at: "2026-12-13T00:00:00.000Z",
		updated_at: "2026-12-13T00:00:00.000Z",
		...over,
	};
}

interface Seen {
	method: string;
	path: string;
	body: unknown;
}

/** Answers every request with one status and body, and records what it saw. */
function answering(
	status: number,
	body: unknown,
	seen: Seen[] = [],
): typeof fetch {
	return (async (input: string | URL | Request, init?: RequestInit) => {
		seen.push({
			method: init?.method ?? "GET",
			path: new URL(String(input)).pathname,
			body: init?.body ? JSON.parse(String(init.body)) : undefined,
		});
		return new Response(JSON.stringify(body), { status });
	}) as typeof fetch;
}

/** A git repo with these tracked files. */
function repo(files: string[]): string {
	const root = mkdtempSync(join(tmpdir(), "onlooker-trg-repo-"));
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: root, stdio: "ignore" });
	git("init", "-q");
	for (const file of files) {
		mkdirSync(join(root, file, ".."), { recursive: true });
		writeFileSync(join(root, file), "x\n");
	}
	git("add", ".");
	return root;
}

describe("trigger add", () => {
	it("add --file posts, writes through, and reports the dry-run count", async () => {
		const env = linked();
		const seen: Seen[] = [];
		const cwd = repo(["src/posts/a.md", "src/posts/b.md", "README.md"]);

		const text = await trigger(["add", LESSON, "--file", "src/posts/*.md"], {
			env,
			cwd,
			fetchImpl: answering(201, { trigger: stored() }, seen),
		});

		expect(seen).toEqual([
			{
				method: "POST",
				path: "/machine/lesson-triggers",
				body: {
					lesson_id: LESSON,
					kind: "file",
					pattern: "src/posts/*.md",
					author: "person",
				},
			},
		]);
		expect(readTriggers(env)?.triggers).toEqual([stored()]);
		expect(text).toContain("matches 2 tracked files here");
		expect(text).toContain("src/posts/a.md");
	});

	it("runs the dry run from a subdirectory against root-relative paths", async () => {
		const env = linked();
		const root = repo(["apps/web/src/a.ts", "apps/web/src/b.ts", "README.md"]);
		const text = await trigger(["add", LESSON, "--file", "apps/web/src/*.ts"], {
			env,
			cwd: join(root, "apps", "web"),
			fetchImpl: answering(201, {
				trigger: stored({ pattern: "apps/web/src/*.ts" }),
			}),
		});
		expect(text).toContain("matches 2 tracked files here");
		expect(text).toContain("apps/web/src/a.ts");
	});

	it("says so when a file pattern matches nothing here yet", async () => {
		const env = linked();
		const text = await trigger(["add", LESSON, "--file", "src/posts/*.md"], {
			env,
			cwd: repo(["README.md"]),
			fetchImpl: answering(201, { trigger: stored() }),
		});
		expect(text).toContain("matches 0 tracked files here");
		expect(text).toMatch(/matches nothing here yet/);
	});

	it("lists at most five of the matching files", async () => {
		const env = linked();
		const files = Array.from({ length: 7 }, (_, i) => `src/posts/${i}.md`);
		const text = await trigger(["add", LESSON, "--file", "src/posts/*.md"], {
			env,
			cwd: repo(files),
			fetchImpl: answering(201, { trigger: stored() }),
		});
		expect(text).toContain("matches 7 tracked files here");
		expect(text).toContain("src/posts/4.md");
		expect(text).not.toContain("src/posts/5.md");
	});

	it("add --command shows the words that must lead the command", async () => {
		const env = linked();
		const text = await trigger(["add", LESSON, "--command", "git push"], {
			env,
			fetchImpl: answering(201, {
				trigger: stored({ kind: "command", pattern: "git push" }),
			}),
		});
		expect(text).toMatch(/git push/);
		expect(text).toMatch(/starts with/);
	});

	it("add with both or neither flag is a CliError, and nothing is sent", async () => {
		const env = linked();
		const seen: Seen[] = [];
		const fetchImpl = answering(201, { trigger: stored() }, seen);
		for (const args of [
			["add", LESSON],
			["add", LESSON, "--file", "a", "--command", "b"],
			["add"],
		]) {
			await expect(trigger(args, { env, fetchImpl })).rejects.toBeInstanceOf(
				CliError,
			);
		}
		expect(seen).toEqual([]);
	});

	it("add --command takes every word after it as the pattern", async () => {
		const env = linked();
		const seen: Seen[] = [];
		await trigger(["add", LESSON, "--command", "pnpm", "generate:migrations"], {
			env,
			fetchImpl: answering(
				201,
				{
					trigger: stored({
						kind: "command",
						pattern: "pnpm generate:migrations",
					}),
				},
				seen,
			),
		});
		expect(seen[0]?.body).toMatchObject({
			kind: "command",
			pattern: "pnpm generate:migrations",
		});
	});

	it("add --file refuses a pattern the shell expanded into several paths, and sends nothing", async () => {
		const env = linked();
		const seen: Seen[] = [];
		const error = await trigger(
			["add", LESSON, "--file", "a/schema.ts", "b/schema.ts"],
			{ env, fetchImpl: answering(201, { trigger: stored() }, seen) },
		).catch((e: Error) => e);
		expect(error).toBeInstanceOf(CliError);
		expect((error as Error).message).toMatch(/Quote it/);
		expect((error as Error).message).not.toContain("schema.ts");
		expect(seen).toEqual([]);
	});

	it("the usage line says to quote the pattern", async () => {
		await expect(trigger(["add", LESSON], { env: linked() })).rejects.toThrow(
			/quote the pattern/,
		);
	});

	it("a reply of a timing this version does not know is not written, and says so", async () => {
		const env = linked();
		writeTriggers({ pulled_at: "", triggers: [stored()] }, env);
		const text = await trigger(["add", LESSON, "--command", "git push"], {
			env,
			fetchImpl: answering(201, {
				trigger: {
					...stored({
						id: "01KZ45MKAM734ZS7JK24D2DK0T",
						kind: "command",
						pattern: "git push",
					}),
					timing: "before",
				},
			}),
		});
		expect(text).toMatch(/cannot read the trigger it sent back/);
		// The file still reads, and holds only what it held.
		expect(readTriggers(env)?.triggers).toEqual([stored()]);
	});

	it("a reply that is not a trigger at all leaves the file readable", async () => {
		const env = linked();
		writeTriggers({ pulled_at: "", triggers: [stored()] }, env);
		const text = await trigger(["add", LESSON, "--command", "git push"], {
			env,
			fetchImpl: answering(201, { trigger: { id: 7 } }),
		});
		expect(text).toMatch(/not armed on this machine/);
		expect(readTriggers(env)?.triggers).toEqual([stored()]);
	});

	it("a reply with a key this version does not know is written without it", async () => {
		const env = linked();
		const saved = stored({ kind: "command", pattern: "git push" });
		await trigger(["add", LESSON, "--command", "git push"], {
			env,
			fetchImpl: answering(201, { trigger: { ...saved, owner: "someone" } }),
		});
		expect(readTriggers(env)?.triggers).toEqual([saved]);
	});

	it('add with "./x" is refused locally and nothing is sent', async () => {
		const env = linked();
		const seen: Seen[] = [];
		await expect(
			trigger(["add", LESSON, "--file", "./x"], {
				env,
				fetchImpl: answering(201, { trigger: stored() }, seen),
			}),
		).rejects.toBeInstanceOf(CliError);
		expect(seen).toEqual([]);
		expect(readTriggers(env)).toBeNull();
	});

	it("a refusal names neither the pattern nor the path", async () => {
		const env = linked();
		const error = await trigger(["add", LESSON, "--file", "./secret-dir"], {
			env,
			fetchImpl: answering(201, {}),
		}).catch((e: Error) => e);
		expect((error as Error).message).not.toContain("secret-dir");
	});

	it("add on someone else's lesson prints the lesson_not_found sentence", async () => {
		const env = linked();
		await expect(
			trigger(["add", LESSON, "--command", "git push"], {
				env,
				fetchImpl: answering(404, {
					error: { code: "lesson_not_found", message: "No such lesson" },
				}),
			}),
		).rejects.toThrow(
			"No lesson of yours has that id. Triggers can only point at lessons you wrote.",
		);
	});

	it("a corrupt local file is a warning after the server accepted the write", async () => {
		const env = linked();
		const path = join(env.ONLOOKER_DIR as string, "triggers", "triggers.json");
		mkdirSync(join(path, ".."), { recursive: true });
		writeFileSync(path, "{not json");
		const text = await trigger(["add", LESSON, "--command", "git push"], {
			env,
			fetchImpl: answering(201, {
				trigger: stored({ kind: "command", pattern: "git push" }),
			}),
		});
		expect(text).toMatch(/not saved on this machine/);
		expect(text).toMatch(/onlooker sync/);
	});
});

describe("trigger edit and retire", () => {
	it("edit and retire PATCH and update the local file", async () => {
		const env = linked();
		writeTriggers({ pulled_at: "", triggers: [stored()] }, env);
		const seen: Seen[] = [];

		await trigger(["edit", TRIGGER, "src/blog/*.md"], {
			env,
			fetchImpl: answering(
				200,
				{ trigger: stored({ pattern: "src/blog/*.md", revision: 2 }) },
				seen,
			),
		});
		expect(readTriggers(env)?.triggers[0]).toMatchObject({
			pattern: "src/blog/*.md",
			revision: 2,
		});

		await trigger(["retire", TRIGGER], {
			env,
			fetchImpl: answering(
				200,
				{ trigger: stored({ status: "retired", revision: 3 }) },
				seen,
			),
		});
		expect(readTriggers(env)?.triggers[0]).toMatchObject({
			status: "retired",
		});
		expect(seen).toEqual([
			{
				method: "PATCH",
				path: `/machine/lesson-triggers/${TRIGGER}`,
				body: { pattern: "src/blog/*.md" },
			},
			{
				method: "PATCH",
				path: `/machine/lesson-triggers/${TRIGGER}`,
				body: { status: "retired" },
			},
		]);
	});

	it("edit validates against the kind the local file holds, and sends nothing on a bad pattern", async () => {
		const env = linked();
		writeTriggers({ pulled_at: "", triggers: [stored()] }, env);
		const seen: Seen[] = [];
		await expect(
			trigger(["edit", TRIGGER, "./x"], {
				env,
				fetchImpl: answering(200, {}, seen),
			}),
		).rejects.toBeInstanceOf(CliError);
		expect(seen).toEqual([]);
	});

	it("edit with no local file refuses a pattern neither kind accepts, and sends nothing", async () => {
		const env = linked();
		const seen: Seen[] = [];
		for (const pattern of ["   ", "a".repeat(201), "* * * *"]) {
			await expect(
				trigger(["edit", TRIGGER, pattern], {
					env,
					fetchImpl: answering(200, {}, seen),
				}),
			).rejects.toBeInstanceOf(CliError);
		}
		expect(seen).toEqual([]);
	});

	it("edit with no local file names both kinds' reasons when neither accepts the pattern", async () => {
		const env = linked();
		const error = await trigger(["edit", TRIGGER, "* * * *"], {
			env,
			fetchImpl: answering(200, {}),
		}).catch((e: Error) => e);
		expect((error as Error).message).toMatch(/either kind/);
		expect((error as Error).message).toMatch(/As a file pattern/);
		expect((error as Error).message).toMatch(/as a command pattern/);
	});

	it("edit of a file trigger refuses several words, and sends nothing", async () => {
		const env = linked();
		writeTriggers({ pulled_at: "", triggers: [stored()] }, env);
		const seen: Seen[] = [];
		await expect(
			trigger(["edit", TRIGGER, "a/schema.ts", "b/schema.ts"], {
				env,
				fetchImpl: answering(200, {}, seen),
			}),
		).rejects.toThrow(/Quote it/);
		expect(seen).toEqual([]);
	});

	it("edit with no local record asks the API for the kind before taking several words", async () => {
		const env = linked();
		const seen: Seen[] = [];
		await expect(
			trigger(["edit", TRIGGER, "a/schema.ts", "b/schema.ts"], {
				env,
				fetchImpl: answering(200, { triggers: [stored()] }, seen),
			}),
		).rejects.toThrow(/Quote it/);
		expect(seen.map((s) => s.method)).toEqual(["GET"]);

		const command = stored({ kind: "command", pattern: "git push" });
		const sent: Seen[] = [];
		const fetchImpl = (async (
			input: string | URL | Request,
			init?: RequestInit,
		) => {
			sent.push({
				method: init?.method ?? "GET",
				path: new URL(String(input)).pathname,
				body: init?.body ? JSON.parse(String(init.body)) : undefined,
			});
			const body =
				init?.method === "PATCH"
					? { trigger: { ...command, pattern: "pnpm generate", revision: 2 } }
					: { triggers: [command] };
			return new Response(JSON.stringify(body), { status: 200 });
		}) as typeof fetch;
		await trigger(["edit", TRIGGER, "pnpm", "generate"], { env, fetchImpl });
		expect(sent.map((s) => s.method)).toEqual(["GET", "PATCH"]);
		expect(sent[1]?.body).toEqual({ pattern: "pnpm generate" });
	});

	it("edit of a file trigger shows the same dry run add does", async () => {
		const env = linked();
		writeTriggers({ pulled_at: "", triggers: [stored()] }, env);
		const text = await trigger(["edit", TRIGGER, "src/blog/*.md"], {
			env,
			cwd: repo(["src/blog/a.md", "README.md"]),
			fetchImpl: answering(200, {
				trigger: stored({ pattern: "src/blog/*.md", revision: 2 }),
			}),
		});
		expect(text).toContain("matches 1 tracked file here");
		expect(text).toContain("src/blog/a.md");
	});

	it("edit of a command trigger shows the words that must lead", async () => {
		const env = linked();
		const command = stored({ kind: "command", pattern: "git push" });
		writeTriggers({ pulled_at: "", triggers: [command] }, env);
		const text = await trigger(["edit", TRIGGER, "git", "pull"], {
			env,
			fetchImpl: answering(200, {
				trigger: { ...command, pattern: "git pull", revision: 2 },
			}),
		});
		expect(text).toMatch(/starts with: git pull/);
		expect(text).toMatch(/must lead the command/);
	});

	it("retire with a reply this version cannot read drops the local copy instead of leaving it armed", async () => {
		const env = linked();
		writeTriggers({ pulled_at: "", triggers: [stored()] }, env);
		const text = await trigger(["retire", TRIGGER], {
			env,
			fetchImpl: answering(200, {
				trigger: { ...stored({ status: "retired" }), timing: "before" },
			}),
		});
		expect(text).toMatch(/not armed on this machine/);
		expect(readTriggers(env)?.triggers).toEqual([]);
	});

	it("edit trims the pattern it sends", async () => {
		const env = linked();
		const seen: Seen[] = [];
		await trigger(["edit", TRIGGER, "  git push  "], {
			env,
			fetchImpl: answering(200, { trigger: stored() }, seen),
		});
		expect(seen[0].body).toEqual({ pattern: "git push" });
	});

	it("a trigger the API does not know prints the trigger_not_found sentence", async () => {
		const env = linked();
		await expect(
			trigger(["retire", TRIGGER], {
				env,
				fetchImpl: answering(404, {
					error: { code: "trigger_not_found", message: "No such trigger" },
				}),
			}),
		).rejects.toThrow("No trigger of yours has that id.");
	});

	it("the limit has its own sentence", async () => {
		const env = linked();
		await expect(
			trigger(["retire", TRIGGER], {
				env,
				fetchImpl: answering(409, {
					error: { code: "trigger_limit", message: "x" },
				}),
			}),
		).rejects.toThrow(/as many active triggers/);
	});
});

describe("trigger list", () => {
	const NOW = new Date("2026-12-13T12:00:00.000Z");

	function mirrored(env: NodeJS.ProcessEnv): void {
		const dir = join(env.ONLOOKER_DIR as string, "mirror");
		mkdirSync(dir, { recursive: true });
		const lesson = JSON.parse(
			readFileSync(join(__dirname, "fixtures", "lesson.json"), "utf8"),
		);
		writeFileSync(join(dir, `${lesson.id}.json`), JSON.stringify(lesson));
	}

	it("shows the claim's first line and the pull time; an unmirrored lesson says so", async () => {
		const env = linked();
		mirrored(env);
		const other = "01KZ45MKAM734ZS7JK24D2DK0T";
		writeTriggers(
			{
				pulled_at: "2026-12-13T10:00:00.000Z",
				triggers: [
					stored(),
					stored({
						id: "01KZ45MKAM734ZS7JK24D2DK0V",
						lesson_id: other,
						kind: "command",
						pattern: "git push",
						revision: 4,
						status: "retired",
					}),
				],
			},
			env,
		);

		const text = await trigger(["list"], { env, now: () => NOW });

		expect(text).toContain(TRIGGER);
		expect(text).toContain("src/posts/*.md");
		expect(text).toContain("Vite 5 drops a top-level await in a worker entry");
		expect(text).toContain("lesson not mirrored on this machine");
		expect(text).toContain("retired");
		expect(text).toContain("Pulled 2 hours ago");
	});

	it("finds a claim in a mirror that has not been migrated from pool/", async () => {
		const env = linked();
		const legacy = join(env.ONLOOKER_DIR as string, "pool");
		mkdirSync(legacy, { recursive: true });
		const lesson = JSON.parse(
			readFileSync(join(__dirname, "fixtures", "lesson.json"), "utf8"),
		);
		writeFileSync(join(legacy, `${lesson.id}.json`), JSON.stringify(lesson));
		writeTriggers({ pulled_at: "", triggers: [stored()] }, env);

		const text = await trigger(["list"], { env });
		expect(text).toContain("Vite 5 drops a top-level await in a worker entry");
		expect(text).not.toContain("not mirrored");
	});

	it("narrows to one lesson", async () => {
		const env = linked();
		writeTriggers(
			{
				pulled_at: "2026-12-13T11:59:30.000Z",
				triggers: [
					stored(),
					stored({
						id: "01KZ45MKAM734ZS7JK24D2DK0V",
						lesson_id: "01KZ45MKAM734ZS7JK24D2DK0T",
					}),
				],
			},
			env,
		);
		const text = await trigger(["list", LESSON], { env, now: () => NOW });
		expect(text).toContain(TRIGGER);
		expect(text).not.toContain("01KZ45MKAM734ZS7JK24D2DK0V");
		expect(text).toContain("Pulled just now");
	});

	it("says never pulled when there is no file, or only local writes", async () => {
		const env = linked();
		expect(await trigger(["list"], { env })).toContain(
			"Never pulled; run onlooker sync",
		);
		writeTriggers({ pulled_at: "", triggers: [stored()] }, env);
		expect(await trigger(["list"], { env })).toContain(
			"Never pulled; run onlooker sync",
		);
	});

	it("needs no link and no network", async () => {
		const env = { ONLOOKER_DIR: mkdtempSync(join(tmpdir(), "onlooker-trg-")) };
		expect(await trigger(["list"], { env })).toContain("Never pulled");
	});
});

describe("trigger", () => {
	it("an unlinked machine gets the link message", async () => {
		const env = { ONLOOKER_DIR: mkdtempSync(join(tmpdir(), "onlooker-trg-")) };
		await expect(
			trigger(["add", LESSON, "--command", "git push"], { env }),
		).rejects.toThrow(
			"This machine is not linked. Mint a token on the Machines page and run `onlooker link`.",
		);
		await expect(trigger(["retire", TRIGGER], { env })).rejects.toThrow(
			/not linked/,
		);
	});

	it("an unknown action names the ones there are", async () => {
		await expect(trigger(["frobnicate"], { env: linked() })).rejects.toThrow(
			/add, list, edit or retire/,
		);
	});
});
