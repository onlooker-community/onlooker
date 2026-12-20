import { execFileSync } from "node:child_process";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sync } from "../commands/sync";
import { toolUsage as toolUsageCommand } from "../commands/tool-usage";
import {
	type CliConfig,
	readConfig,
	readStoredConfig,
	writeConfig,
} from "../config";
import { parseLesson } from "../lessons";
import { projectKey } from "../project-key";
import { lessonDigest, readPushed } from "../pushed";
import * as transcripts from "../transcripts";
import { readTriggers } from "../triggers";
import { stripSgr } from "../ui";

const FIXTURE_PATH = join(__dirname, "fixtures", "lesson.json");

function linked(): NodeJS.ProcessEnv {
	const env = { ONLOOKER_DIR: mkdtempSync(join(tmpdir(), "onlooker-sync-")) };
	writeConfig(
		{ apiBaseUrl: "https://api.onlooker.dev", machineToken: "tok" },
		env,
	);
	return env;
}

function withLessons(env: NodeJS.ProcessEnv, count: number): void {
	const dir = join(
		env.ONLOOKER_DIR as string,
		"librarian",
		"4c1de90ab372",
		"lessons",
		"approved",
	);
	mkdirSync(dir, { recursive: true });
	for (let i = 0; i < count; i++)
		cpSync(FIXTURE_PATH, join(dir, `lesson-${i}.json`));
}

/**
 * A 200 that answers for every lesson it was sent, the way the API does: one
 * result per lesson, carrying the id that was actually pushed.
 *
 * The outcomes are applied in order and anything past the end of the list comes
 * back `created`. Echoing the sent ids rather than inventing them is what makes
 * these stubs honest - a stub that answers for lessons nobody sent, or answers
 * for none of them, is now a failure, and it should be.
 */
const pushes = (outcomes: Array<{ outcome: string; error?: string }> = []) =>
	vi.fn().mockImplementation(async (_url, init) => ({
		ok: true,
		status: 200,
		json: async () => ({
			results: (JSON.parse(init.body).lessons as Array<{ id: string }>).map(
				(lesson, index) => ({
					id: lesson.id,
					outcome: outcomes[index]?.outcome ?? "created",
					error: outcomes[index]?.error,
				}),
			),
		}),
	}));

/**
 * A fetch stub that routes by path: inventory, sessions, the delta read, and
 * the push.
 *
 * sync now makes four different kinds of request, so a stub that answers
 * every URL with a push-shaped body feeds the delta reader (or the sessions
 * reporter) a response it cannot use. Defaults answer success with nothing
 * waiting, and a test overrides only the leg it is about.
 */
const routed = (
	over: {
		inventory?: unknown;
		sessions?: unknown;
		pull?: unknown;
		push?: unknown;
		labels?: unknown;
		titles?: unknown;
		usage?: unknown;
		tools?: unknown;
		triggers?: unknown;
	} = {},
) =>
	vi.fn().mockImplementation(async (url: unknown, init: { body: string }) => {
		const path = String(url);
		if (path.endsWith("/machine/session-tools")) {
			return (
				over.tools ?? {
					ok: true,
					status: 200,
					json: async () => ({ cleared: 3 }),
				}
			);
		}
		if (path.endsWith("/machine/session-usage")) {
			return (
				over.usage ?? {
					ok: true,
					status: 200,
					json: async () => ({ cleared: 3 }),
				}
			);
		}
		if (path.endsWith("/machine/lesson-triggers")) {
			return (
				over.triggers ?? {
					ok: true,
					status: 200,
					json: async () => ({ triggers: [] }),
				}
			);
		}
		if (path.endsWith("/machine/session-titles")) {
			return (
				over.titles ?? {
					ok: true,
					status: 200,
					json: async () => ({ cleared: 2 }),
				}
			);
		}
		if (path.endsWith("/machine/project-labels")) {
			return (
				over.labels ?? {
					ok: true,
					status: 200,
					json: async () =>
						init.body ? { stored: 1, skipped: 0 } : { deleted: 1 },
				}
			);
		}
		if (path.endsWith("/machine/inventory")) {
			return (
				over.inventory ?? {
					ok: true,
					status: 200,
					json: async () => ({ ok: true }),
				}
			);
		}
		if (path.endsWith("/machine/sessions")) {
			return (
				over.sessions ?? {
					ok: true,
					status: 200,
					json: async () => ({ ok: true }),
				}
			);
		}
		if (path.includes("since=")) {
			return (
				over.pull ?? {
					ok: true,
					status: 200,
					json: async () => ({ lessons: [], cursor: 0, has_more: false }),
				}
			);
		}
		return (
			over.push ?? {
				ok: true,
				status: 200,
				json: async () => ({
					results: (JSON.parse(init.body).lessons as Array<{ id: string }>).map(
						(l) => ({ id: l.id, outcome: "created" }),
					),
				}),
			}
		);
	});

const accepts = () => routed();

/** Which of sync's requests a URL is. */
const leg = (
	url: string,
):
	| "inventory"
	| "sessions"
	| "labels"
	| "titles"
	| "usage"
	| "tools"
	| "triggers"
	| "pull"
	| "push" => {
	if (url.endsWith("/machine/session-usage")) return "usage";
	if (url.endsWith("/machine/session-tools")) return "tools";
	if (url.endsWith("/machine/lesson-triggers")) return "triggers";
	if (url.endsWith("/machine/session-titles")) return "titles";
	if (url.endsWith("/machine/project-labels")) return "labels";
	if (url.endsWith("/machine/inventory")) return "inventory";
	if (url.endsWith("/machine/sessions")) return "sessions";
	return url.includes("since=") ? "pull" : "push";
};

/**
 * Every lesson push a stub received, ignoring the inventory report.
 *
 * `sync` contacts the API twice now - once to report what this machine runs,
 * once to push lessons - so "was fetch called" no longer answers "were any
 * lessons sent". These tests mean the second question.
 */
type FetchCall = [url: unknown, init: { body: string; method?: string }];

const lessonPushes = (fetchImpl: {
	mock: { calls: unknown[][] };
}): FetchCall[] =>
	fetchImpl.mock.calls.filter(([url]) =>
		String(url).endsWith("/lessons"),
	) as FetchCall[];

/** A config dir whose installed_plugins.json names `ids`. */
function withPlugins(env: NodeJS.ProcessEnv, ids: string[]): NodeJS.ProcessEnv {
	const dir = mkdtempSync(join(tmpdir(), "onlooker-sync-cfg-"));
	mkdirSync(join(dir, "plugins"), { recursive: true });
	writeFileSync(
		join(dir, "plugins", "installed_plugins.json"),
		JSON.stringify({
			version: 1,
			plugins: Object.fromEntries(
				ids.map((id) => [
					id,
					[{ scope: "user", projectPath: null, version: "1.0.0" }],
				]),
			),
		}),
	);
	env.CLAUDE_CONFIG_DIR = dir;
	return env;
}

/** Answers 200 to the inventory report and defers lessons to `onLessons`. */
const reportsAnd = (
	onLessons: (url: unknown, init: unknown) => Promise<unknown>,
) =>
	vi
		.fn()
		.mockImplementation(async (url: unknown, init: unknown) =>
			String(url).endsWith("/machine/inventory")
				? { ok: true, status: 200, json: async () => ({ ok: true }) }
				: onLessons(url, init),
		);

/** A 200 whose body is `{ results: [...] }` verbatim, whatever was sent. */
const answers = (results: unknown) =>
	vi.fn().mockResolvedValue({
		ok: true,
		status: 200,
		json: async () => ({ results }),
	});

describe("sync", () => {
	it("refuses to run before the machine is linked", async () => {
		const env = {
			ONLOOKER_DIR: mkdtempSync(join(tmpdir(), "onlooker-unlinked-")),
		};
		await expect(sync({ env, fetchImpl: accepts() })).rejects.toThrow(
			/onlooker link/,
		);
	});

	// The common path until the ecosystem's promotion step ships. Exiting
	// successfully with a clear sentence is the correct behavior, not an edge
	// case - and it must not look like a failure.
	it("succeeds with nothing to do when no lesson is approved", async () => {
		const env = linked();
		mkdirSync(join(env.ONLOOKER_DIR as string, "librarian"), {
			recursive: true,
		});
		const fetchImpl = accepts();
		const message = await sync({ env, fetchImpl });
		expect(message).toMatch(/no lessons to send/i);
		expect(lessonPushes(fetchImpl)).toHaveLength(0);
	});

	it("says the lesson pipeline has never run when no key has a lessons dir", async () => {
		const env = linked();
		// A project key librarian knows about, with only its memory queue.
		mkdirSync(
			join(
				env.ONLOOKER_DIR as string,
				"librarian",
				"aaaaaaaaaaaa",
				"proposals",
			),
			{ recursive: true },
		);
		const message = await sync({ env, fetchImpl: accepts() });
		expect(message).toMatch(/lesson pipeline never has/i);
	});

	it("says nothing is at any stage when the pipeline has run and proposed nothing", async () => {
		const env = linked();
		mkdirSync(
			join(
				env.ONLOOKER_DIR as string,
				"librarian",
				"aaaaaaaaaaaa",
				"lessons",
				"proposals",
			),
			{ recursive: true },
		);
		const message = await sync({ env, fetchImpl: accepts() });
		expect(message).toMatch(/nothing at any earlier stage/i);
	});

	// The case the bead was filed for: the pool is empty and the reason is two
	// proposals stuck one step short of it.
	it("names the stage that is holding proposals back", async () => {
		const env = linked();
		const dir = join(
			env.ONLOOKER_DIR as string,
			"librarian",
			"aaaaaaaaaaaa",
			"lessons",
			"proposals",
		);
		mkdirSync(dir, { recursive: true });
		for (const id of ["p1", "p2"]) {
			writeFileSync(
				join(dir, `${id}.json`),
				JSON.stringify({ status: "confirmed" }),
			);
		}

		const fetchImpl = accepts();
		const message = await sync({ env, fetchImpl });
		expect(message).toMatch(/2 confirmed and awaiting a jury/);
		expect(message).toMatch(/0 pending review/);
		// Still the success path: nothing to send is not a failure.
		expect(lessonPushes(fetchImpl)).toHaveLength(0);
	});

	it("says where it looked when the ecosystem has never run here", async () => {
		const message = await sync({ env: linked(), fetchImpl: accepts() });
		expect(message).toMatch(/librarian/);
	});

	// Deliberately a failure, not "no lessons to send". Exiting 0 here would claim
	// there is nothing to send on a machine where we could not look.
	it("fails rather than reporting nothing when librarian cannot be listed", async () => {
		const env = linked();
		writeFileSync(join(env.ONLOOKER_DIR as string, "librarian"), "");
		const fetchImpl = accepts();
		await expect(sync({ env, fetchImpl })).rejects.toThrow(
			/could not be listed/i,
		);
		expect(lessonPushes(fetchImpl)).toHaveLength(0);
	});

	// A partial listing failure must not read as a complete run: the summary
	// would be true about what was sent and silent about what was missed.
	it("reports a project it could not list even when the push succeeds", async () => {
		const env = linked();
		withLessons(env, 1);
		const broken = join(
			env.ONLOOKER_DIR as string,
			"librarian",
			"bbbbbbbbbbbb",
			"lessons",
		);
		mkdirSync(broken, { recursive: true });
		writeFileSync(join(broken, "approved"), "");

		await expect(sync({ env, fetchImpl: accepts() })).rejects.toThrow(
			/could not be listed/i,
		);
	});

	// A private lesson runs no jury, so librarian approves it with 0 judges.
	// It still syncs: the pool is how it reaches this person's other machines.
	it("pushes a private lesson no jury judged, rather than skipping it", async () => {
		const env = linked();
		const dir = join(
			env.ONLOOKER_DIR as string,
			"librarian",
			"4c1de90ab372",
			"lessons",
			"approved",
		);
		mkdirSync(dir, { recursive: true });
		const lesson = JSON.parse(readFileSync(FIXTURE_PATH, "utf8"));
		require("node:fs").writeFileSync(
			join(dir, "unjudged.json"),
			JSON.stringify({
				...lesson,
				visibility: "private",
				consensus: { ...lesson.consensus, judges: 0, agreed: 0 },
			}),
		);
		const fetchImpl = accepts();
		const message = await sync({ env, fetchImpl });
		expect(message).not.toMatch(/could not be read/);
		expect(JSON.parse(lessonPushes(fetchImpl)[0][1].body).lessons).toHaveLength(
			1,
		);
	});

	it("pushes what it finds", async () => {
		const env = linked();
		withLessons(env, 2);
		const fetchImpl = accepts();
		await sync({ env, fetchImpl });
		const sent = lessonPushes(fetchImpl);
		expect(sent).toHaveLength(1);
		expect(JSON.parse(sent[0][1].body).lessons).toHaveLength(2);
	});

	it("never exceeds the server's batch ceiling", async () => {
		const env = linked();
		withLessons(env, 150);
		const fetchImpl = accepts();
		await sync({ env, fetchImpl });
		// Push calls specifically. sync also reports an inventory and reads the
		// delta, and neither of those is a batch.
		const sent = lessonPushes(fetchImpl);
		expect(sent).toHaveLength(2);
		for (const [, init] of sent) {
			expect(JSON.parse(init.body).lessons.length).toBeLessThanOrEqual(100);
		}
	});

	// Re-running is free because the server dedupes by id. Reporting `noop`
	// separately is what tells the user that, rather than leaving a second run
	// looking like it did the same work twice.
	it("distinguishes newly created lessons from ones already held", async () => {
		const env = linked();
		withLessons(env, 2);
		const fetchImpl = pushes([{ outcome: "created" }, { outcome: "noop" }]);
		const message = await sync({ env, fetchImpl });
		expect(message).toMatch(/1 new/);
		expect(message).toMatch(/1 already/);
	});

	// The API answers with five outcomes, not two, and its own source warns
	// that conflating them loses lessons: `invalid` means stop sending this,
	// `error` means retry. Counting anything that is not `created` as
	// "already in the pool" would report a lesson that failed to store as one
	// that synced - the exact defect this CLI exists to remove.
	it("does not report a failed lesson as one already in the pool", async () => {
		const env = linked();
		withLessons(env, 1);
		const fetchImpl = pushes([
			{ outcome: "error", error: "The lesson was not stored; retry it" },
		]);
		await expect(sync({ env, fetchImpl })).rejects.toThrow(/retry/i);
	});

	// `invalid` will never succeed, so it must not be reported as retryable.
	// The dispatcher turns a transient failure into exit 2 and everything else
	// into exit 1; getting this wrong tells a script to retry forever.
	it("reports an invalid lesson as terminal, naming the lesson", async () => {
		const env = linked();
		withLessons(env, 1);
		const fetchImpl = pushes([
			{ outcome: "invalid", error: "id must be a ULID" },
		]);
		await expect(sync({ env, fetchImpl })).rejects.toMatchObject({
			failure: { kind: "rejected" },
		});
		await expect(sync({ env, fetchImpl })).rejects.toThrow(
			/01KZ45MKAM734ZS7JK24D2DK0R/,
		);
	});

	// A conflict means the pool holds a different version under the same id.
	// Silently counting it as synced would hide a real divergence.
	it("surfaces a conflict rather than counting it as synced", async () => {
		const env = linked();
		withLessons(env, 1);
		const fetchImpl = pushes([{ outcome: "conflict" }]);
		await expect(sync({ env, fetchImpl })).rejects.toThrow(
			/conflict|different/i,
		);
	});

	// What the pool confirmed it holds, so `status` can stop calling a lesson
	// that is already there "ready to sync" (ONL-202).
	describe("the pushed record", () => {
		const ID = "01KZ45MKAM734ZS7JK24D2DK0R";
		const digestOf = (env: NodeJS.ProcessEnv) => {
			const record = readPushed(env);
			return record.kind === "found" ? record.lessons[ID] : undefined;
		};
		const fixtureDigest = () => {
			const parsed = parseLesson(FIXTURE_PATH);
			if (!parsed.ok) throw new Error(parsed.error);
			return lessonDigest(parsed.lesson);
		};

		it("records a lesson the pool created, under the API it synced to", async () => {
			const env = linked();
			withLessons(env, 1);
			await sync({ env, fetchImpl: pushes([{ outcome: "created" }]) });
			expect(readPushed(env)).toEqual({
				kind: "found",
				apiBaseUrl: "https://api.onlooker.dev",
				lessons: { [ID]: fixtureDigest() },
			});
		});

		it("records a lesson the pool already held", async () => {
			const env = linked();
			withLessons(env, 1);
			await sync({ env, fetchImpl: pushes([{ outcome: "noop" }]) });
			expect(digestOf(env)).toBe(fixtureDigest());
		});

		it.each([
			"conflict",
			"invalid",
			"error",
		])("does not record a lesson the pool answered %s", async (outcome) => {
			const env = linked();
			withLessons(env, 1);
			await expect(
				sync({ env, fetchImpl: pushes([{ outcome }]) }),
			).rejects.toThrow();
			expect(digestOf(env)).toBeUndefined();
		});

		// Replaced, not merged: this run's answers are the whole truth, and a
		// lesson the pool stopped confirming must not stay "synced" here.
		it("drops a lesson this sync could not confirm", async () => {
			const env = linked();
			withLessons(env, 1);
			await sync({ env, fetchImpl: pushes([{ outcome: "created" }]) });
			await expect(
				sync({ env, fetchImpl: pushes([{ outcome: "conflict" }]) }),
			).rejects.toThrow();
			expect(digestOf(env)).toBeUndefined();
		});

		// Two files carrying one id with different content: the pool answers
		// for the id, and nothing says which copy it meant.
		it("records nothing for an id whose copies disagree", async () => {
			const env = linked();
			withLessons(env, 1);
			const lesson = JSON.parse(readFileSync(FIXTURE_PATH, "utf8"));
			writeFileSync(
				join(
					env.ONLOOKER_DIR as string,
					"librarian",
					"4c1de90ab372",
					"lessons",
					"approved",
					"edited.json",
				),
				JSON.stringify({ ...lesson, claim: `${lesson.claim} (edited)` }),
			);
			await expect(
				sync({
					env,
					fetchImpl: pushes([{ outcome: "noop" }, { outcome: "conflict" }]),
				}),
			).rejects.toThrow();
			expect(digestOf(env)).toBeUndefined();
		});

		// The push landed. Failing the run over local bookkeeping would tell
		// someone to retry a sync that worked.
		it("still succeeds when the record cannot be written, and says so", async () => {
			const env = linked();
			withLessons(env, 1);
			mkdirSync(join(env.ONLOOKER_DIR as string, "pushed.json"));
			const message = await sync({
				env,
				fetchImpl: pushes([{ outcome: "created" }]),
			});
			expect(message).toMatch(/Sent 1 lesson/);
			expect(message).toMatch(/status cannot tell/i);
		});
	});

	/** Writes a file the lesson contract will refuse. */
	function withMalformed(env: NodeJS.ProcessEnv, name: string): void {
		const dir = join(
			env.ONLOOKER_DIR as string,
			"librarian",
			"4c1de90ab372",
			"lessons",
			"approved",
		);
		mkdirSync(dir, { recursive: true });
		require("node:fs").writeFileSync(join(dir, name), "{}");
	}

	// A file the contract rejects is still skipped rather than aborting the run -
	// one malformed lesson must not block every valid one behind it - but the run
	// as a whole did not do what was asked, so it does not report success. The
	// valid lessons go up first; only then does it complain.
	it("pushes the valid lessons and still fails on the skipped one", async () => {
		const env = linked();
		withLessons(env, 1);
		withMalformed(env, "zz-bad.json");
		const fetchImpl = accepts();
		await expect(sync({ env, fetchImpl })).rejects.toMatchObject({
			failure: { kind: "rejected" },
		});
		expect(JSON.parse(lessonPushes(fetchImpl)[0][1].body).lessons).toHaveLength(
			1,
		);
	});

	// The report has to survive the throw. Someone told only that a file was
	// skipped, with no word on the lessons that did go up, cannot tell whether
	// re-running is safe.
	it("carries both the counts and the skipped file into the failure", async () => {
		const env = linked();
		withLessons(env, 1);
		withMalformed(env, "zz-bad.json");
		await expect(sync({ env, fetchImpl: accepts() })).rejects.toThrow(
			/1 new[\s\S]*zz-bad\.json/,
		);
	});

	// Nothing was pushed, so exiting 0 would tell a script the run succeeded. A
	// malformed file does not fix itself on a retry, which is why this is
	// `rejected` (go look) and not `transient` (try again).
	it("fails when every lesson on disk is malformed", async () => {
		const env = linked();
		withMalformed(env, "a-bad.json");
		withMalformed(env, "b-bad.json");
		const fetchImpl = accepts();
		await expect(sync({ env, fetchImpl })).rejects.toMatchObject({
			failure: { kind: "rejected" },
		});
		expect(lessonPushes(fetchImpl)).toHaveLength(0);
	});

	// The moved-endpoint class of event, one level down from a 404: a 200 whose
	// body is not the shape the CLI expects. Counting only what came back would
	// print "Sent 3 lessons: 0 new, 0 already in the pool." and exit 0.
	it("does not call a lesson synced when the API never answered for it", async () => {
		const env = linked();
		withLessons(env, 3);
		await expect(sync({ env, fetchImpl: answers([]) })).rejects.toMatchObject({
			failure: { kind: "transient" },
		});
	});

	// Lesson ids are not unique across the files on disk: `discoverApproved`
	// walks every project key, so one lesson approved under two of them is two
	// files carrying one id - and the batch-ceiling test above pushes 150 copies
	// of a single id, so this is the suite's normal case, not an exotic one.
	// Reconciling by id alone lets one result stand in for every copy: three
	// sent, one answered, "Sent 3 lessons: 1 new" at exit 0.
	it("does not let one result answer for three copies of an id", async () => {
		const env = linked();
		withLessons(env, 3);
		const fetchImpl = answers([
			{ id: "01KZ45MKAM734ZS7JK24D2DK0R", outcome: "created" },
		]);
		await expect(sync({ env, fetchImpl })).rejects.toMatchObject({
			failure: { kind: "transient" },
		});
		// Two of the three, not one: the count has to be as honest as the throw.
		await expect(sync({ env, fetchImpl })).rejects.toThrow(
			/2 lesson\(s\) were not stored/,
		);
	});

	// The mirror case. Extra results are tallied into the counts before anything
	// notices they answer for nothing, so the summary claims more lessons stored
	// than the run pushed - "Sent 1 lesson: 2 new", exit 0.
	it("does not accept more results than the batch it sent", async () => {
		const env = linked();
		withLessons(env, 1);
		const fetchImpl = answers([
			{ id: "01KZ45MKAM734ZS7JK24D2DK0R", outcome: "created" },
			{ id: "01KZ45MKAM734ZS7JK24D2DK0R", outcome: "created" },
		]);
		await expect(sync({ env, fetchImpl })).rejects.toMatchObject({
			failure: { kind: "transient" },
		});
	});

	// `api.ts` casts the body instead of validating it, so `results` can be
	// anything. Iterating a string would walk it character by character and
	// invent one nonsense failure per letter; the lesson that went unanswered is
	// the thing worth naming.
	it("does not read a results field that is not an array", async () => {
		const env = linked();
		withLessons(env, 1);
		await expect(sync({ env, fetchImpl: answers("oops") })).rejects.toThrow(
			/01KZ45MKAM734ZS7JK24D2DK0R: the API did not answer/,
		);
	});

	// A lesson that fails every time must not hide behind one that fails
	// intermittently. Reporting only the transient error leaves someone running
	// `sync` forever while the permanent problem is never named.
	it("names the terminal failure even when a retryable one is thrown", async () => {
		const env = linked();
		withLessons(env, 2);
		const fetchImpl = pushes([
			{ outcome: "error", error: "storage was busy" },
			{ outcome: "invalid", error: "id must be a ULID" },
		]);
		// `transient` so the exit code still says retry, with the refusal in the
		// message so the retry is not the only thing the user learns.
		await expect(sync({ env, fetchImpl })).rejects.toMatchObject({
			failure: { kind: "transient" },
		});
		await expect(sync({ env, fetchImpl })).rejects.toThrow(
			/storage was busy[\s\S]*id must be a ULID/,
		);
	});
});

/**
 * The inventory report, and specifically its ordering.
 *
 * This is the behavior the whole design rests on, and its failure is silent:
 * every no-lessons path in `sync` returns before the network, so an
 * implementation that attaches the report to the push looks correct and never
 * fires on the machines whose Machines page is emptiest.
 */
describe("sync inventory reporting", () => {
	it("reports even when there are no lessons to send", async () => {
		const env = withPlugins(linked(), ["librarian@onlooker-community"]);
		mkdirSync(join(env.ONLOOKER_DIR as string, "librarian"), {
			recursive: true,
		});
		const fetchImpl = reportsAnd(accepts());

		const message = await sync({ env, fetchImpl });

		const reports = fetchImpl.mock.calls.filter(([url]) =>
			String(url).endsWith("/machine/inventory"),
		);
		expect(reports).toHaveLength(1);
		// And it still says what it would have said about lessons.
		expect(message).toMatch(/no lessons to send/i);
		expect(lessonPushes(fetchImpl)).toHaveLength(0);
	});

	it("reports before pushing, not after", async () => {
		const env = withPlugins(linked(), ["librarian@onlooker-community"]);
		withLessons(env, 1);
		const fetchImpl = reportsAnd(accepts());

		await sync({ env, fetchImpl });

		const order = fetchImpl.mock.calls.map(([url]) => leg(String(url)));
		// Four legs now, and the order is the design: describe this machine,
		// send what it has, then receive what it does not - lessons, then
		// triggers.
		expect(order).toEqual(["inventory", "push", "pull", "triggers"]);
	});

	it("sends a schema_version 1 document naming what is installed", async () => {
		const env = withPlugins(linked(), [
			"librarian@onlooker-community",
			"superpowers@superpowers-dev",
		]);
		const fetchImpl = reportsAnd(accepts());

		await sync({ env, fetchImpl });

		const report = fetchImpl.mock.calls.find(([url]) =>
			String(url).endsWith("/machine/inventory"),
		);
		const sent = JSON.parse(String((report?.[1] as { body: string }).body));
		expect(sent.schema_version).toBe(1);
		// Every marketplace, not only this one's.
		expect(sent.plugins.map((p: { id: string }) => p.id)).toEqual([
			"librarian@onlooker-community",
			"superpowers@superpowers-dev",
		]);
	});

	it("uses PUT, so reporting twice leaves one document", async () => {
		const env = withPlugins(linked(), ["librarian@onlooker-community"]);
		const fetchImpl = reportsAnd(accepts());

		await sync({ env, fetchImpl });

		const report = fetchImpl.mock.calls.find(([url]) =>
			String(url).endsWith("/machine/inventory"),
		);
		expect((report?.[1] as { method: string }).method).toBe("PUT");
	});

	// Non-fatal: a reporting failure must not cost a lesson push, which is the
	// more important of the two operations.
	it("still pushes lessons when the report is refused", async () => {
		const env = withPlugins(linked(), ["librarian@onlooker-community"]);
		withLessons(env, 1);
		const push = accepts();
		const fetchImpl = vi
			.fn()
			.mockImplementation(async (url, init) =>
				String(url).endsWith("/machine/inventory")
					? { ok: false, status: 500, json: async () => ({ error: "boom" }) }
					: push(url, init),
			);

		const message = await sync({ env, fetchImpl });

		expect(lessonPushes(fetchImpl)).toHaveLength(1);
		expect(message).toMatch(/1 lesson/);
	});

	// Never silent: exiting 0 with the page quietly stale is the
	// successful-looking silence this codebase keeps rediscovering.
	it("says so when the report is refused", async () => {
		const env = withPlugins(linked(), ["librarian@onlooker-community"]);
		withLessons(env, 1);
		const push = accepts();
		const fetchImpl = vi
			.fn()
			.mockImplementation(async (url, init) =>
				String(url).endsWith("/machine/inventory")
					? { ok: false, status: 500, json: async () => ({ error: "boom" }) }
					: push(url, init),
			);

		const message = await sync({ env, fetchImpl });

		expect(message).toMatch(/inventory/i);
	});

	it("says so when the inventory could not be collected at all", async () => {
		const env = linked();
		// A config dir with no installed_plugins.json: collection fails
		// locally, before any request, and reads differently from a refusal.
		env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), "onlooker-empty-cfg-"));
		withLessons(env, 1);
		const fetchImpl = reportsAnd(accepts());

		const message = await sync({ env, fetchImpl });

		expect(message).toMatch(/inventory/i);
		// Nothing was sent, because there was nothing to send.
		expect(
			fetchImpl.mock.calls.filter(([url]) =>
				String(url).endsWith("/machine/inventory"),
			),
		).toHaveLength(0);
	});

	// The note rides along with a failure too. A run that throws still has a
	// Machines page behind it that may or may not have been updated.
	it("carries the note even when the lesson push fails", async () => {
		const env = linked();
		env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), "onlooker-empty-cfg-"));
		withLessons(env, 1);
		const fetchImpl = vi.fn().mockResolvedValue({
			ok: true,
			status: 200,
			json: async () => ({ results: [{ id: "nope", outcome: "created" }] }),
		});

		await expect(sync({ env, fetchImpl })).rejects.toThrow(/inventory/i);
	});

	it("does not report when the machine is not linked", async () => {
		const env = withPlugins(
			{ ONLOOKER_DIR: mkdtempSync(join(tmpdir(), "onlooker-unlinked-")) },
			["librarian@onlooker-community"],
		);
		const fetchImpl = reportsAnd(accepts());

		await expect(sync({ env, fetchImpl })).rejects.toThrow(/onlooker link/);

		expect(fetchImpl).not.toHaveBeenCalled();
	});
});

/**
 * Reporting this machine's recent sessions, alongside the inventory report.
 *
 * Same three rules as `reportInventory`: non-fatal, never silent, and a local
 * problem worded differently from a refused request. See `reportSessions`'s
 * own doc comment in `commands/sync.ts`.
 */
describe("sync reports session summaries", () => {
	/** One event envelope `minutesAgo` minutes before now - within the report's window by default. */
	function eventEnvelope(
		session_id: string,
		event_type: string,
		minutesAgo: number,
	): Record<string, unknown> {
		return {
			event_type,
			session_id,
			timestamp: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
		};
	}

	/** `count` filler events for one session, oldest first, a minute apart, ending close to now. */
	function sessionEvents(
		session_id: string,
		count: number,
	): Record<string, unknown>[] {
		return Array.from({ length: count }, (_, i) =>
			eventEnvelope(session_id, "tool.shell.exec", count - i),
		);
	}

	/** Writes `logs/onlooker-events.jsonl` under `env.ONLOOKER_DIR`. Objects are serialized; strings are written raw, so a malformed line can be injected. */
	function withEventLog(env: NodeJS.ProcessEnv, lines: unknown[]): void {
		const dir = join(env.ONLOOKER_DIR as string, "logs");
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, "onlooker-events.jsonl"),
			`${lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n")}\n`,
		);
	}

	/** Every `/machine/sessions` request a stub received. */
	const sessionReports = (fetchImpl: {
		mock: { calls: unknown[][] };
	}): FetchCall[] =>
		fetchImpl.mock.calls.filter(([url]) =>
			String(url).endsWith("/machine/sessions"),
		) as FetchCall[];

	it("reports session summaries and says nothing when it works", async () => {
		const env = linked();
		withEventLog(env, sessionEvents("s1", 25));
		const fetchImpl = routed();

		const message = await sync({ env, fetchImpl });

		const reports = sessionReports(fetchImpl);
		expect(reports).toHaveLength(1);
		const sent = JSON.parse(reports[0][1].body);
		expect(sent).toEqual({
			schema_version: 1,
			sessions: [expect.objectContaining({ session_id: "s1" })],
		});
		expect(message).not.toMatch(/sessions not reported/i);
	});

	it("reports whether each session was spawned, and never why", async () => {
		const env = linked();
		const start = (session_id: string, payload: Record<string, unknown>) => ({
			...eventEnvelope(session_id, "session.start", 30),
			payload,
		});
		withEventLog(env, [
			start("child", { parent_session_id: "parent-1", attended: true }),
			...sessionEvents("child", 25),
			start("person", { attended: true }),
			// A resume of the same session that says it was unattended: once
			// any start says spawned, the session is spawned.
			start("person", { attended: false }),
			...sessionEvents("person", 25),
			...sessionEvents("unknown", 25),
		]);
		const fetchImpl = routed();

		await sync({ env, fetchImpl });

		const body = sessionReports(fetchImpl)[0][1].body;
		const sent = JSON.parse(body) as {
			sessions: { session_id: string; subordinate: boolean | null }[];
		};
		expect(
			Object.fromEntries(
				sent.sessions.map((s) => [s.session_id, s.subordinate]),
			),
		).toEqual({ child: true, person: true, unknown: null });
		expect(body).not.toContain("parent-1");
		expect(body).not.toContain("attended");
	});

	// The case above would pass under last-wins too, since spawned is the last
	// start it sees. Here a later attended resume must not undo it (ONL-306).
	it("keeps a session spawned when a later start says a person resumed it", async () => {
		const env = linked();
		const start = (payload: Record<string, unknown>) => ({
			...eventEnvelope("s1", "session.start", 30),
			payload,
		});
		withEventLog(env, [
			start({ attended: false }),
			start({ attended: true }),
			...sessionEvents("s1", 25),
		]);
		const fetchImpl = routed();

		await sync({ env, fetchImpl });

		const sent = JSON.parse(sessionReports(fetchImpl)[0][1].body) as {
			sessions: { session_id: string; subordinate: boolean | null }[];
		};
		expect(sent.sessions).toEqual([
			expect.objectContaining({ session_id: "s1", subordinate: true }),
		]);
	});

	// The contract every reporting step in this command follows.
	it("does not fail the sync when reporting sessions fails", async () => {
		const env = linked();
		withEventLog(env, sessionEvents("s1", 25));
		const fetchImpl = routed({
			sessions: {
				ok: false,
				status: 500,
				json: async () => ({ error: "boom" }),
			},
		});

		const message = await sync({ env, fetchImpl });

		// The run as a whole still succeeds...
		expect(message).toMatch(/no lessons to send/i);
		// ...and the failure is named rather than swallowed.
		expect(message).toMatch(/sessions not reported/i);
	});

	it("says so when the event log cannot be read", async () => {
		// linked() alone creates no logs/ directory at all.
		const env = linked();
		const fetchImpl = routed();

		const message = await sync({ env, fetchImpl });

		expect(message).toMatch(/sessions not reported/i);
		// A missing file is a local problem someone can go fix, not a refused
		// request - the two must not read alike.
		expect(message).toMatch(/does not exist/i);
		expect(sessionReports(fetchImpl)).toHaveLength(0);
	});

	it("sends only sessions above the threshold", async () => {
		const env = linked();
		withEventLog(env, [
			...sessionEvents("big", 25),
			...sessionEvents("small", 3),
		]);
		const fetchImpl = routed();

		await sync({ env, fetchImpl });

		const reports = sessionReports(fetchImpl);
		expect(reports).toHaveLength(1);
		const sent = JSON.parse(reports[0][1].body);
		expect(sent.sessions).toHaveLength(1);
		expect(sent.sessions[0].session_id).toBe("big");
	});

	/** `count` sessions of 25 events each, so every one clears the threshold. */
	const manySessions = (count: number) =>
		Array.from({ length: count }, (_, i) => sessionEvents(`s${i}`, 25)).flat();

	// ONL-188. A busy week is more than the API takes in one body: 582
	// sessions and ~300 KB, against a 256 KiB cap. Sent as one request, the
	// whole report was refused and no session reached the feed at all.
	it("splits a large report across requests, each under the API's cap", async () => {
		const env = linked();
		withEventLog(env, manySessions(800));
		const fetchImpl = routed();

		const message = await sync({ env, fetchImpl });

		const reports = sessionReports(fetchImpl);
		expect(reports.length).toBeGreaterThan(1);
		const sent = reports.map(([, init]) => init.body);
		for (const body of sent) {
			expect(new TextEncoder().encode(body).length).toBeLessThan(256 * 1024);
		}
		const ids = sent.flatMap((body) =>
			(JSON.parse(body).sessions as Array<{ session_id: string }>).map(
				(s) => s.session_id,
			),
		);
		expect(new Set(ids).size).toBe(800);
		expect(message).not.toMatch(/sessions not reported/i);
	});

	// The server upserts by (machine, session), so the chunks that landed are
	// stored and the next sync resends the rest for free. Saying "not
	// reported" would undersell what happened; saying nothing would hide it.
	it("says how much was reported when a later chunk is refused", async () => {
		const env = linked();
		withEventLog(env, manySessions(800));
		const base = routed();
		let reportsSeen = 0;
		const fetchImpl = vi
			.fn()
			.mockImplementation(async (url: unknown, init: { body: string }) => {
				if (String(url).endsWith("/machine/sessions") && ++reportsSeen > 1) {
					return {
						ok: false,
						status: 413,
						json: async () => ({
							error: {
								code: "sessions_too_large",
								message: "Too many sessions at once",
							},
						}),
					};
				}
				return base(url, init);
			});

		const message = await sync({ env, fetchImpl });

		expect(message).toMatch(/sessions partly reported/i);
		expect(message).toMatch(/of 800/);
		expect(message).toMatch(/too many sessions at once/i);
	});

	// The log is appended to by many plugins. One bad writer must not stop the
	// pass, or a single malformed line silently ends session reporting for good.
	it("skips a malformed line and summarizes the rest", async () => {
		const env = linked();
		const events = sessionEvents("s1", 25);
		withEventLog(env, [
			...events.slice(0, 12),
			"not valid json",
			...events.slice(12),
		]);
		const fetchImpl = routed();

		await sync({ env, fetchImpl });

		const reports = sessionReports(fetchImpl);
		expect(reports).toHaveLength(1);
		const sent = JSON.parse(reports[0][1].body);
		expect(sent.sessions).toHaveLength(1);
		expect(sent.sessions[0].event_count).toBe(25);
	});
});

/**
 * Project labels: derived from git on this machine, sent only once opted in,
 * and only after the session report that tells the server the keys are real.
 */
describe("sync reports project labels", () => {
	// `resolveProject` runs git with this process's environment, so a
	// developer's `url.<base>.insteadOf` would rewrite the origin URL.
	beforeEach(() => {
		vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
		vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
	});
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	// Cut off from the developer's global config, which signs commits and
	// seeds hooks through a template directory (see project-key.test.ts).
	const isolatedGit = {
		...process.env,
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_CONFIG_NOSYSTEM: "1",
	};

	function eventEnvelope(
		session_id: string,
		event_type: string,
		minutesAgo: number,
	): Record<string, unknown> {
		return {
			event_type,
			session_id,
			timestamp: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
		};
	}

	function sessionEvents(
		session_id: string,
		count: number,
	): Record<string, unknown>[] {
		return Array.from({ length: count }, (_, i) =>
			eventEnvelope(session_id, "tool.shell.exec", count - i),
		);
	}

	function withEventLog(env: NodeJS.ProcessEnv, lines: unknown[]): void {
		const dir = join(env.ONLOOKER_DIR as string, "logs");
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, "onlooker-events.jsonl"),
			`${lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n")}\n`,
		);
	}

	const labelCalls = (fetchImpl: {
		mock: { calls: unknown[][] };
	}): FetchCall[] =>
		fetchImpl.mock.calls.filter(([url]) =>
			String(url).endsWith("/machine/project-labels"),
		) as FetchCall[];

	/** A temp repo whose origin is onlooker's, so its key is 6a7678979e31. */
	function onlookerRepo(): string {
		const dir = realpathSync(
			mkdtempSync(join(tmpdir(), "onlooker-sync-repo-")),
		);
		execFileSync("git", ["init", "-q"], { cwd: dir, env: isolatedGit });
		execFileSync(
			"git",
			[
				"remote",
				"add",
				"origin",
				"git@github.com:onlooker-community/onlooker.git",
			],
			{ cwd: dir, env: isolatedGit },
		);
		return dir;
	}

	/**
	 * `count` events (25 is the report threshold) for one session, opening
	 * with a session.start in `dir`. By default s1 in onlooker's repo.
	 */
	function sessionIn(
		dir: string,
		{
			id = "s1",
			project = "6a7678979e31",
			basis = "remote",
			count = 25,
		}: { id?: string; project?: string; basis?: string; count?: number } = {},
	): Record<string, unknown>[] {
		const [first, ...rest] = sessionEvents(id, count).map((e) => ({
			...e,
			project,
			project_basis: basis,
		}));
		return [
			{
				...first,
				event_type: "session.start",
				payload: { working_directory: dir },
			},
			...rest,
		];
	}

	const optIn = (env: NodeJS.ProcessEnv, extra: Record<string, unknown> = {}) =>
		writeConfig(
			{ ...readStoredConfig(env), projectLabels: true, ...extra } as CliConfig,
			env,
		);

	it("sends nothing until opted in", async () => {
		const env = linked();
		withEventLog(env, sessionIn(onlookerRepo()));
		const fetchImpl = accepts();
		await sync({ env, fetchImpl });
		expect(labelCalls(fetchImpl)).toEqual([]);
	});

	it("names a verified repo owner/repo once opted in", async () => {
		const env = linked();
		optIn(env);
		withEventLog(env, sessionIn(onlookerRepo()));
		const fetchImpl = accepts();
		await sync({ env, fetchImpl });
		const [call] = labelCalls(fetchImpl);
		expect(call?.[1].method).toBe("PUT");
		expect(JSON.parse(call?.[1].body ?? "{}")).toEqual({
			derivation: 1,
			labels: [
				{
					project_key: "6a7678979e31",
					basis: "remote",
					label: "onlooker-community/onlooker",
				},
			],
		});
	});

	it("finishes a pending deletion instead of uploading", async () => {
		const env = linked();
		optIn(env, { projectLabels: false, projectLabelsPending: "delete" });
		withEventLog(env, sessionIn(onlookerRepo()));
		const fetchImpl = accepts();
		await sync({ env, fetchImpl });
		expect(labelCalls(fetchImpl).map(([, init]) => init.method)).toEqual([
			"DELETE",
		]);
		expect(readConfig(env).projectLabelsPending).toBeUndefined();
	});

	it("keeps the deletion pending, and says so, when it is refused", async () => {
		const env = linked();
		optIn(env, { projectLabels: false, projectLabelsPending: "delete" });
		withEventLog(env, sessionIn(onlookerRepo()));
		const fetchImpl = routed({
			labels: { ok: false, status: 503, json: async () => ({}) },
		});
		const text = await sync({ env, fetchImpl });
		expect(readConfig(env).projectLabelsPending).toBe("delete");
		expect(text).toMatch(/pending/i);
	});

	it("sends no labels when the session report was refused", async () => {
		const env = linked();
		optIn(env);
		withEventLog(env, sessionIn(onlookerRepo()));
		const fetchImpl = routed({
			sessions: { ok: false, status: 503, json: async () => ({}) },
		});
		await sync({ env, fetchImpl });
		expect(labelCalls(fetchImpl)).toEqual([]);
	});

	// Deleting asks nothing of the session rows, so an outage on that leg
	// must not leave names on the server that someone asked to remove.
	it("finishes a pending deletion when the session report was refused", async () => {
		const env = linked();
		optIn(env, { projectLabels: false, projectLabelsPending: "delete" });
		withEventLog(env, sessionIn(onlookerRepo()));
		const fetchImpl = routed({
			sessions: { ok: false, status: 503, json: async () => ({}) },
		});
		await sync({ env, fetchImpl });
		expect(labelCalls(fetchImpl).map(([, init]) => init.method)).toEqual([
			"DELETE",
		]);
		expect(readConfig(env).projectLabelsPending).toBeUndefined();
	});

	// A session under the report threshold sent no row, so the server would
	// skip its key and the note would say "not reported" on every sync.
	it("names only keys the session report carried", async () => {
		const env = linked();
		optIn(env);
		const small = realpathSync(
			mkdtempSync(join(tmpdir(), "onlooker-sync-small-")),
		);
		execFileSync("git", ["init", "-q"], { cwd: small, env: isolatedGit });
		withEventLog(env, [
			...sessionIn(onlookerRepo()),
			...sessionIn(small, {
				id: "s2",
				project: projectKey(`root:${small}`),
				basis: "root",
				count: 3,
			}),
		]);
		const fetchImpl = accepts();
		await sync({ env, fetchImpl });
		const [call] = labelCalls(fetchImpl);
		expect(
			JSON.parse(call?.[1].body ?? "{}").labels.map(
				(l: { project_key: string }) => l.project_key,
			),
		).toEqual(["6a7678979e31"]);
	});
});

/** ONL-340: a title from the first prompt, only after `session-titles on`. */
describe("sync reports session titles", () => {
	const at = (minutesAgo: number) =>
		new Date(Date.now() - minutesAgo * 60_000).toISOString();

	/** A session of `count` events whose first ones are prompts. */
	function promptedSession(
		session_id: string,
		prompts: string[],
		count = 25,
	): Record<string, unknown>[] {
		return Array.from({ length: count }, (_, i) =>
			i < prompts.length
				? {
						event_type: "session.prompt",
						session_id,
						timestamp: at(count - i),
						payload: { turn_number: i + 1, input_summary: prompts[i] },
					}
				: {
						event_type: "tool.shell.exec",
						session_id,
						timestamp: at(count - i),
					},
		);
	}

	function withEventLog(env: NodeJS.ProcessEnv, lines: unknown[]): void {
		const dir = join(env.ONLOOKER_DIR as string, "logs");
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, "onlooker-events.jsonl"),
			`${lines.map((l) => JSON.stringify(l)).join("\n")}\n`,
		);
	}

	const set = (env: NodeJS.ProcessEnv, extra: Partial<CliConfig>) =>
		writeConfig({ ...readStoredConfig(env), ...extra }, env);

	/** Every summary sync posted, across chunks. */
	const sentSummaries = (fetchImpl: { mock: { calls: unknown[][] } }) =>
		(fetchImpl.mock.calls as FetchCall[])
			.filter(([url]) => leg(String(url)) === "sessions")
			.flatMap(([, init]) => JSON.parse(init.body).sessions) as Array<
			Record<string, unknown>
		>;

	const legs = (fetchImpl: { mock: { calls: unknown[][] } }) =>
		(fetchImpl.mock.calls as FetchCall[]).map(([url]) => leg(String(url)));

	const log = () => [
		...promptedSession("s1", [
			"Fix the flaky pool test. It fails on CI.",
			"Now the second one",
		]),
		// A first prompt that scrubs to nothing.
		...promptedSession("s2", ["https://example.com/a?b=c"]),
	];

	it("sends no title, and no title field, until turned on", async () => {
		const env = linked();
		withEventLog(env, log());
		const fetchImpl = routed();

		await sync({ env, fetchImpl });

		const sent = sentSummaries(fetchImpl);
		expect(sent).toHaveLength(2);
		expect(sent.some((s) => "title" in s)).toBe(false);
		expect(JSON.stringify(sent)).not.toContain("flaky");
		expect(legs(fetchImpl)).not.toContain("titles");
	});

	it("sends nothing when turned off, the same as never turned on", async () => {
		const env = linked();
		set(env, { sessionTitles: false });
		withEventLog(env, log());
		const fetchImpl = routed();

		await sync({ env, fetchImpl });

		expect(sentSummaries(fetchImpl).some((s) => "title" in s)).toBe(false);
	});

	it("sends each session's title from its first prompt once on", async () => {
		const env = linked();
		set(env, { sessionTitles: true });
		withEventLog(env, log());
		const fetchImpl = routed();

		const message = await sync({ env, fetchImpl });

		const byId = Object.fromEntries(
			sentSummaries(fetchImpl).map((s) => [s.session_id, s.title]),
		);
		expect(byId).toEqual({ s1: "Fix the flaky pool test.", s2: null });
		// Only the finished title leaves: no prompt text beyond it.
		const body = JSON.stringify(sentSummaries(fetchImpl));
		expect(body).not.toContain("second one");
		expect(body).not.toContain("example.com");
		// And sync's own output never repeats a title.
		expect(message).not.toContain("flaky");
	});

	it("finishes a pending clear before the report, and then sends titles", async () => {
		const env = linked();
		set(env, { sessionTitles: true, sessionTitlesPending: "clear" });
		withEventLog(env, log());
		const fetchImpl = routed();

		await sync({ env, fetchImpl });

		const order = legs(fetchImpl);
		expect(order.indexOf("titles")).toBeGreaterThanOrEqual(0);
		expect(order.indexOf("titles")).toBeLessThan(order.indexOf("sessions"));
		expect(readConfig(env).sessionTitlesPending).toBeUndefined();
		expect(
			sentSummaries(fetchImpl).find((s) => s.session_id === "s1")?.title,
		).toBe("Fix the flaky pool test.");
	});

	it("sends no titles, and says so, while the clear is refused", async () => {
		const env = linked();
		set(env, { sessionTitles: true, sessionTitlesPending: "clear" });
		withEventLog(env, log());
		const fetchImpl = routed({
			titles: { ok: false, status: 503, json: async () => ({}) },
		});

		const message = await sync({ env, fetchImpl });

		expect(sentSummaries(fetchImpl).some((s) => "title" in s)).toBe(false);
		expect(readConfig(env).sessionTitlesPending).toBe("clear");
		expect(message).toMatch(/Could not clear the titles/);
	});

	it("finishes a pending clear after off, and sends nothing", async () => {
		const env = linked();
		set(env, { sessionTitles: false, sessionTitlesPending: "clear" });
		withEventLog(env, log());
		const fetchImpl = routed();

		await sync({ env, fetchImpl });

		expect(legs(fetchImpl)).toContain("titles");
		expect(sentSummaries(fetchImpl).some((s) => "title" in s)).toBe(false);
		expect(readConfig(env).sessionTitlesPending).toBeUndefined();
	});
});

/** ONL-343: token counts from the transcripts, only after `usage on`. */
describe("sync reports token counts", () => {
	const at = (minutesAgo: number) =>
		new Date(Date.now() - minutesAgo * 60_000).toISOString();

	/** A session of 25 tool events, enough to be reported. */
	const session = (session_id: string) =>
		Array.from({ length: 25 }, (_, i) => ({
			event_type: "tool.shell.exec",
			session_id,
			timestamp: at(25 - i),
		}));

	function withEventLog(env: NodeJS.ProcessEnv, lines: unknown[]): void {
		const dir = join(env.ONLOOKER_DIR as string, "logs");
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, "onlooker-events.jsonl"),
			`${lines.map((l) => JSON.stringify(l)).join("\n")}\n`,
		);
	}

	/** An assistant record as Claude Code writes one, text and all. */
	const assistant = (id: string, output: number) => ({
		type: "assistant",
		message: {
			id,
			model: "claude-opus-5-5",
			content: [{ type: "text", text: "SECRET-REPLY-TEXT" }],
			usage: {
				input_tokens: 10,
				cache_creation_input_tokens: 0,
				cache_creation: {
					ephemeral_5m_input_tokens: 0,
					ephemeral_1h_input_tokens: 0,
				},
				cache_read_input_tokens: 0,
				output_tokens: output,
				speed: "standard",
				service_tier: "standard",
				inference_geo: "global",
			},
		},
	});

	/** A Claude config dir holding one transcript for `s1`. */
	function withTranscript(env: NodeJS.ProcessEnv): void {
		const configDir = join(env.ONLOOKER_DIR as string, "claude");
		const project = join(configDir, "projects", "-repo");
		mkdirSync(project, { recursive: true });
		writeFileSync(
			join(project, "s1.jsonl"),
			[
				{ type: "user", message: { content: "SECRET-PROMPT-TEXT" } },
				assistant("msg_1", 5),
				// The same request, once per content block.
				assistant("msg_1", 5),
				assistant("msg_2", 7),
			]
				.map((line) => JSON.stringify(line))
				.join("\n"),
		);
		env.CLAUDE_CONFIG_DIR = configDir;
	}

	const set = (env: NodeJS.ProcessEnv, extra: Partial<CliConfig>) =>
		writeConfig({ ...readStoredConfig(env), ...extra }, env);

	const sentSummaries = (fetchImpl: { mock: { calls: unknown[][] } }) =>
		(fetchImpl.mock.calls as FetchCall[])
			.filter(([url]) => leg(String(url)) === "sessions")
			.flatMap(([, init]) => JSON.parse(init.body).sessions) as Array<
			Record<string, unknown>
		>;

	const legs = (fetchImpl: { mock: { calls: unknown[][] } }) =>
		(fetchImpl.mock.calls as FetchCall[]).map(([url]) => leg(String(url)));

	it("reads no transcript, and sends no usage field, until turned on", async () => {
		const env = linked();
		withEventLog(env, [...session("s1"), ...session("s2")]);
		withTranscript(env);
		const fetchImpl = routed();
		const read = vi.spyOn(transcripts, "usageForSessions");

		await sync({ env, fetchImpl });

		expect(read).not.toHaveBeenCalled();
		read.mockRestore();
		const sent = sentSummaries(fetchImpl);
		expect(sent).toHaveLength(2);
		expect(sent.some((s) => "usage" in s)).toBe(false);
		expect(legs(fetchImpl)).not.toContain("usage");
	});

	it("sends nothing when turned off, the same as never turned on", async () => {
		const env = linked();
		set(env, { usage: false });
		withEventLog(env, session("s1"));
		withTranscript(env);
		const fetchImpl = routed();

		await sync({ env, fetchImpl });

		expect(sentSummaries(fetchImpl).some((s) => "usage" in s)).toBe(false);
	});

	it("sends each session's counts once on, counting a request once", async () => {
		const env = linked();
		set(env, { usage: true });
		withEventLog(env, [...session("s1"), ...session("s2")]);
		withTranscript(env);
		const fetchImpl = routed();

		await sync({ env, fetchImpl });

		const sent = sentSummaries(fetchImpl);
		expect(sent.find((s) => s.session_id === "s1")?.usage).toEqual({
			"claude-opus-5-5": {
				input: 20,
				cache_write_5m: 0,
				cache_write_1h: 0,
				cache_read: 0,
				output: 12,
			},
		});
		// No transcript: no field, so whatever was stored stays.
		expect(sent.find((s) => s.session_id === "s2")).not.toHaveProperty("usage");
		// Counts only: nothing of the prompt or the reply goes.
		expect(JSON.stringify(sent)).not.toContain("SECRET");
	});

	it("still reports the sessions when a transcript can't be read", async () => {
		const env = linked();
		set(env, { usage: true });
		withEventLog(env, session("s1"));
		withTranscript(env);
		// A directory where the transcript file should be.
		const path = join(env.CLAUDE_CONFIG_DIR as string, "projects", "-repo");
		rmSync(join(path, "s1.jsonl"));
		mkdirSync(join(path, "s1.jsonl"));
		const fetchImpl = routed();

		await sync({ env, fetchImpl });

		const sent = sentSummaries(fetchImpl);
		expect(sent).toHaveLength(1);
		expect(sent[0]).not.toHaveProperty("usage");
	});

	it("still reports the sessions when reading throws", async () => {
		const env = linked();
		set(env, { usage: true });
		withEventLog(env, session("s1"));
		const fetchImpl = routed();
		const read = vi
			.spyOn(transcripts, "usageForSessions")
			.mockRejectedValue(new TypeError("disk on fire at /secret/path"));

		const message = await sync({ env, fetchImpl });
		read.mockRestore();

		expect(sentSummaries(fetchImpl)).toHaveLength(1);
		expect(message).toContain("Token counts not read (TypeError).");
		expect(message).not.toContain("disk on fire");
		expect(message).not.toContain("/secret/path");
	});

	it("finishes a pending clear before the report, and then sends counts", async () => {
		const env = linked();
		set(env, { usage: true, usagePending: "clear" });
		withEventLog(env, session("s1"));
		withTranscript(env);
		const fetchImpl = routed();

		await sync({ env, fetchImpl });

		const order = legs(fetchImpl);
		expect(order.indexOf("usage")).toBeGreaterThanOrEqual(0);
		expect(order.indexOf("usage")).toBeLessThan(order.indexOf("sessions"));
		expect(readConfig(env).usagePending).toBeUndefined();
		expect(sentSummaries(fetchImpl)[0]).toHaveProperty("usage");
	});

	it("sends no counts, and says so, while the clear is refused", async () => {
		const env = linked();
		set(env, { usage: true, usagePending: "clear" });
		withEventLog(env, session("s1"));
		withTranscript(env);
		const fetchImpl = routed({
			usage: { ok: false, status: 503, json: async () => ({}) },
		});

		const message = await sync({ env, fetchImpl });

		expect(sentSummaries(fetchImpl).some((s) => "usage" in s)).toBe(false);
		expect(readConfig(env).usagePending).toBe("clear");
		expect(message).toMatch(/Could not clear the token counts/);
	});

	it("finishes a pending clear after off, and sends nothing", async () => {
		const env = linked();
		set(env, { usage: false, usagePending: "clear" });
		withEventLog(env, session("s1"));
		withTranscript(env);
		const fetchImpl = routed();

		await sync({ env, fetchImpl });

		expect(legs(fetchImpl)).toContain("usage");
		expect(sentSummaries(fetchImpl).some((s) => "usage" in s)).toBe(false);
		expect(readConfig(env).usagePending).toBeUndefined();
	});
});

/** ONL-355: tool names and failures from the transcripts, after `tool-usage on`. */
describe("sync reports tool usage", () => {
	const at = (minutesAgo: number) =>
		new Date(Date.now() - minutesAgo * 60_000).toISOString();

	const session = (session_id: string) =>
		Array.from({ length: 25 }, (_, i) => ({
			event_type: "tool.shell.exec",
			session_id,
			timestamp: at(25 - i),
		}));

	function withEventLog(env: NodeJS.ProcessEnv, lines: unknown[]): void {
		const dir = join(env.ONLOOKER_DIR as string, "logs");
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, "onlooker-events.jsonl"),
			`${lines.map((l) => JSON.stringify(l)).join("\n")}\n`,
		);
	}

	const call = (id: string, name: string, input: unknown, ts: string) => ({
		type: "assistant",
		timestamp: ts,
		message: { content: [{ type: "tool_use", id, name, input }] },
	});
	const result = (id: string, ts: string, isError: boolean) => ({
		type: "user",
		timestamp: ts,
		message: {
			content: [
				{
					type: "tool_result",
					tool_use_id: id,
					is_error: isError,
					content: "SECRET-OUTPUT",
				},
			],
		},
	});

	/** A Claude config dir holding one transcript for `s1`: a failed and a passed Bash call. */
	function withTranscript(env: NodeJS.ProcessEnv): void {
		const configDir = join(env.ONLOOKER_DIR as string, "claude");
		const project = join(configDir, "projects", "-repo");
		mkdirSync(project, { recursive: true });
		const t = (s: number) => new Date(Date.now() - s * 1000).toISOString();
		writeFileSync(
			join(project, "s1.jsonl"),
			[
				{ type: "user", message: { content: "SECRET-PROMPT-TEXT" } },
				call("a", "Bash", { command: "git push SECRET-ARG" }, t(30)),
				result("a", t(29), true),
				call("b", "Bash", { command: "git push SECRET-ARG" }, t(20)),
				result("b", t(19), false),
				call("c", "Read", { file_path: "/SECRET/path" }, t(10)),
				result("c", t(9), false),
			]
				.map((line) => JSON.stringify(line))
				.join("\n"),
		);
		env.CLAUDE_CONFIG_DIR = configDir;
	}

	const set = (env: NodeJS.ProcessEnv, extra: Partial<CliConfig>) =>
		writeConfig({ ...readStoredConfig(env), ...extra }, env);

	const sentSummaries = (fetchImpl: { mock: { calls: unknown[][] } }) =>
		(fetchImpl.mock.calls as FetchCall[])
			.filter(([url]) => leg(String(url)) === "sessions")
			.flatMap(([, init]) => JSON.parse(init.body).sessions) as Array<
			Record<string, unknown>
		>;

	const legs = (fetchImpl: { mock: { calls: unknown[][] } }) =>
		(fetchImpl.mock.calls as FetchCall[]).map(([url]) => leg(String(url)));

	it("reads no transcript for tools, and sends no tools field, until turned on", async () => {
		const env = linked();
		withEventLog(env, [...session("s1"), ...session("s2")]);
		withTranscript(env);
		const fetchImpl = routed();
		const read = vi.spyOn(transcripts, "toolsForSessions");

		await sync({ env, fetchImpl });

		expect(read).not.toHaveBeenCalled();
		read.mockRestore();
		const sent = sentSummaries(fetchImpl);
		expect(sent).toHaveLength(2);
		expect(sent.some((s) => "tools" in s)).toBe(false);
		expect(legs(fetchImpl)).not.toContain("tools");
	});

	it("sends nothing when turned off", async () => {
		const env = linked();
		set(env, { toolUsage: false });
		withEventLog(env, session("s1"));
		withTranscript(env);
		const fetchImpl = routed();

		await sync({ env, fetchImpl });

		expect(sentSummaries(fetchImpl).some((s) => "tools" in s)).toBe(false);
	});

	it("sends each session's tools once on, with only the allowed fields", async () => {
		const env = linked();
		set(env, { toolUsage: true });
		withEventLog(env, [...session("s1"), ...session("s2")]);
		withTranscript(env);
		const fetchImpl = routed();
		const out = vi.spyOn(console, "log");
		const errOut = vi.spyOn(console, "error");

		const message = await sync({ env, fetchImpl });

		const sent = sentSummaries(fetchImpl);
		const tools = sent.find((s) => s.session_id === "s1")?.tools as {
			by_tool: Record<string, { calls: number; failed: number }>;
			marks: Array<Record<string, unknown>>;
		};
		expect(Object.keys(tools).sort()).toEqual(["by_tool", "marks"]);
		expect(tools.by_tool).toEqual({
			Bash: { calls: 2, failed: 1 },
			Read: { calls: 1, failed: 0 },
		});
		expect(tools.marks.length).toBeGreaterThan(0);
		for (const mark of tools.marks) {
			for (const key of Object.keys(mark)) {
				expect(["at", "tool", "program", "fingerprint", "failed"]).toContain(
					key,
				);
			}
		}
		// No transcript: no field, so whatever was stored stays.
		expect(sent.find((s) => s.session_id === "s2")).not.toHaveProperty("tools");
		const wire = JSON.stringify(sent);
		expect(wire).not.toContain("SECRET");
		// The stored secret never leaves, in a body or in output.
		const KEY = readConfig(env).toolUsageSecret as string;
		expect(KEY).toMatch(/^[0-9a-f]{64}$/);
		const bodies = (fetchImpl.mock.calls as FetchCall[])
			.map(([, init]) => init?.body ?? "")
			.join("\n");
		expect(bodies).not.toContain(KEY);
		const logged = JSON.stringify([out.mock.calls, errOut.mock.calls, message]);
		expect(logged).not.toContain(KEY);
		out.mockRestore();
		errOut.mockRestore();
	});

	it("keeps the secret across runs and writes it 0600", async () => {
		const env = linked();
		set(env, { toolUsage: true });
		withEventLog(env, session("s1"));
		withTranscript(env);

		await sync({ env, fetchImpl: routed() });
		const first = readConfig(env).toolUsageSecret;
		const again = routed();
		await sync({ env, fetchImpl: again });

		expect(readConfig(env).toolUsageSecret).toBe(first);
		expect(
			statSync(join(env.ONLOOKER_DIR as string, "cli.json")).mode & 0o777,
		).toBe(0o600);
		// The same secret makes the same codes.
		const marks = (s: Record<string, unknown>[]) =>
			(s[0].tools as { marks: unknown[] }).marks;
		expect(marks(sentSummaries(again)).length).toBeGreaterThan(0);
	});

	it("still reports the sessions when a transcript can't be read", async () => {
		const env = linked();
		set(env, { toolUsage: true });
		withEventLog(env, session("s1"));
		withTranscript(env);
		const path = join(env.CLAUDE_CONFIG_DIR as string, "projects", "-repo");
		rmSync(join(path, "s1.jsonl"));
		mkdirSync(join(path, "s1.jsonl"));
		const fetchImpl = routed();

		await sync({ env, fetchImpl });

		const sent = sentSummaries(fetchImpl);
		expect(sent).toHaveLength(1);
		expect(sent[0]).not.toHaveProperty("tools");
	});

	it("still reports the sessions when reading throws", async () => {
		const env = linked();
		set(env, { toolUsage: true });
		withEventLog(env, session("s1"));
		const fetchImpl = routed();
		const read = vi
			.spyOn(transcripts, "toolsForSessions")
			.mockRejectedValue(new TypeError("disk on fire at /secret/path"));

		const message = await sync({ env, fetchImpl });
		read.mockRestore();

		expect(sentSummaries(fetchImpl)).toHaveLength(1);
		expect(message).toContain("Tool usage not read (TypeError).");
		expect(message).not.toContain("disk on fire");
		expect(message).not.toContain("/secret/path");
	});

	it("names a thrown non-error as Error", async () => {
		const env = linked();
		set(env, { toolUsage: true });
		withEventLog(env, session("s1"));
		const fetchImpl = routed();
		const read = vi
			.spyOn(transcripts, "toolsForSessions")
			.mockRejectedValue(Object.create(null));

		const message = await sync({ env, fetchImpl });
		read.mockRestore();

		expect(message).toContain("Tool usage not read (Error).");
	});

	it("reads usage and tools in one sync, each on its own gate", async () => {
		const env = linked();
		set(env, { toolUsage: true, usage: false });
		withEventLog(env, session("s1"));
		withTranscript(env);
		const fetchImpl = routed();

		await sync({ env, fetchImpl });

		const sent = sentSummaries(fetchImpl)[0];
		expect(sent).toHaveProperty("tools");
		expect(sent).not.toHaveProperty("usage");
	});

	it("turning it off records false before it clears, and a failed clear retries at the next sync and sends no tools meanwhile", async () => {
		const env = linked();
		set(env, { toolUsage: true });
		await toolUsageCommand("off", {
			env,
			fetchImpl: vi.fn().mockResolvedValue({
				ok: false,
				status: 503,
				json: async () => ({}),
			}) as unknown as typeof fetch,
		});
		expect(readConfig(env)).toMatchObject({
			toolUsage: false,
			toolUsagePending: "clear",
		});
		withEventLog(env, session("s1"));
		withTranscript(env);

		// Turned back on while the clear is still refused: no tools go.
		set(env, { toolUsage: true });
		const refused = routed({
			tools: { ok: false, status: 503, json: async () => ({}) },
		});
		const message = await sync({ env, fetchImpl: refused });
		expect(sentSummaries(refused).some((s) => "tools" in s)).toBe(false);
		expect(readConfig(env).toolUsagePending).toBe("clear");
		expect(message).toMatch(/Could not clear the tool usage/);

		// The retry lands before the report, then tools are sent.
		const fetchImpl = routed();
		await sync({ env, fetchImpl });
		const order = legs(fetchImpl);
		expect(order.indexOf("tools")).toBeGreaterThanOrEqual(0);
		expect(order.indexOf("tools")).toBeLessThan(order.indexOf("sessions"));
		expect(readConfig(env).toolUsagePending).toBeUndefined();
		expect(sentSummaries(fetchImpl)[0]).toHaveProperty("tools");
	});

	it("finishes a pending clear after off, and sends nothing", async () => {
		const env = linked();
		set(env, { toolUsage: false, toolUsagePending: "clear" });
		withEventLog(env, session("s1"));
		withTranscript(env);
		const fetchImpl = routed();

		await sync({ env, fetchImpl });

		expect(legs(fetchImpl)).toContain("tools");
		expect(sentSummaries(fetchImpl).some((s) => "tools" in s)).toBe(false);
		expect(readConfig(env).toolUsagePending).toBeUndefined();
	});
});

/**
 * The second half of the round trip.
 *
 * Receiving runs on every exit, including the ones that found nothing to push:
 * while the pool is empty that is every machine, and a machine with nothing to
 * send is exactly the one that most needs to receive.
 */
describe("sync pulls triggers", () => {
	const trigger = {
		id: "01KZ45MKAM734ZS7JK24D2DK0S",
		lesson_id: "01KZ45MKAM734ZS7JK24D2DK0R",
		kind: "command",
		pattern: "git push",
		timing: "after",
		revision: 1,
		status: "active",
		author: "person",
		created_at: "2026-12-13T00:00:00.000Z",
		updated_at: "2026-12-13T00:00:00.000Z",
	};

	it("sync pulls triggers into triggers.json", async () => {
		const env = linked();
		const fetchImpl = routed({
			triggers: {
				ok: true,
				status: 200,
				json: async () => ({ triggers: [trigger] }),
			},
		});
		const text = stripSgr(await sync({ env, fetchImpl }));
		const file = readTriggers(env);
		expect(file?.triggers).toEqual([trigger]);
		expect(file?.pulled_at).not.toBe("");
		expect(text).not.toMatch(/Triggers not pulled/);
	});

	it("a failed trigger pull is one notice line and the rest of sync still reports", async () => {
		const env = linked();
		const fetchImpl = routed({
			triggers: {
				ok: false,
				status: 503,
				json: async () => ({ error: { message: "down" } }),
			},
		});
		const text = stripSgr(await sync({ env, fetchImpl }));
		const lines = text.split("\n").filter((l) => /Triggers not pulled/.test(l));
		expect(lines).toHaveLength(1);
		expect(lines[0]).toMatch(/^○ Triggers not pulled: /);
		// The rest of sync still said its piece.
		expect(text).toMatch(/No lessons to send/);
		expect(readTriggers(env)).toBeNull();
	});

	it("keeps the triggers it understands and says how many need a newer CLI", async () => {
		const env = linked();
		const fetchImpl = routed({
			triggers: {
				ok: true,
				status: 200,
				json: async () => ({
					triggers: [
						trigger,
						{
							...trigger,
							id: "01KZ45MKAM734ZS7JK24D2DK0T",
							timing: "before",
						},
					],
				}),
			},
		});
		const text = stripSgr(await sync({ env, fetchImpl }));
		expect(readTriggers(env)?.triggers).toEqual([trigger]);
		expect(text).toMatch(/^○ 1 trigger needs a newer onlooker/m);
		expect(text).not.toMatch(/Triggers not pulled/);
	});
});

describe("sync receives as well as pushes", () => {
	const FIXTURE = JSON.parse(readFileSync(FIXTURE_PATH, "utf8"));

	const arriving = (seq: number, id: string) => ({
		ok: true,
		status: 200,
		json: async () => ({
			lessons: [{ seq, lesson: { ...FIXTURE, id } }],
			cursor: seq,
			has_more: false,
		}),
	});

	it("pulls after pushing", async () => {
		const env = withPlugins(linked(), ["librarian@onlooker-community"]);
		withLessons(env, 1);
		const fetchImpl = routed();

		await sync({ env, fetchImpl });

		expect(fetchImpl.mock.calls.map(([url]) => leg(String(url)))).toEqual([
			"inventory",
			"push",
			"pull",
			"triggers",
		]);
	});

	it("says how many lessons arrived", async () => {
		const env = withPlugins(linked(), ["librarian@onlooker-community"]);
		const fetchImpl = routed({
			pull: arriving(1, "01KZ45MKAM734ZS7JK24D2DK0S"),
		});

		const message = await sync({ env, fetchImpl });

		expect(message).toMatch(/received 1 lesson/i);
		expect(message).toMatch(/1 new/i);
	});

	// A healthy idle machine and a broken one must not read alike.
	it("distinguishes an empty pool from a failure", async () => {
		const env = withPlugins(linked(), ["librarian@onlooker-community"]);

		const quiet = await sync({ env, fetchImpl: routed() });
		expect(quiet).toMatch(/received nothing: the pool holds nothing/i);

		const broken = await sync({
			env,
			fetchImpl: routed({
				pull: { ok: false, status: 500, json: async () => ({ error: "boom" }) },
			}),
		});
		expect(broken).toMatch(/received nothing:/i);
		expect(broken).not.toMatch(/holds nothing/i);
	});

	// The push is what someone ran the command for; a later step must not
	// erase its result.
	it("still reports a successful push when the pull fails", async () => {
		const env = withPlugins(linked(), ["librarian@onlooker-community"]);
		withLessons(env, 1);
		const fetchImpl = routed({
			pull: { ok: false, status: 500, json: async () => ({ error: "boom" }) },
		});

		const message = await sync({ env, fetchImpl });

		expect(message).toMatch(/sent 1 lesson/i);
		expect(message).toMatch(/received nothing/i);
	});

	// The API validated it, so a refusal here means this CLI is the older
	// side. Upgrading is the only thing that brings the lesson in.
	it("says a held lesson is waiting on an upgrade", async () => {
		const env = withPlugins(linked(), ["librarian@onlooker-community"]);
		const fetchImpl = routed({
			pull: {
				ok: true,
				status: 200,
				json: async () => ({
					lessons: [
						{
							seq: 1,
							lesson: {
								...FIXTURE,
								id: "01KZ45MKAM734ZS7JK24D2DK0S",
								counter_observations: [],
							},
						},
					],
					cursor: 1,
					has_more: false,
				}),
			},
		});

		const message = await sync({ env, fetchImpl });

		expect(message).toMatch(/1 lesson held/i);
		expect(message).toMatch(/seq 1/);
		expect(message).toMatch(/upgrade the cli/i);
	});

	it("says when a held lesson finally arrives", async () => {
		const env = withPlugins(linked(), ["librarian@onlooker-community"]);
		// The retry reads the window below seq 1; the main loop then reads
		// from the cursor, past it, and finds nothing new.
		const retry = routed({ pull: arriving(1, "01KZ45MKAM734ZS7JK24D2DK0S") });
		const fetchImpl = vi
			.fn()
			.mockImplementation(async (url: unknown, init: { body: string }) =>
				String(url).includes("since=0")
					? retry(url, init)
					: routed()(url, init),
			);
		mkdirSync(join(env.ONLOOKER_DIR as string, "mirror"), { recursive: true });
		writeFileSync(
			join(env.ONLOOKER_DIR as string, "mirror", "cursor.json"),
			JSON.stringify({ seq: 1, held: [1] }),
		);

		const message = await sync({ env, fetchImpl });

		expect(message).toMatch(/received 1 lesson/i);
		expect(message).toMatch(/1 of them held/i);
		expect(message).not.toMatch(/upgrade/i);
	});

	it("names both sequences when the pool skips one", async () => {
		const env = withPlugins(linked(), ["librarian@onlooker-community"]);
		const fetchImpl = routed({
			// Against a fresh cursor of 0, a window starting at 2 means 1 is gone.
			pull: arriving(2, "01KZ45MKAM734ZS7JK24D2DK0S"),
		});

		const message = await sync({ env, fetchImpl });

		expect(message).toMatch(/skipped 1/i);
		expect(message).toMatch(/answered with 2/i);
	});

	it("receives even when there was nothing to push", async () => {
		const env = withPlugins(linked(), ["librarian@onlooker-community"]);
		mkdirSync(join(env.ONLOOKER_DIR as string, "librarian"), {
			recursive: true,
		});
		const fetchImpl = routed({
			pull: arriving(1, "01KZ45MKAM734ZS7JK24D2DK0S"),
		});

		const message = await sync({ env, fetchImpl });

		expect(message).toMatch(/no lessons to send/i);
		expect(message).toMatch(/received 1 lesson/i);
		expect(lessonPushes(fetchImpl)).toHaveLength(0);
	});
});

describe("sync styling", () => {
	const COLOR = { color: true, width: Number.POSITIVE_INFINITY };

	it("marks a successful push with a check", async () => {
		const env = linked();
		withLessons(env, 2);
		const message = await sync({ env, fetchImpl: accepts() });
		expect(message.split("\n")[0]).toMatch(/^✓ Sent 2 lessons/);
	});

	it("does not dress a healthy idle pull as a warning", async () => {
		const env = linked();
		withLessons(env, 1);
		const message = await sync({ env, fetchImpl: accepts() });
		expect(message).toContain(
			"Received nothing: the pool holds nothing this machine does not.",
		);
		expect(message).not.toContain("○ Received nothing");
	});

	// The rule ui.ts exists to keep: color is emphasis, never words.
	it("says exactly the same words with color on", async () => {
		const env = linked();
		withLessons(env, 2);
		const plain = await sync({ env, fetchImpl: accepts() });
		const colored = await sync({ env, fetchImpl: accepts(), theme: COLOR });
		expect(colored).not.toBe(plain);
		expect(stripSgr(colored)).toBe(plain);
	});
});

// ONL-242. Past 1,000 requests a minute the API answers 429 with Retry-After.
describe("sync on 429", () => {
	const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

	/** `count` approved lessons, each with its own id, in send order. */
	function withDistinctLessons(env: NodeJS.ProcessEnv, count: number) {
		const dir = join(
			env.ONLOOKER_DIR as string,
			"librarian",
			"4c1de90ab372",
			"lessons",
			"approved",
		);
		mkdirSync(dir, { recursive: true });
		const fixture = JSON.parse(readFileSync(FIXTURE_PATH, "utf8"));
		const ids: string[] = [];
		for (let i = 0; i < count; i++) {
			const id = `01KZ45MKAM734ZS7JK24D2D${CROCKFORD[Math.floor(i / 32)]}${CROCKFORD[i % 32]}0`;
			ids.push(id);
			// Zero-padded so the files list, and so batch, in this order.
			writeFileSync(
				join(dir, `lesson-${String(i).padStart(3, "0")}.json`),
				JSON.stringify({ ...fixture, id }),
			);
		}
		return ids;
	}

	const limited = {
		ok: false,
		status: 429,
		headers: new Headers({ "Retry-After": "60" }),
		json: async () => ({
			error: { code: "rate_limited", message: "Too many requests" },
		}),
	};

	/** The push leg answers from `pushReplies` in order, then succeeds. */
	const pushAnswers = (pushReplies: Array<"429" | "ok" | "401">) => {
		let push = 0;
		const ok = routed();
		return vi
			.fn()
			.mockImplementation(async (url: unknown, init: { body: string }) => {
				if (leg(String(url)) !== "push") return ok(url, init);
				const reply = pushReplies[push++] ?? "ok";
				if (reply === "429") return limited;
				if (reply === "401")
					return { ok: false, status: 401, json: async () => ({}) };
				return ok(url, init);
			});
	};

	const retry = () => ({
		sleep: vi.fn().mockResolvedValue(undefined),
		onWait: vi.fn(),
	});

	it("waits out a 429 on a push and finishes the sync", async () => {
		const env = linked();
		withLessons(env, 1);
		const options = retry();
		const message = await sync({
			env,
			fetchImpl: pushAnswers(["429"]),
			retry: options,
		});
		expect(message).toMatch(/sent 1 lesson: 1 new/i);
		expect(options.sleep).toHaveBeenCalledWith(60_000);
	});

	// Before this, the 429 escaped the push loop: nothing recorded what the
	// first batch stored, and the pull never ran.
	describe("when a later batch stays limited", () => {
		async function run() {
			const env = linked();
			const ids = withDistinctLessons(env, 150);
			const fetchImpl = pushAnswers(["ok", "429", "429"]);
			const error = await sync({ env, fetchImpl, retry: retry() }).catch(
				(caught) => caught,
			);
			return { env, ids, fetchImpl, error };
		}

		it("fails as transient, so the exit code says run it again", async () => {
			const { error } = await run();
			expect(error).toMatchObject({ failure: { kind: "transient" } });
		});

		it("names the lessons that were not sent, and why", async () => {
			const { ids, error } = await run();
			expect(error.message).toMatch(/50 lesson\(s\) were not stored/);
			expect(error.message).toMatch(/429: Too many requests/);
			expect(error.message).toContain(ids[149]);
			expect(error.message).not.toContain(`${ids[0]}:`);
		});

		it("keeps the count of what landed", async () => {
			const { error } = await run();
			expect(error.message).toMatch(/sent 150 lessons: 100 new/i);
		});

		it("records the batch that landed", async () => {
			const { env, ids } = await run();
			const record = readPushed(env);
			expect(record.kind).toBe("found");
			if (record.kind !== "found") return;
			expect(Object.keys(record.lessons).sort()).toEqual(
				ids.slice(0, 100).sort(),
			);
		});

		it("still pulls", async () => {
			const { fetchImpl, error } = await run();
			const legs = fetchImpl.mock.calls.map(([url]) => leg(String(url)));
			expect(legs).toContain("pull");
			expect(error.message).toMatch(/received nothing/i);
		});

		it("sends no batch after the one that was refused", async () => {
			const env = linked();
			withDistinctLessons(env, 250);
			const fetchImpl = pushAnswers(["ok", "429", "429"]);
			const error = await sync({ env, fetchImpl, retry: retry() }).catch(
				(caught) => caught,
			);
			// One accepted, one refused and its one retry. The third batch would
			// meet the same limit, so it is reported rather than sent.
			expect(lessonPushes(fetchImpl)).toHaveLength(3);
			expect(error.message).toMatch(/150 lesson\(s\) were not stored/);
		});
	});

	// Only a transient refusal is held for the next run. A revoked token is
	// not fixed by running sync again, and its exit code must not say so.
	it("still fails a push 401 as unauthorized", async () => {
		const env = linked();
		withLessons(env, 1);
		await expect(
			sync({ env, fetchImpl: pushAnswers(["401"]), retry: retry() }),
		).rejects.toMatchObject({ failure: { kind: "unauthorized" } });
	});
});
