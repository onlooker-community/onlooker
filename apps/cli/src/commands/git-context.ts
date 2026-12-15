import { type ApiClient, createClient } from "../api";
import {
	type CliConfig,
	readConfig,
	readStoredConfig,
	writeConfig,
} from "../config";
import { CliError } from "../errors";
import { muted, ok, PLAIN, type Theme, warn } from "../ui";

export interface GitContextDeps {
	env?: NodeJS.ProcessEnv;
	fetchImpl?: typeof fetch;
	theme?: Theme;
}

/** What `on` prints, so the choice is made knowing what it sends. */
export function whatIsSent(): string {
	return [
		"Each sync then sends, per session: the branch name, how many commits were made during the session, and how many commits the branch was ahead of the default branch; no changes, no messages, no file names.",
		"Branch names are sent as they are, and can contain ticket numbers or client names.",
		"It also sends whether each branch has reached the default branch, and a short commit id used only to tell when it has.",
		"Turn it off with `onlooker git-context off`, which also clears what this machine sent.",
		"",
		"It's read on this machine from each session's repository, with git.",
	].join("\n");
}

/** One line for `status` and this command. */
export function describeGitContext(config: CliConfig, theme: Theme): string {
	if (config.gitContextPending === "clear") {
		// Turned back on before an `off`'s clearing went through: the choice
		// is on, and the sync that retries the clearing sends no git context.
		return config.gitContext === true
			? warn(
					theme,
					"on - git context sent earlier is cleared first, on the next sync",
				)
			: warn(theme, "off, clearing pending - the next sync retries it");
	}
	if (config.gitContext === true) return ok(theme, "on");
	return `off ${muted(theme, "- `onlooker git-context on` to send branch names and commit counts")}`;
}

/**
 * `onlooker git-context on|off|status`. No argument means `status`.
 *
 * `off` records the choice before it asks the API to clear, so a sync that
 * runs while the request is failing runs no git command for this.
 */
export async function gitContext(
	action: string | undefined,
	{ env = process.env, fetchImpl, theme = PLAIN }: GitContextDeps = {},
): Promise<string> {
	if (action !== undefined && !["on", "off", "status"].includes(action)) {
		throw new CliError(
			`unknown action: ${action}. Use onlooker git-context on, off or status.`,
		);
	}
	if (action === "on") {
		writeConfig({ ...readStoredConfig(env), gitContext: true }, env);
		return `Git context: ${describeGitContext(readConfig(env), theme)}\n\n${whatIsSent()}`;
	}
	if (action === "off") {
		writeConfig({ ...readStoredConfig(env), gitContext: false }, env);
		const cleared = await clearSent(env, fetchImpl);
		const line = `Git context: ${describeGitContext(readConfig(env), theme)}`;
		return cleared === null ? line : `${line}\n${cleared}`;
	}
	return `Git context: ${describeGitContext(readConfig(env), theme)}`;
}

/**
 * Ask the API to clear this machine's git context, and record the outcome. A
 * note to print, or null when the machine is not linked and nothing could
 * have been sent from it.
 */
async function clearSent(
	env: NodeJS.ProcessEnv,
	fetchImpl?: typeof fetch,
): Promise<string | null> {
	const config = readConfig(env);
	if (!config.machineToken) return null;
	return (
		await clearGitContextWith(
			createClient(config.apiBaseUrl, config.machineToken, fetchImpl),
			env,
		)
	).note;
}

/**
 * The clearing itself, through a client the caller already has: this
 * command's own, or `sync`'s when it retries one left pending. Records the
 * outcome either way, so a refusal leaves `gitContextPending` set.
 */
export async function clearGitContextWith(
	client: Pick<ApiClient, "clearGitContext">,
	env: NodeJS.ProcessEnv,
): Promise<{ cleared: boolean; note: string }> {
	try {
		const { cleared } = await client.clearGitContext();
		const { gitContextPending: _done, ...rest } = readStoredConfig(env);
		writeConfig(rest, env);
		return {
			cleared: true,
			note: `Cleared the git context of ${cleared} ${cleared === 1 ? "session" : "sessions"} this machine sent.`,
		};
	} catch (error) {
		writeConfig({ ...readStoredConfig(env), gitContextPending: "clear" }, env);
		return {
			cleared: false,
			note: `Could not clear the git context this machine sent: ${(error as Error).message}. Clearing pending; the next sync retries it.`,
		};
	}
}
