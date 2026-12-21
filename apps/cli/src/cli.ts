import { ApiError } from "./api";
import { configCommand } from "./commands/config";
import { contextCommand } from "./commands/context";
import { crashReports } from "./commands/crash-reports";
import { doctor } from "./commands/doctor";
import { gitContext } from "./commands/git-context";
import { link } from "./commands/link";
import { overhead } from "./commands/overhead";
import { playbook } from "./commands/playbook";
import { pluginTiming } from "./commands/plugin-timing";
import { projectLabels } from "./commands/project-labels";
import { quality } from "./commands/quality";
import { sessionTitles } from "./commands/session-titles";
import { startCheck } from "./commands/start-check";
import { status } from "./commands/status";
import { subagentsCommand } from "./commands/subagents";
import { sync } from "./commands/sync";
import { toolUsage as toolUsageCommand } from "./commands/tool-usage";
import { trigger } from "./commands/trigger";
import { usage as usageCommand } from "./commands/usage";
import { isCrash } from "./errors";
import { reportCrash } from "./monitoring";
import { promptForToken } from "./prompt";
import {
	accent,
	bad,
	header,
	muted,
	pill,
	resolveTheme,
	stripSgr,
	type Theme,
	withSpinner,
} from "./ui";

// No argument-parsing library. Seven commands and a handful of flags do not
// justify one, and a switch is easier to read than the framework would be.
const COMMANDS: Array<[name: string, does: string]> = [
	["link", "connect this machine with a token from the Machines page"],
	["sync", "send sessions and lessons, receive lessons and triggers"],
	["playbook", "which mirrored lessons apply here"],
	["status", "what is linked, and what is waiting"],
	["doctor", "which plugin streams are still recording"],
	["start-check", "whether it is safe to start work here [ONL-123]"],
	["config", "read and change plugin settings, per project or account"],
	["crash-reports", "whether this CLI may report its own crashes"],
	["project-labels", "whether sync may name your projects from git"],
	["session-titles", "whether sync may title sessions from your first prompt"],
	["usage", "whether sync may send token counts for estimated spend"],
	["tool-usage", "whether sync may send tool names and failures"],
	["git-context", "whether sync may send branch names and commit counts"],
	["plugin-timing", "whether sync may send how long plugin runs take"],
	["quality", "whether sync may send how tribunal and assayer judged work"],
	["overhead", "whether sync may send what plugins' own model calls used"],
	["context", "whether sync may send how full each session's context got"],
	["subagents", "whether sync may send which kinds of subagent ran"],
	["trigger", "add, list, edit or retire when a lesson is shown"],
];

export function usage(theme: Theme): string {
	// Derived, not a constant: a fixed 9 made `repeat` throw a RangeError the
	// moment a command name outgrew it.
	const width = Math.max(...COMMANDS.map(([name]) => name.length)) + 2;
	const rows = COMMANDS.map(
		([name, does]) =>
			`  ${accent(theme, `onlooker ${name}`)}${" ".repeat(width - name.length)}${muted(theme, does)}`,
	);
	return `${pill(theme, "ONLOOKER")} sync this machine with app.onlooker.dev\n\n${rows.join("\n")}\n`;
}

/**
 * Dispatch one invocation and return the exit code it earned.
 *
 * Separate from `main.ts` so a test can call it. `main.ts` is one line - the
 * top-level await that sets `process.exitCode` - and importing that file to
 * reach this function would run the CLI against the test runner's own argv.
 *
 * Exit codes carry the same distinction the messages do: 1 for something the
 * user must change, 2 for something a retry may fix. A script wrapping this can
 * then tell "stop and go look" from "try again later" without parsing text.
 */
export async function run(
	argv: string[],
	env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
	const out = resolveTheme(env, process.stdout);
	const err = resolveTheme(env, process.stderr);
	// Header, blank line, report. Only for a report: errors and `--json` are
	// read by people and programs that want the bytes and nothing else.
	const show = (command: string, text: string) =>
		console.log(`${header(out, command)}\n\n${text}`);
	const command = argv[2];
	// What a crash report may say about argv: a known command's name, never
	// the raw word, which can be a path or a pasted token.
	const commandTag =
		command === undefined
			? "none"
			: COMMANDS.some(([name]) => name === command)
				? command
				: "other";
	try {
		// A deliberate crash, so someone who turned reports on can check one
		// arrives. Thrown inside the try so it travels the real path.
		if (env.ONLOOKER_CRASH_TEST === "1") {
			throw new TypeError(
				"ONLOOKER_CRASH_TEST: a deliberate crash, to check reports arrive",
			);
		}
		if (command === "link") {
			show("link", await link({ prompt: promptForToken, theme: out }));
		} else if (command === "sync") {
			show(
				"sync",
				await withSpinner(err, "syncing…", () => sync({ theme: out })),
			);
		} else if (command === "playbook") {
			const json = argv.includes("--json");
			const armed = argv.includes("--armed");
			const text = await playbook({ json, armed, theme: out });
			if (json) console.log(text);
			else show("playbook", text);
		} else if (command === "status") {
			show("status", await status({ theme: out }));
		} else if (command === "doctor") {
			// The only command that returns its own exit code. A stopped
			// stream is a finding rather than an exception, so it cannot
			// travel out through the catch below without losing the report.
			const report = await withSpinner(err, "surveying streams…", () =>
				doctor({ theme: out }),
			);
			show("doctor", report.text);
			return report.code;
		} else if (command === "start-check") {
			// Its own exit code too, for the same reason: another session in this
			// checkout is a finding, and the report has to reach stdout with it.
			const report = await withSpinner(err, "looking for live sessions…", () =>
				startCheck({ issue: argv[3], theme: out, env }),
			);
			show("start-check", report.text);
			return report.code;
		} else if (command === "config") {
			// The env `run` was given, not process.env, so a test and a wrapping
			// script decide which config directory is meant.
			const text = configCommand(argv.slice(3), { cwd: process.cwd(), env });
			if (argv.includes("--json")) console.log(text);
			else show("config", text);
		} else if (command === "crash-reports") {
			show("crash-reports", crashReports(argv[3], { theme: out }));
		} else if (command === "project-labels") {
			show("project-labels", await projectLabels(argv[3], { theme: out }));
		} else if (command === "session-titles") {
			show("session-titles", await sessionTitles(argv[3], { theme: out }));
		} else if (command === "usage") {
			show("usage", await usageCommand(argv[3], { theme: out }));
		} else if (command === "tool-usage") {
			show("tool-usage", await toolUsageCommand(argv[3], { theme: out }));
		} else if (command === "git-context") {
			show("git-context", await gitContext(argv[3], { theme: out }));
		} else if (command === "plugin-timing") {
			show("plugin-timing", await pluginTiming(argv[3], { theme: out }));
		} else if (command === "quality") {
			show("quality", await quality(argv[3], { theme: out }));
		} else if (command === "overhead") {
			show("overhead", await overhead(argv[3], { theme: out }));
		} else if (command === "context") {
			show("context", await contextCommand(argv[3], { theme: out }));
		} else if (command === "subagents") {
			show("subagents", await subagentsCommand(argv[3], { theme: out }));
		} else if (command === "trigger") {
			show("trigger", await trigger(argv.slice(3), { env, theme: out }));
		} else if (
			command === undefined ||
			command === "--help" ||
			command === "-h" ||
			command === "help"
		) {
			console.log(usage(out));
		} else {
			// Not the same event as asking for help, and it must not print the same
			// bytes. Someone who typed `onlooker snyc` and got the usage on stdout
			// with no other word has to diff it against the help text to work out
			// that anything went wrong.
			console.error(bad(err, `✕ unknown command: ${command}`));
			console.error(usage(err));
			return 1;
		}
		return 0;
	} catch (error) {
		const failure = error instanceof ApiError ? error.failure : undefined;
		const message = failure ? failure.message : (error as Error).message;
		// A thrown message can carry stdout's styling: sync builds its report
		// before it knows the report is a failure. stderr decides for itself.
		console.error(
			`${bad(err, "✕")} ${err.color ? message : stripSgr(message)}`,
		);
		// After the message, never instead of it: the line above is what the
		// user and any wrapping script read, and a report changes neither it
		// nor the exit code.
		if (
			isCrash(error) &&
			(await reportCrash(error, { command: commandTag }, { env }))
		) {
			console.error(
				muted(err, "reported this crash (onlooker crash-reports off to stop)"),
			);
		}
		return failure?.kind === "transient" ? 2 : 1;
	}
}
