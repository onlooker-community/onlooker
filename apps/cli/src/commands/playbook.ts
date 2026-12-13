import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	commandToRegexSource,
	globToRegexSource,
} from "@onlooker/lesson-triggers";
import { ZLesson } from "@onlooker-community/lesson-contract";
import { CliError } from "../errors";
import { judge, type Verdict } from "../playbook";
import { migrateLegacyPool, mirrorDir } from "../pool";
import { resolveStack } from "../stack";
import { readTriggers } from "../triggers";
import { accent, heading, muted, PLAIN, type Theme } from "../ui";
import { changedFiles, repoToplevel } from "../worktree";

interface Entry {
	id: string;
	claim: string;
	verdict: Verdict;
}

/**
 * Which mirrored lessons apply to this project, and which are about what you
 * are changing right now.
 *
 * A playbook is a saved-query view over a pool - the lesson contract's own
 * definition - and this is that query, supplied as the built-in default view.
 * It is the first thing to read the mirror at all; until now `sync` wrote
 * lessons to disk that nothing ever opened.
 */
export async function playbook(opts: {
	env?: NodeJS.ProcessEnv;
	cwd?: string;
	json?: boolean;
	/** The compiled list of armed lessons, for the delivery plugin. */
	armed?: boolean;
	theme?: Theme;
}): Promise<string> {
	const env = opts.env ?? process.env;
	const cwd = opts.cwd ?? process.cwd();
	const theme = opts.theme ?? PLAIN;

	// Before any work: it is a malformed invocation, not an empty answer.
	if (opts.armed && !opts.json) {
		throw new CliError("--armed only works with --json.");
	}

	// First, so a machine that pulled before the rename is not quietly reading
	// an empty new directory beside its populated old one.
	const migration = migrateLegacyPool(env);

	const dir = mirrorDir(env);
	let files: string[];
	try {
		files = readdirSync(dir).filter(
			(f) => f.endsWith(".json") && f !== "cursor.json",
		);
	} catch {
		files = [];
	}

	const { installed } = resolveStack(cwd);
	const changed = changedFiles(cwd);

	const entries: Entry[] = [];
	const invalid: string[] = [];

	for (const file of files) {
		let raw: unknown;
		try {
			raw = JSON.parse(readFileSync(join(dir, file), "utf8"));
		} catch (error) {
			invalid.push(`${file}: ${(error as Error).message}`);
			continue;
		}

		const parsed = ZLesson.safeParse(raw);
		if (!parsed.success) {
			// Reported, never skipped. This command is the only place a person
			// would ever see a mirrored record the contract refuses.
			const issue = parsed.error.issues[0];
			invalid.push(
				`${file}: ${issue?.path.join(".") || "(root)"}: ${
					issue?.message ?? "did not match the lesson contract"
				}`,
			);
			continue;
		}

		entries.push({
			id: parsed.data.id,
			claim: parsed.data.claim,
			verdict: judge(parsed.data, { installed, changedFiles: changed }),
		});
	}

	const applying = entries.filter((e) => e.verdict.kind === "applies");
	const changedGroup = applying.filter(
		(e) => e.verdict.kind === "applies" && e.verdict.changed,
	);
	const appliesGroup = applying.filter(
		(e) => e.verdict.kind === "applies" && !e.verdict.changed,
	);
	const cannotTell = entries.filter((e) => e.verdict.kind === "cannot-tell");
	const excluded = entries.filter((e) => e.verdict.kind === "excluded");

	if (opts.armed) {
		return JSON.stringify(armedList(entries, cwd, env), null, 2);
	}

	if (opts.json) {
		return JSON.stringify(
			{
				migration,
				changed: changedGroup.map(describe),
				applies: appliesGroup.map(describe),
				cannotTell: cannotTell.map(describe),
				excluded: excluded.map(describe),
				invalid,
			},
			null,
			2,
		);
	}

	const lines: string[] = [];
	if (migration !== null) lines.push(migration);

	// An empty mirror and "nothing applies" are different facts. Saying the
	// second when the first is true tells someone their pool is irrelevant
	// when it is merely absent.
	if (entries.length === 0 && invalid.length === 0) {
		lines.push(
			`Nothing has been mirrored yet: ${dir} holds no lessons. Run \`onlooker sync\` to receive some.`,
		);
		return lines.join("\n");
	}

	section(lines, "About what you are changing", changedGroup, theme);
	section(lines, "Applies to this project", appliesGroup, theme);
	section(lines, "Cannot tell", cannotTell, theme);
	section(lines, "Excluded", excluded, theme);

	if (invalid.length > 0) {
		lines.push(
			"",
			heading(
				theme,
				`${invalid.length} mirrored file(s) the contract refuses:`,
			),
			...invalid.map((line) => `  ${muted(theme, line)}`),
		);
	}

	return lines.join("\n").trimStart();
}

/**
 * The lessons the delivery plugin may surface, with their triggers compiled.
 *
 * Armed means not excluded - delivery gates on that, so "cannot tell" still
 * arms - and at least one active trigger. The regexes are anchored source
 * strings the plugin tests with `jq test()`; the shape is a contract. A
 * trigger of a kind or timing this version does not know never reaches here:
 * `readTriggers` skips it rather than arm it as something it is not.
 *
 * Only the repository the session started in counts, so outside one there is
 * nothing to arm. A corrupt trigger file throws here and nowhere else in this
 * command: plain `playbook` never reads it.
 */
function armedList(entries: Entry[], cwd: string, env: NodeJS.ProcessEnv) {
	const repoRoot = repoToplevel(cwd);
	const lessons: {
		id: string;
		claim: string;
		triggers: { id: string; revision: number; kind: string; regex: string }[];
	}[] = [];

	const file = readTriggers(env);
	if (repoRoot !== null && file !== null) {
		for (const entry of entries) {
			if (entry.verdict.kind === "excluded") continue;
			const triggers = file.triggers
				.filter((t) => t.lesson_id === entry.id && t.status === "active")
				.map((t) => ({
					id: t.id,
					revision: t.revision,
					kind: t.kind,
					regex:
						t.kind === "file"
							? globToRegexSource(t.pattern)
							: commandToRegexSource(t.pattern),
				}));
			if (triggers.length === 0) continue;
			lessons.push({ id: entry.id, claim: shortClaim(entry.claim), triggers });
		}
	}

	return { armed_version: 1, repo_root: repoRoot, lessons };
}

/** The longest claim `--armed` hands the plugin, before the "…". */
const ARMED_CLAIM_LENGTH = 200;

/**
 * The claim's first line, cut to 200 characters with "…" when it is longer.
 *
 * The plugin puts it in the agent's context on a match, so the length is part
 * of the contract: the note has to stay short whatever a lesson's claim holds.
 * Cut by code point, so a character outside the BMP is never split in half.
 */
function shortClaim(claim: string): string {
	const line = claim.split("\n")[0] ?? "";
	const chars = Array.from(line);
	return chars.length > ARMED_CLAIM_LENGTH
		? `${chars.slice(0, ARMED_CLAIM_LENGTH).join("")}…`
		: line;
}

function describe(entry: Entry) {
	return {
		id: entry.id,
		claim: entry.claim,
		verdict: entry.verdict.kind,
		reason: reasonOf(entry.verdict),
		changed: entry.verdict.kind === "applies" && entry.verdict.changed,
	};
}

/**
 * Every verdict carries one. A verdict without its reason is a claim rather
 * than a finding - nobody can check it, and checking it is the point.
 */
function reasonOf(verdict: Verdict): string {
	if (verdict.kind === "applies") {
		return verdict.matchedPatterns.length > 0
			? `matches ${verdict.matchedPatterns.join(", ")} in your working tree`
			: "stack and version constraints are satisfied";
	}
	return verdict.reason;
}

function section(
	lines: string[],
	title: string,
	entries: Entry[],
	theme: Theme,
): void {
	if (entries.length === 0) return;
	lines.push("", heading(theme, `${title} (${entries.length}):`));
	for (const entry of entries) {
		lines.push(`  ${accent(theme, entry.id)}  ${entry.claim}`);
		lines.push(`    ${muted(theme, reasonOf(entry.verdict))}`);
	}
}
