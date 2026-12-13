import { execFileSync } from "node:child_process";
import { globToRegexSource } from "@onlooker/lesson-triggers";

/**
 * Files the working tree has changed, relative to the repository root.
 *
 * One of five `git` subprocess sites in the CLI; the others are
 * `repoToplevel` below, the root lookup in `settings.ts`, the project key
 * derivation in `project-key.ts`, and the `ls-files` dry run in
 * `commands/trigger.ts`. The only other subprocesses are `start-check`'s
 * (`ps`, `git`, `bd`, `gh`, through `inflight.ts`'s `execQuiet`), because that
 * command's whole job is asking them. Keeping the rest of the CLI off the
 * shell was a property worth keeping - but the alternatives are parsing `.git`
 * by hand or asking a person to list their own changed files, and both are
 * worse than one well-guarded `git` call.
 *
 * Null on every failure: no git on PATH, not a repository, a git that errors.
 * Relevance only ever splits the output into "about what you are changing" and
 * "applies to this project", so losing it must never cost the answer itself.
 *
 * Null and `[]` mean different things and both are used. Null is "git could
 * not say"; empty is "git says you are changing nothing".
 */
export function changedFiles(cwd: string): string[] | null {
	try {
		const out = execFileSync(
			"git",
			["status", "--porcelain=v1", "--untracked-files=all"],
			{ cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
		);
		return (
			out
				.split("\n")
				.filter(Boolean)
				// "XY path", and "XY old -> new" for a rename. The new name is the
				// one that exists to be matched against a pattern.
				.map((line) => line.slice(3).split(" -> ").pop() ?? "")
				.map((path) => path.replace(/^"|"$/g, ""))
				.filter(Boolean)
		);
	} catch {
		return null;
	}
}

/**
 * The repository `cwd` is inside, as git's own `--show-toplevel`, or null
 * outside one (or when git cannot say).
 *
 * `playbook --armed` stamps this on its output: a trigger only counts in the
 * repository the session started in.
 */
export function repoToplevel(cwd: string): string | null {
	try {
		const out = execFileSync("git", ["rev-parse", "--show-toplevel"], {
			cwd,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();
		return out === "" ? null : out;
	} catch {
		return null;
	}
}

/**
 * Glob matching, deliberately small: `*` within a segment, `**` across them,
 * `?` for a single character.
 *
 * Everything else is a literal, regex metacharacters included - an unescaped
 * dot would make `src.worker.ts` match anything under `src/`. A pattern this
 * cannot express fails to match rather than matching something unintended,
 * which is the safe direction for a matcher that decides what a person is
 * shown.
 */
export function matchesPattern(file: string, pattern: string): boolean {
	return new RegExp(globToRegexSource(pattern)).test(file);
}
