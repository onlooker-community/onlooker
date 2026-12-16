import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { readEventEnvelopes, scanEvents, scanHooks } from "../eventlog";
import { readHookRows, readSessionPlaces } from "../inflight";
import { logParts, readLog } from "../log-segments";

const jsonl = (records: unknown[]): string =>
	records.map((r) => `${JSON.stringify(r)}\n`).join("");

/** A temp logs/ directory holding `files`, named relative to it. */
function withLogs(files: Record<string, string | Buffer>): {
	env: NodeJS.ProcessEnv;
	logs: string;
} {
	const dir = mkdtempSync(join(tmpdir(), "onlooker-segments-"));
	const logs = join(dir, "logs");
	mkdirSync(logs, { recursive: true });
	for (const [name, content] of Object.entries(files)) {
		writeFileSync(join(logs, name), content);
	}
	return { env: { ONLOOKER_DIR: dir }, logs };
}

async function collect(lines: AsyncIterable<string>): Promise<string[]> {
	const out: string[] = [];
	for await (const line of lines) out.push(line);
	return out;
}

describe("logParts", () => {
	it("lists month segments oldest first, then a rotation in progress, then the live file", () => {
		const { logs } = withLogs({
			"onlooker-events.jsonl": "",
			"onlooker-events.2026-12.jsonl.gz": gzipSync(""),
			"onlooker-events.2026-09.jsonl.gz": gzipSync(""),
			"onlooker-events.rotating-4242.jsonl": "",
			// Another log's segments, and names that only look like segments.
			"hook-health.2026-11.jsonl.gz": gzipSync(""),
			"onlooker-events.2026-13x.jsonl.gz": gzipSync(""),
			"onlooker-events.2026-10.jsonl.gz.tmp": "",
		});
		expect(
			logParts(join(logs, "onlooker-events.jsonl")).map((p) => [
				p.path.slice(logs.length + 1),
				p.gzip,
			]),
		).toEqual([
			["onlooker-events.2026-09.jsonl.gz", true],
			["onlooker-events.2026-12.jsonl.gz", true],
			["onlooker-events.rotating-4242.jsonl", false],
			["onlooker-events.jsonl", false],
		]);
	});

	it("is empty when the log has never been written", () => {
		const { logs } = withLogs({});
		expect(logParts(join(logs, "onlooker-events.jsonl"))).toEqual([]);
	});

	it("is empty when the logs directory does not exist", () => {
		expect(logParts(join(tmpdir(), "no-such-onlooker", "x.jsonl"))).toEqual([]);
	});
});

describe("readLog", () => {
	it("reads every part in order as one run of lines, through a multi-member segment", async () => {
		const { logs } = withLogs({
			// A month's segment is appended to as another gzip member.
			"onlooker-events.2026-11.jsonl.gz": Buffer.concat([
				gzipSync("a\nb\n"),
				gzipSync("c\n"),
			]),
			"onlooker-events.jsonl": "d\ne\n",
		});
		const log = readLog(logParts(join(logs, "onlooker-events.jsonl")));
		expect(await collect(log.lines)).toEqual(["a", "b", "c", "d", "e"]);
		expect(log.tailTorn()).toBe(false);
	});

	it("says the tail is torn when the live file's last byte is not a newline", async () => {
		const { logs } = withLogs({
			"onlooker-events.2026-11.jsonl.gz": gzipSync("a\n"),
			"onlooker-events.jsonl": 'b\n{"half',
		});
		const log = readLog(logParts(join(logs, "onlooker-events.jsonl")));
		expect(await collect(log.lines)).toEqual(["a", "b", '{"half']);
		expect(log.tailTorn()).toBe(true);
	});

	it("never calls a segment's last line torn: only a file still being appended can be", async () => {
		const { logs } = withLogs({
			"onlooker-events.2026-11.jsonl.gz": gzipSync('a\n{"half'),
		});
		const log = readLog(logParts(join(logs, "onlooker-events.jsonl")));
		expect(await collect(log.lines)).toEqual(["a", '{"half']);
		expect(log.tailTorn()).toBe(false);
	});

	it("rejects when a segment is not valid gzip", async () => {
		const { logs } = withLogs({
			"onlooker-events.2026-11.jsonl.gz": "not gzip at all\n",
			"onlooker-events.jsonl": "b\n",
		});
		const log = readLog(logParts(join(logs, "onlooker-events.jsonl")));
		await expect(collect(log.lines)).rejects.toThrow();
	});

	it("rejects when a segment is cut off partway", async () => {
		const whole = gzipSync("a\nb\nc\n");
		const { logs } = withLogs({
			"onlooker-events.2026-11.jsonl.gz": whole.subarray(0, whole.length - 6),
			"onlooker-events.jsonl": "d\n",
		});
		const log = readLog(logParts(join(logs, "onlooker-events.jsonl")));
		await expect(collect(log.lines)).rejects.toThrow();
	});
});

// The first rotation (2026-12-14) moved every line into segments and left the
// live file empty. Each reader must answer as it would have before it.
describe("every log reader, after a rotation", () => {
	const root = "/work/repo";
	const before = [
		{
			event_type: "session.start",
			session_id: "s1",
			timestamp: "2026-12-13T23:37:57Z",
			machine_id: "m1",
			payload: { working_directory: root },
		},
		{
			event_type: "bursar.session.recorded",
			session_id: "s1",
			timestamp: "2026-12-14T10:00:00Z",
			payload: { project_key: "0123456789ab" },
		},
	];
	const after = [
		{
			event_type: "tool.shell.exec",
			session_id: "s1",
			timestamp: "2026-12-15T09:00:00Z",
		},
	];
	const hooksBefore = [
		{
			hook: "bursar-session-start",
			session_id: "s1",
			host_pid: 700,
			timestamp: "2026-12-13T23:37:58Z",
			status: "success",
		},
	];
	const hooksAfter = [
		{
			hook: "inspector-post-tool-use",
			session_id: "s1",
			host_pid: 700,
			timestamp: "2026-12-15T09:00:01Z",
			status: "success",
		},
	];
	const rotated = () =>
		withLogs({
			"onlooker-events.2026-12.jsonl.gz": gzipSync(jsonl(before)),
			"onlooker-events.jsonl": jsonl(after),
			"hook-health.2026-12.jsonl.gz": gzipSync(jsonl(hooksBefore)),
			"hook-health.jsonl": jsonl(hooksAfter),
		});

	it("readEventEnvelopes starts the session at its first event, in the segment", async () => {
		const { env } = rotated();
		const { envelopes, unavailable } = await readEventEnvelopes(env);
		expect(unavailable).toBeNull();
		const seen: string[] = [];
		for await (const e of envelopes) seen.push(e.timestamp);
		expect(seen).toEqual([
			"2026-12-13T23:37:57Z",
			"2026-12-14T10:00:00Z",
			"2026-12-15T09:00:00Z",
		]);
	});

	it("readEventEnvelopes reads the segments when the live file is gone", async () => {
		const { env } = withLogs({
			"onlooker-events.2026-12.jsonl.gz": gzipSync(jsonl(before)),
		});
		const { envelopes, unavailable } = await readEventEnvelopes(env);
		expect(unavailable).toBeNull();
		let n = 0;
		for await (const _ of envelopes) n++;
		expect(n).toBe(2);
	});

	it("readEventEnvelopes rejects when a segment cannot be read", async () => {
		const { env } = withLogs({
			"onlooker-events.2026-12.jsonl.gz": "not gzip\n",
			"onlooker-events.jsonl": jsonl(after),
		});
		const { envelopes } = await readEventEnvelopes(env);
		await expect(
			(async () => {
				for await (const _ of envelopes) {
					// drain
				}
			})(),
		).rejects.toThrow(/could not be fully read/);
	});

	it("scanEvents finds the session, its start and its project key in the segment", async () => {
		const { env } = rotated();
		const scan = await scanEvents({ root, env });
		expect(scan.missing).toBe(false);
		expect(scan.sessionIds).toEqual(["s1"]);
		expect(scan.sessionStarts).toEqual({ s1: "2026-12-13T23:37:57Z" });
		expect(scan.projectKeys).toEqual(["0123456789ab"]);
		expect(scan.lastByPrefix.tool).toBe("2026-12-15T09:00:00Z");
	});

	it("scanEvents reports missing, not a partial scan, when a segment cannot be read", async () => {
		const { env } = withLogs({
			"onlooker-events.2026-12.jsonl.gz": "not gzip\n",
			"onlooker-events.jsonl": jsonl(after),
		});
		const scan = await scanEvents({ root: null, env });
		expect(scan.missing).toBe(true);
		expect(scan.lastByPrefix).toEqual({});
	});

	it("scanHooks counts firings from the segment and the live file", async () => {
		const { env } = rotated();
		const scan = await scanHooks({ since: {}, env });
		expect(scan.missing).toBe(false);
		expect(Object.keys(scan.hooks).sort()).toEqual([
			"bursar-session-start",
			"inspector-post-tool-use",
		]);
		expect(scan.sessionsWithRecords).toEqual(["s1"]);
	});

	it("readSessionPlaces finds a working directory recorded before the rotation", async () => {
		const { env } = rotated();
		const places = await readSessionPlaces(env, ["s1"]);
		expect(places?.get("s1")).toEqual({
			workingDirectory: root,
			lastEventAt: "2026-12-15T09:00:00Z",
			ended: false,
		});
	});

	it("readHookRows finds a process's rows on both sides of the rotation", async () => {
		const { env } = rotated();
		const result = await readHookRows(env, [700]);
		expect("rows" in result && result.rows.map((r) => r.at)).toEqual([
			"2026-12-13T23:37:58Z",
			"2026-12-15T09:00:01Z",
		]);
	});
});
