import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Failure } from "../api";
import { run, usage } from "../cli";
import { doctor } from "../commands/doctor";
import { startCheck } from "../commands/start-check";
import { sync } from "../commands/sync";
import { CliError } from "../errors";
import { reportCrash } from "../monitoring";
import { PLAIN, stripSgr } from "../ui";

// Wraps the real `sync` rather than replacing it, so the last test in this file
// can exercise the genuine wiring while the rest inject the failure they need.
vi.mock("../commands/sync", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../commands/sync")>();
	return { sync: vi.fn(actual.sync) };
});

// Mocked rather than wrapped: `doctor` surveys the real machine, and these
// tests exist to pin the dispatch branch's plumbing, not to re-run the
// survey. `streams.test.ts` and `doctor.test.ts` already cover the survey
// itself.
vi.mock("../commands/doctor", () => ({ doctor: vi.fn() }));

// Mocked for the same reason: it reads the real machine's processes and logs.
// `start-check.test.ts` covers the check itself.
vi.mock("../commands/start-check", () => ({ startCheck: vi.fn() }));

// Mocked for every test here. `run` is called with an empty env, and the real
// reportCrash would read the developer's own ~/.onlooker/cli.json, so a
// machine that opted in would send reports from the test suite.
vi.mock("../monitoring", () => ({ reportCrash: vi.fn(async () => false) }));

const mockedSync = vi.mocked(sync);
const mockedDoctor = vi.mocked(doctor);
const mockedStartCheck = vi.mocked(startCheck);
const mockedReport = vi.mocked(reportCrash);
const invoke = (...args: string[]) => run(["node", "onlooker", ...args], {});

let out: string[] = [];
let err: string[] = [];

beforeEach(() => {
	mockedReport.mockClear();
	out = [];
	err = [];
	vi.spyOn(console, "log").mockImplementation((...parts) => {
		out.push(parts.join(" "));
	});
	vi.spyOn(console, "error").mockImplementation((...parts) => {
		err.push(parts.join(" "));
	});
});

afterEach(() => {
	vi.restoreAllMocks();
});

/**
 * The exit-code contract is the reason this CLI was rewritten, and until now
 * nothing held it in place. The retired CLI answered every failure the same
 * way, so a script wrapping it could not tell "your wifi dropped" from "the
 * endpoint moved" and retried both forever. 2 means try again; 1 means go look.
 */
describe("run", () => {
	const cases: Array<[Failure, number]> = [
		[{ kind: "transient", message: "the API answered 503" }, 2],
		[{ kind: "unauthorized", message: "that machine token was rejected" }, 1],
		[{ kind: "gone", message: "the endpoint this CLI expects is gone" }, 1],
		[{ kind: "rejected", message: "the API rejected the request" }, 1],
	];

	for (const [failure, code] of cases) {
		it(`exits ${code} on a ${failure.kind} failure, and says why`, async () => {
			mockedSync.mockRejectedValueOnce(new ApiError(failure));
			expect(await invoke("sync")).toBe(code);
			expect(err.join("\n")).toContain(failure.message);
		});
	}

	// Not every throw is an `ApiError`. Reading `.failure` off a plain Error has
	// to produce exit 1, not a crash inside the handler that was meant to report
	// the crash.
	it("exits 1 on an error carrying no failure, without crashing", async () => {
		mockedSync.mockRejectedValueOnce(new Error("EACCES: permission denied"));
		expect(await invoke("sync")).toBe(1);
		expect(err.join("\n")).toContain("EACCES: permission denied");
	});

	it("exits 0 and prints what the command returned", async () => {
		mockedSync.mockResolvedValueOnce("Synced 2 lessons: 2 new.");
		expect(await invoke("sync")).toBe(0);
		expect(out.join("\n")).toContain("Synced 2 lessons: 2 new.");
	});

	for (const flag of ["--help", "-h", "help"]) {
		it(`exits 0 and prints usage on \`${flag}\``, async () => {
			expect(await invoke(flag)).toBe(0);
			expect(out.join("\n")).toContain("onlooker sync");
			expect(err).toEqual([]);
		});
	}

	it("exits 0 and prints usage on a bare invocation", async () => {
		expect(await invoke()).toBe(0);
		expect(out.join("\n")).toContain("onlooker sync");
	});

	// A typo must not print the same bytes to the same stream as `--help`. The
	// exit code already differs, but a person reading the terminal sees only the
	// usage and no reason to think anything went wrong.
	it("names the command it did not recognize, on stderr", async () => {
		expect(await invoke("snyc")).toBe(1);
		expect(err.join("\n")).toMatch(/unknown command: snyc/);
		expect(out).toEqual([]);
	});

	it("lists doctor in the usage text", async () => {
		await invoke("--help");
		expect(out.join("\n")).toContain("onlooker doctor");
	});

	it("lists crash-reports in the usage text", async () => {
		await invoke("--help");
		expect(out.join("\n")).toContain("onlooker crash-reports");
	});

	// `doctor` is the one command that hands `run` its own exit code instead
	// of throwing one, so the mapping above cannot stand in for it. Both
	// codes are covered on purpose: a stopped stream turning into exit 1 is
	// the entire reason this command exists, and a regression that dropped
	// `report.code` in favor of the shared `return 0` would still pass every
	// other test in this file.
	it("returns doctor's own code, and prints its report to stdout", async () => {
		mockedDoctor.mockResolvedValueOnce({
			text: "all streams recording",
			code: 0,
		});
		expect(await invoke("doctor")).toBe(0);
		expect(out.join("\n")).toContain("all streams recording");
		expect(err).toEqual([]);
	});

	it("returns doctor's own code when it found something wrong", async () => {
		mockedDoctor.mockResolvedValueOnce({ text: "bursar stopped", code: 1 });
		expect(await invoke("doctor")).toBe(1);
		expect(out.join("\n")).toContain("bursar stopped");
		expect(err).toEqual([]);
	});

	// A shared checkout is exit 1 with the report on stdout, like a stopped
	// stream is for doctor.
	it("returns start-check's own code and passes it the issue", async () => {
		mockedStartCheck.mockResolvedValueOnce({
			text: "a1b2c3d4 also works in this checkout",
			code: 1,
		});
		expect(await invoke("start-check", "ONL-322")).toBe(1);
		expect(mockedStartCheck).toHaveBeenCalledWith(
			expect.objectContaining({ issue: "ONL-322" }),
		);
		expect(out.join("\n")).toContain("also works in this checkout");
		expect(err).toEqual([]);
	});

	// The real `sync`, not the injected failure: the mapping above is only worth
	// anything if the dispatcher is wired to the actual commands.
	it("carries a real command failure out as an exit code", async () => {
		const previous = process.env.ONLOOKER_DIR;
		process.env.ONLOOKER_DIR = mkdtempSync(join(tmpdir(), "onlooker-cli-"));
		try {
			expect(await invoke("sync")).toBe(1);
			expect(err.join("\n")).toMatch(/onlooker link/);
		} finally {
			if (previous === undefined) delete process.env.ONLOOKER_DIR;
			else process.env.ONLOOKER_DIR = previous;
		}
	});
});

describe("presentation", () => {
	it("opens a command's report with the header pill", async () => {
		mockedSync.mockResolvedValueOnce("✓ Synced 2 lessons: 2 new.");
		await invoke("sync");
		expect(out.join("\n")).toBe(
			" ONLOOKER  sync\n\n✓ Synced 2 lessons: 2 new.",
		);
	});

	it("marks an error on stderr without changing its words", async () => {
		mockedSync.mockRejectedValueOnce(new Error("EACCES: permission denied"));
		await invoke("sync");
		expect(err.join("\n")).toBe("✕ EACCES: permission denied");
	});

	it("strips styling a thrown message carried, when stderr is plain", async () => {
		mockedSync.mockRejectedValueOnce(
			new Error("\u001b[38;5;214m○\u001b[0m Inventory not reported: offline"),
		);
		await invoke("sync");
		expect(err.join("\n")).toBe("✕ ○ Inventory not reported: offline");
	});

	it("prints usage under the pill with every command aligned", async () => {
		await invoke("--help");
		const text = out.join("\n");
		expect(text.split("\n")[0]).toBe(
			" ONLOOKER  push approved lessons to app.onlooker.dev",
		);
		// The column is as wide as the longest name, `project-labels`, plus two.
		expect(text).toContain("  onlooker link            connect this machine");
		expect(text).toContain(
			"  onlooker playbook        which mirrored lessons apply here",
		);
		expect(text).toContain(
			"  onlooker crash-reports   whether this CLI may report its own crashes",
		);
		expect(text).toContain(
			"  onlooker project-labels  whether sync may name your projects from git",
		);
	});

	it("colors usage only when the theme says so", () => {
		expect(usage(PLAIN)).not.toContain("\u001b[");
		expect(stripSgr(usage({ color: true, width: 80 }))).toBe(usage(PLAIN));
	});
});

describe("run, when something crashes", () => {
	it("reports an unexpected error with the command it came from", async () => {
		const error = new TypeError("cannot read properties of undefined");
		mockedSync.mockRejectedValueOnce(error);
		expect(await invoke("sync")).toBe(1);
		expect(mockedReport).toHaveBeenCalledWith(
			error,
			{ command: "sync" },
			{
				env: {},
			},
		);
	});

	for (const [what, error] of [
		["an ApiError", new ApiError({ kind: "transient", message: "503" })],
		["a CliError", new CliError("No token entered. Nothing was changed.")],
		[
			"a system error",
			Object.assign(new Error("EACCES: permission denied"), {
				code: "EACCES",
			}),
		],
	] as const) {
		it(`never reports ${what}`, async () => {
			mockedSync.mockRejectedValueOnce(error);
			await invoke("sync");
			expect(mockedReport).not.toHaveBeenCalled();
		});
	}

	// The exit code and the error line are the contract scripts read. A
	// report must add to them, never change them.
	it("keeps the exit code and message, and adds one line when sent", async () => {
		mockedSync.mockRejectedValueOnce(new TypeError("boom"));
		mockedReport.mockResolvedValueOnce(true);
		expect(await invoke("sync")).toBe(1);
		expect(err[0]).toContain("boom");
		expect(err[1]).toBe(
			"reported this crash (onlooker crash-reports off to stop)",
		);
		expect(err).toHaveLength(2);
	});

	it("adds nothing when the report did not go", async () => {
		mockedSync.mockRejectedValueOnce(new TypeError("boom"));
		expect(await invoke("sync")).toBe(1);
		expect(err).toHaveLength(1);
	});

	// argv[2] is whatever was typed. A path or a pasted token in that slot
	// must not become a tag, so only a known command's name is sent.
	for (const [argv, tag] of [
		[["status"], "status"],
		[[], "none"],
		[["/Volumes/Work/client-repo"], "other"],
		[["--help"], "other"],
	] as const) {
		it(`tags a crash under ${JSON.stringify(argv)} as ${tag}`, async () => {
			await run(["node", "onlooker", ...argv], { ONLOOKER_CRASH_TEST: "1" });
			expect(mockedReport.mock.calls[0]?.[1]).toEqual({ command: tag });
		});
	}

	it("crashes on purpose under ONLOOKER_CRASH_TEST=1, to check delivery", async () => {
		expect(
			await run(["node", "onlooker", "status"], { ONLOOKER_CRASH_TEST: "1" }),
		).toBe(1);
		expect(mockedReport.mock.calls[0]?.[0]).toBeInstanceOf(TypeError);
	});
});
