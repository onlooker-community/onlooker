/**
 * A session's tool calls, folded from Claude Code's transcript (ONL-355).
 *
 * Pure: transcripts.ts reads the files and hands each tool_use and
 * tool_result here already narrowed to the fields below. The module reads a
 * call's `input` only to fingerprint it and, for `Bash`, to take the first
 * word of the command. Nothing of an input, an output, an error, a path or a
 * command line is returned: the result is tool names, whole numbers, a
 * keyed hash and a name from a fixed list of programs.
 *
 * See docs/superpowers/specs/2026-12-14-tool-usage-design.md.
 */

import { createHmac } from "node:crypto";

/** The API's limits; scripts/source-guards.test.sh keeps them equal. */
export const MAX_TOOLS_PER_SESSION = 64;
export const MAX_TOOL_MARKS = 100;
export const MAX_TOOL_COUNT = 1_000_000;
export const OTHER_TOOL = "(other)";
export const TOOL_NAME_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;
export const TOOL_PROGRAM_PATTERN = /^[a-z0-9_.+-]{1,32}$/;
export const TOOL_FINGERPRINT_PATTERN = /^[0-9a-f]{16}$/;

/** A mark's time: ISO 8601 in UTC, as a transcript writes it. */
export const TOOL_AT_PATTERN =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

/** The only shell programs whose names leave the machine. */
export const PROGRAMS: ReadonlySet<string> = new Set(
	(
		"git pnpm npm npx node bun yarn deno python python3 pip pip3 uv ruby " +
		"bundle cargo rustc go make cmake docker kubectl gh jq curl wget rg " +
		"grep sed awk ls cat find mkdir rm mv cp ln chmod tar zip unzip mise " +
		"brew bats shellcheck biome tsc vitest jest eslint prettier wrangler " +
		"op bd claude onlooker bash sh zsh fish ssh scp rsync sqlite3 psql"
	).split(" "),
);

export type ToolRecord =
	| { kind: "call"; id: string; name: string; input: unknown; at: string }
	| {
			kind: "result";
			id: string;
			isError: boolean;
			denied: boolean;
			at: string;
	  };

export interface ToolMark {
	at: string;
	tool: string;
	program?: string;
	fingerprint: string;
	failed: boolean;
}

export interface SessionTools {
	by_tool: Record<string, { calls: number; failed: number }>;
	marks: ToolMark[];
}

/** JSON with keys sorted at every depth; arrays keep their order. */
function canonical(value: unknown): string {
	return JSON.stringify(value, (_key, v: unknown) => {
		if (v && typeof v === "object" && !Array.isArray(v)) {
			const sorted: Record<string, unknown> = {};
			for (const k of Object.keys(v).sort()) {
				sorted[k] = (v as Record<string, unknown>)[k];
			}
			return sorted;
		}
		return v;
	});
}

/**
 * A keyed hash of a call's input, so two marks in one session can be seen to
 * share an input without the input being recoverable. The top-level
 * `description` is the agent's commentary and is left out.
 */
export function fingerprint(
	input: unknown,
	sessionId: string,
	secret: string,
): string {
	let subject = input;
	if (input && typeof input === "object" && !Array.isArray(input)) {
		const { description: _description, ...rest } = input as Record<
			string,
			unknown
		>;
		subject = rest;
	}
	return createHmac("sha256", secret + sessionId)
		.update(canonical(subject) ?? "null")
		.digest("hex")
		.slice(0, 16);
}

/** The command's program, if it is on PROGRAMS: after NAME=value, minus a path. */
export function programOf(command: unknown): string | undefined {
	if (typeof command !== "string") return undefined;
	const words = command.trim().split(/\s+/);
	const first = words.find((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
	if (!first) return undefined;
	const name = first.slice(first.lastIndexOf("/") + 1);
	return PROGRAMS.has(name) ? name : undefined;
}

interface Paired {
	name: string;
	failed: boolean;
	at: string;
	time: number;
	seen: number;
	print: string;
	program: string | undefined;
}

/**
 * Per-tool counts and a bounded list of marks. Null when no call was paired
 * with a usable result, so "no tool data" never reads as zero.
 */
export function foldTools(
	records: Iterable<ToolRecord>,
	opts: { sessionId: string; secret: string },
): SessionTools | null {
	const calls = new Map<string, { name: string; input: unknown }>();
	const results = new Map<
		string,
		{ failed: boolean; denied: boolean; at: string; seen: number }
	>();
	let seen = 0;
	for (const r of records) {
		// A stray timestamp must not reach the API, which refuses the whole
		// report for one mark whose time is not ISO or not a real date.
		if (!TOOL_AT_PATTERN.test(r.at) || !Number.isFinite(Date.parse(r.at))) {
			continue;
		}
		if (r.kind === "call") {
			if (!calls.has(r.id)) calls.set(r.id, { name: r.name, input: r.input });
		} else if (!results.has(r.id)) {
			results.set(r.id, {
				failed: r.isError && !r.denied,
				denied: r.denied,
				at: r.at,
				seen: seen++,
			});
		}
	}

	const paired: Paired[] = [];
	for (const [id, c] of calls) {
		const r = results.get(id);
		if (!r || r.denied || !TOOL_NAME_PATTERN.test(c.name)) continue;
		paired.push({
			name: c.name,
			failed: r.failed,
			at: r.at,
			time: Date.parse(r.at),
			seen: r.seen,
			print: fingerprint(c.input, opts.sessionId, opts.secret),
			program:
				c.name === "Bash"
					? programOf((c.input as { command?: unknown } | null)?.command)
					: undefined,
		});
	}
	if (paired.length === 0) return null;
	// By time, not by string: "…:00.500Z" sorts before "…:00Z" as text.
	paired.sort((a, b) => a.time - b.time || a.seen - b.seen);

	const totals = new Map<string, { calls: number; failed: number }>();
	for (const p of paired) {
		const t = totals.get(p.name) ?? { calls: 0, failed: 0 };
		t.calls += 1;
		if (p.failed) t.failed += 1;
		totals.set(p.name, t);
	}

	let kept: Set<string>;
	if (totals.size > MAX_TOOLS_PER_SESSION) {
		const ranked = [...totals.entries()].sort(
			(a, b) => b[1].calls - a[1].calls || (a[0] < b[0] ? -1 : 1),
		);
		kept = new Set(
			ranked.slice(0, MAX_TOOLS_PER_SESSION - 1).map(([name]) => name),
		);
	} else {
		kept = new Set(totals.keys());
	}

	const by_tool: SessionTools["by_tool"] = {};
	for (const [name, t] of totals) {
		const key = kept.has(name) ? name : OTHER_TOOL;
		const into = by_tool[key] ?? { calls: 0, failed: 0 };
		into.calls = Math.min(MAX_TOOL_COUNT, into.calls + t.calls);
		into.failed = Math.min(MAX_TOOL_COUNT, into.failed + t.failed);
		by_tool[key] = into;
	}

	const marks: ToolMark[] = [];
	// Keyed on the tool as sent and the fingerprint, the pair the API groups
	// runs by, so a pass by another tool on the same input is not marked.
	const lastFailed = new Map<string, boolean>();
	for (const p of paired) {
		const tool = kept.has(p.name) ? p.name : OTHER_TOOL;
		const key = `${tool}\0${p.print}`;
		const mark = p.failed || lastFailed.get(key) === true;
		lastFailed.set(key, p.failed);
		if (!mark || marks.length >= MAX_TOOL_MARKS) continue;
		const m: ToolMark = {
			at: p.at,
			tool,
			fingerprint: p.print,
			failed: p.failed,
		};
		if (p.program !== undefined) m.program = p.program;
		marks.push(m);
	}

	return { by_tool, marks };
}
