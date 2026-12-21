import {
	MAX_VERSIONED_PLUGINS,
	MAX_VERSIONS_PER_PLUGIN,
	PLUGIN_NAME_PATTERN,
	PLUGIN_VERSION_PATTERN,
} from "@onlooker/plugin-health";
import { client } from "../db/client.js";
import { BROWSE_DEFAULT_LIMIT, InvalidCursorError } from "../db/lessons.js";
import type { Principal } from "../db/pool.js";
import {
	clearSessionContext,
	isValidContext,
	readContext,
} from "../db/session-context.js";
import {
	clearGitContext,
	isValidBranchStatus,
	isValidGit,
	MAX_BRANCH_STATUSES,
	putBranchStatuses,
} from "../db/session-git.js";
import {
	clearSessionOverhead,
	isValidOverhead,
} from "../db/session-overhead.js";
import { clearSessionQuality, isValidQuality } from "../db/session-quality.js";
import {
	clearSessionSubagents,
	isValidSubagents,
} from "../db/session-subagents.js";
import type {
	ProjectFilter,
	SessionSummaryInput,
} from "../db/session-summaries.js";
import {
	clearSessionTitles,
	getSessionSummary,
	listSessionSummaries,
	MAX_PROJECT_FILTERS,
	putSessionSummaries,
} from "../db/session-summaries.js";
import { clearSessionTiming, isValidTiming } from "../db/session-timing.js";
import { clearSessionTools, isValidTools } from "../db/session-tools.js";
import {
	clearSessionUsage,
	isValidUsage,
	readSpend,
	SPEND_PERIODS,
	type SpendPeriod,
} from "../db/session-usage.js";
import { readTools } from "../db/tools-report.js";
import { requireMachineToken } from "../middleware/machine-auth.js";
import { PRICES_AS_OF } from "../pricing.js";
import type { RouteParams, WorkerEnv } from "../types";
import { ApiError } from "../types";
import { isTimeZone } from "../utils/weeks.js";

/**
 * Bounded so a machine credential cannot write an unbounded blob into D1. The
 * same reasoning, and the same shape, as MAX_INVENTORY_BYTES.
 *
 * This was sized against "72 sessions a week", and a real week was 582 -
 * 305,939 bytes, measured 2026-10-23 (ONL-188). The CLI now splits its report
 * to fit, at half this cap, so this bounds one request rather than one week.
 * scripts/source-guards.test.sh holds the CLI's budget below it.
 */
const MAX_SESSIONS_BYTES = 256 * 1024;

/** The only document shape this server knows how to store. */
const SUPPORTED_SCHEMA_VERSION = 1;

/** `<key>` for a remote key, `<machine_id>:<key>` for a root key. */
const PROJECT_VALUE = /^(?:([^:]+):)?([0-9a-f]{12})$/;

/** The `project` values of a read, or throws 400. */
function parseProjectFilters(url: URL): ProjectFilter[] {
	const values = url.searchParams.getAll("project");
	if (values.length > MAX_PROJECT_FILTERS) {
		throw new ApiError(
			400,
			"invalid_project",
			`Ask for at most ${MAX_PROJECT_FILTERS} projects at once`,
		);
	}
	return values.map((value) => {
		const match = PROJECT_VALUE.exec(value);
		if (!match) {
			throw new ApiError(400, "invalid_project", "That is not a project");
		}
		return { key: match[2], machineId: match[1] ?? null };
	});
}

/**
 * The `machine` value of a read, null when absent, or throws 400. One machine
 * at a time: the machine's own page is the only caller. Not checked against
 * the account's machines - the query's user_id already scopes it, so another
 * account's id reads as an empty page, the same as a project filter does.
 */
function parseMachineFilter(url: URL): string | null {
	const values = url.searchParams.getAll("machine");
	if (values.length === 0) return null;
	if (values.length > 1 || values[0] === "") {
		throw new ApiError(400, "invalid_machine", "Ask for one machine at a time");
	}
	return values[0];
}

/**
 * A session title's length, in characters (ONL-340). The CLI's TITLE_MAX;
 * scripts/source-guards.test.sh keeps the two the same.
 */
const TITLE_MAX = 80;

/** How long a search may be, in characters. */
const QUERY_MAX = 100;

/**
 * The `q` value of a read, trimmed, null when absent or blank, or throws 400.
 * Refused rather than cut when too long: a shortened search is a different
 * search, and answering it would look like an answer to the one asked.
 */
function parseQuery(url: URL): string | null {
	const text = url.searchParams.get("q")?.trim() ?? "";
	if (text === "") return null;
	if ([...text].length > QUERY_MAX) {
		throw new ApiError(
			400,
			"invalid_query",
			`Search with at most ${QUERY_MAX} characters`,
		);
	}
	return text;
}

/**
 * A title as it may be stored: one line, control and format characters
 * removed, whitespace folded, trimmed. Null when nothing is left.
 *
 * The CLI scrubs before it sends, and this never assumes it did: a machine
 * credential can post anything. Line and paragraph breaks become spaces, so
 * the words either side of one don't run together; every other control or
 * format character, bidi overrides and zero-width ones included, goes.
 */
export function cleanTitle(title: string): string | null {
	const cleaned = title
		.replace(/[\t\n\v\f\r\x85\p{Zl}\p{Zp}]/gu, " ")
		.replace(/[\p{Cc}\p{Cf}]/gu, "")
		.replace(/\s+/g, " ")
		.trim();
	return cleaned === "" ? null : cleaned;
}

/**
 * Whether `title` is absent, null or a string of at most TITLE_MAX characters
 * once cleaned. Absent is valid for the reason it is for `subordinate`.
 */
function isValidTitle(value: unknown): boolean {
	if (value === undefined || value === null) return true;
	if (typeof value !== "string") return false;
	const cleaned = cleanTitle(value);
	return cleaned === null || [...cleaned].length <= TITLE_MAX;
}

/**
 * Whether `counts_by_project` is a map of project key -> {basis, event_count}.
 *
 * Absent is VALID and means an empty map. A CLI older than this column posts no
 * such field, and rejecting those bodies would break every machine that has not
 * upgraded yet - for a dimension whose own absence already means "not
 * attributable". `putSessionSummaries` defaults it on write.
 *
 * The basis is checked against its two legal values rather than `typeof
 * "string"`, because it is what a reader branches on to decide whether a key
 * may be aggregated across machines. A third value would read as neither and
 * silently drop out of both.
 */
function isValidCountsByProject(value: unknown): boolean {
	if (value === undefined) return true;
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return false;
	}
	return Object.values(value as Record<string, unknown>).every((entry) => {
		if (typeof entry !== "object" || entry === null) return false;
		const count = entry as Record<string, unknown>;
		return (
			(count.basis === "remote" || count.basis === "root") &&
			typeof count.event_count === "number"
		);
	});
}

/**
 * What a registered event type looks like. Identical to the CLI's
 * EVENT_TYPE_PATTERN in apps/cli/src/sessions.ts, which decides what it keys;
 * scripts/source-guards.test.sh keeps the two the same.
 */
const EVENT_TYPE_PATTERN = /^(?=.{1,64}$)[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)+$/;

/** The CLI's MAX_TYPES_PER_SESSION. More than this came from something else. */
const MAX_TYPES_PER_SESSION = 128;

/**
 * Whether `counts_by_type` is a map of event type -> whole count (ONL-128).
 *
 * Absent is VALID and means an empty map, for the reason it is for
 * `counts_by_project`: every CLI older than this column posts no such field.
 *
 * The keys are held to the pattern rather than to `typeof "string"`. A type is
 * envelope rather than payload only while it is a registered name, and the
 * CLI keys nothing else - so a key that is not one is text from somewhere
 * else, and this is the last place to refuse to store it.
 */
function isValidCountsByType(value: unknown): boolean {
	if (value === undefined) return true;
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return false;
	}
	const entries = Object.entries(value as Record<string, unknown>);
	return (
		entries.length <= MAX_TYPES_PER_SESSION &&
		entries.every(
			([type, count]) =>
				EVENT_TYPE_PATTERN.test(type) &&
				Number.isInteger(count) &&
				(count as number) >= 0,
		)
	);
}

/**
 * Whether `subordinate` is absent, null or a boolean (ONL-221). Absent is
 * valid for the reason it is for `counts_by_type`: every CLI older than this
 * field posts none.
 */
function isValidSubordinate(value: unknown): boolean {
	return value === undefined || value === null || typeof value === "boolean";
}

/**
 * Whether `plugin_versions` is absent, or a map of plugin -> 1 to 8 versions
 * (ONL-331). Absent is valid for the reason it is for `subordinate`: every CLI
 * older than this field posts none.
 *
 * Present but wrong fails the summary, as a bad `counts_by_type` does. The
 * CLI keeps only names and versions matching these patterns, within these
 * caps, so anything else came from something other than the CLI.
 */
function isValidPluginVersions(value: unknown): boolean {
	if (value === undefined) return true;
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return false;
	}
	const entries = Object.entries(value as Record<string, unknown>);
	return (
		entries.length <= MAX_VERSIONED_PLUGINS &&
		entries.every(
			([plugin, versions]) =>
				PLUGIN_NAME_PATTERN.test(plugin) &&
				Array.isArray(versions) &&
				versions.length >= 1 &&
				versions.length <= MAX_VERSIONS_PER_PLUGIN &&
				versions.every(
					(version) =>
						typeof version === "string" && PLUGIN_VERSION_PATTERN.test(version),
				),
		)
	);
}

/** Whether a candidate has every field putSessionSummaries needs. */
function isValidSummary(value: unknown): value is SessionSummaryInput {
	if (typeof value !== "object" || value === null) return false;
	const candidate = value as Record<string, unknown>;

	return (
		typeof candidate.session_id === "string" &&
		candidate.session_id.length > 0 &&
		typeof candidate.started_at === "string" &&
		(candidate.ended_at === null || typeof candidate.ended_at === "string") &&
		typeof candidate.event_count === "number" &&
		typeof candidate.counts_by_prefix === "object" &&
		candidate.counts_by_prefix !== null &&
		!Array.isArray(candidate.counts_by_prefix) &&
		Object.values(candidate.counts_by_prefix).every(
			(count) => typeof count === "number",
		) &&
		isValidCountsByType(candidate.counts_by_type) &&
		isValidCountsByProject(candidate.counts_by_project) &&
		Array.isArray(candidate.plugins) &&
		candidate.plugins.every((plugin) => typeof plugin === "string") &&
		typeof candidate.prompts === "number" &&
		typeof candidate.compactions === "number" &&
		isValidSubordinate(candidate.subordinate) &&
		isValidPluginVersions(candidate.plugin_versions) &&
		isValidTitle(candidate.title) &&
		isValidUsage(candidate.usage) &&
		(candidate.tools === undefined || isValidTools(candidate.tools)) &&
		(candidate.timing === undefined || isValidTiming(candidate.timing)) &&
		// Refused whole, like timing (ONL-374): the CLI already dropped what
		// it couldn't check, so a bad count here is not the CLI's.
		(candidate.quality === undefined || isValidQuality(candidate.quality)) &&
		// And overhead (ONL-376): every call already counted on the machine,
		// under names from fixed lists, so anything else is not the CLI's.
		(candidate.overhead === undefined || isValidOverhead(candidate.overhead)) &&
		// And context (ONL-380): numbers the machine already checked, so a
		// bucket that doesn't add up is not the CLI's.
		(candidate.context === undefined || isValidContext(candidate.context)) &&
		// And subagents (ONL-382): names from a fixed list and counts the
		// machine already checked, so anything else is not the CLI's.
		(candidate.subagents === undefined ||
			isValidSubagents(candidate.subagents)) &&
		(candidate.git === undefined ||
			isValidGit(candidate.git, candidate.counts_by_project))
	);
}

/**
 * A machine may describe what it has been doing.
 *
 * Machine-authenticated for the same reason the inventory route is: the
 * credential names exactly one machine, and every row written is attributed to
 * that machine from the TOKEN, never from the body. A machine_id in the payload
 * is ignored rather than trusted - honoring it would let one machine's
 * credential write history attributed to another.
 */
export async function handlePostSessions(
	request: Request,
	env: WorkerEnv,
): Promise<Response> {
	// Kept rather than reading the router-resolved principal: this handler
	// needs `machineId`, which `Principal` deliberately does not carry (see
	// db/pool.ts), so only `requireMachineToken`'s own return value has it.
	const { userId, machineId } = await requireMachineToken(request, env);

	const raw = await request.text();
	// Measured in bytes, not characters: a document of multi-byte names is
	// larger than its length suggests, and the cap exists to bound storage.
	if (new TextEncoder().encode(raw).length > MAX_SESSIONS_BYTES) {
		throw new ApiError(413, "sessions_too_large", "Too many sessions at once");
	}

	let body: { schema_version?: unknown; sessions?: unknown };
	try {
		body = JSON.parse(raw) as { schema_version?: unknown; sessions?: unknown };
	} catch {
		throw new ApiError(
			400,
			"invalid_sessions",
			"Sessions payload must be JSON",
		);
	}

	if (body.schema_version !== SUPPORTED_SCHEMA_VERSION) {
		throw new ApiError(
			400,
			"unsupported_schema_version",
			`Sessions schema_version must be ${SUPPORTED_SCHEMA_VERSION}`,
		);
	}
	if (!Array.isArray(body.sessions)) {
		throw new ApiError(400, "invalid_sessions", "sessions must be an array");
	}

	const summaries: SessionSummaryInput[] = [];
	for (const candidate of body.sessions) {
		if (!isValidSummary(candidate)) {
			throw new ApiError(
				400,
				"invalid_sessions",
				"One or more session summaries are malformed",
			);
		}
		// `candidate` itself, not a field-by-field copy: `isValidSummary` only
		// confirms every field `putSessionSummaries` needs is present and the
		// right type, not that the object carries nothing else - an unknown
		// extra field on the body survives to the DB layer. Noted rather than
		// narrowed: there is one choke point on this payload instead of two,
		// which is a deliberate trade-off already made, not an oversight.
		//
		// The title is the exception, replaced by its cleaned form: validating
		// it is not enough when what gets stored is what a person reads.
		summaries.push(
			typeof candidate.title === "string"
				? { ...candidate, title: cleanTitle(candidate.title) }
				: candidate,
		);
	}

	await putSessionSummaries(env.DB, userId, machineId, summaries);

	return Response.json({ stored: summaries.length });
}

/**
 * DELETE /machine/session-titles
 *
 * Clears every title this machine sent (ONL-340), for `onlooker
 * session-titles off`. Machine-authenticated, like the delete for project
 * labels: the token names the one machine whose titles go, and another
 * machine's stay.
 */
export async function handleDeleteSessionTitles(
	request: Request,
	env: WorkerEnv,
): Promise<Response> {
	const { userId, machineId } = await requireMachineToken(request, env);
	return Response.json({
		cleared: await clearSessionTitles(env.DB, userId, machineId),
	});
}

/**
 * DELETE /machine/session-usage
 *
 * Clears every token count this machine sent (ONL-343), for `onlooker usage
 * off`. Machine-authenticated, like the delete for titles: another machine's
 * counts stay.
 */
export async function handleDeleteSessionUsage(
	request: Request,
	env: WorkerEnv,
): Promise<Response> {
	const { userId, machineId } = await requireMachineToken(request, env);
	return Response.json({
		cleared: await clearSessionUsage(env.DB, userId, machineId),
	});
}

/**
 * DELETE /machine/session-tools
 *
 * Clears every tool count and mark this machine sent (ONL-355), for
 * `onlooker tool-usage off`. Machine-authenticated, like the delete for usage:
 * the token names the one machine, and another machine's rows stay.
 */
export async function handleDeleteSessionTools(
	request: Request,
	env: WorkerEnv,
): Promise<Response> {
	const { userId, machineId } = await requireMachineToken(request, env);
	return Response.json({
		cleared: await clearSessionTools(env.DB, userId, machineId),
	});
}

/**
 * DELETE /machine/session-timing
 *
 * Clears every plugin run time this machine sent (ONL-368), for `onlooker
 * plugin-timing off`. Machine-authenticated, like the delete for tools: the
 * token names the one machine, and another machine's rows stay.
 */
export async function handleDeleteSessionTiming(
	request: Request,
	env: WorkerEnv,
): Promise<Response> {
	const { userId, machineId } = await requireMachineToken(request, env);
	return Response.json({
		cleared: await clearSessionTiming(env.DB, userId, machineId),
	});
}

/**
 * DELETE /machine/session-quality
 *
 * Clears every quality count this machine sent (ONL-374), for `onlooker
 * quality off`. Machine-authenticated, like the delete for timing: the token
 * names the one machine, and another machine's rows stay.
 */
export async function handleDeleteSessionQuality(
	request: Request,
	env: WorkerEnv,
): Promise<Response> {
	const { userId, machineId } = await requireMachineToken(request, env);
	return Response.json({
		cleared: await clearSessionQuality(env.DB, userId, machineId),
	});
}

/**
 * DELETE /machine/session-overhead
 *
 * Clears every plugin model-call count this machine sent (ONL-376), for
 * `onlooker overhead off`. Machine-authenticated, like the delete for
 * quality: the token names the one machine, and another machine's rows stay.
 */
export async function handleDeleteSessionOverhead(
	request: Request,
	env: WorkerEnv,
): Promise<Response> {
	const { userId, machineId } = await requireMachineToken(request, env);
	return Response.json({
		cleared: await clearSessionOverhead(env.DB, userId, machineId),
	});
}

/**
 * DELETE /machine/session-context
 *
 * Clears every context size and compaction this machine sent (ONL-380), for
 * `onlooker context off`. Machine-authenticated, like the delete for
 * overhead: the token names the one machine, and another machine's rows stay.
 */
export async function handleDeleteSessionContext(
	request: Request,
	env: WorkerEnv,
): Promise<Response> {
	const { userId, machineId } = await requireMachineToken(request, env);
	return Response.json({
		cleared: await clearSessionContext(env.DB, userId, machineId),
	});
}

/**
 * DELETE /machine/session-subagents
 *
 * Clears every subagent count this machine sent (ONL-382), for `onlooker
 * subagents off`. Machine-authenticated, like the delete for context: the
 * token names the one machine, and another machine's rows stay.
 */
export async function handleDeleteSessionSubagents(
	request: Request,
	env: WorkerEnv,
): Promise<Response> {
	const { userId, machineId } = await requireMachineToken(request, env);
	return Response.json({
		cleared: await clearSessionSubagents(env.DB, userId, machineId),
	});
}

/**
 * DELETE /machine/git-context
 *
 * Clears every session's git context and every branch status this machine
 * sent (ONL-360), for `onlooker git-context off`. Another machine's rows stay.
 */
export async function handleDeleteGitContext(
	request: Request,
	env: WorkerEnv,
): Promise<Response> {
	const { userId, machineId } = await requireMachineToken(request, env);
	return Response.json({
		cleared: await clearGitContext(env.DB, userId, machineId),
	});
}

/**
 * POST /machine/branch-status
 *
 * Whether each branch this machine has sessions on has reached the default
 * branch, as the machine checked it (ONL-360). Attributed to the token's
 * machine, never the body's. The refusal names no branch: a branch name can
 * carry a ticket number or a client's name, and errors get logged.
 */
export async function handlePostBranchStatus(
	request: Request,
	env: WorkerEnv,
): Promise<Response> {
	const { userId, machineId } = await requireMachineToken(request, env);

	const raw = await request.text();
	if (new TextEncoder().encode(raw).length > MAX_SESSIONS_BYTES) {
		throw new ApiError(413, "statuses_too_large", "Too many statuses at once");
	}
	let body: { statuses?: unknown };
	try {
		body = JSON.parse(raw) as { statuses?: unknown };
	} catch {
		throw new ApiError(400, "invalid_statuses", "Statuses must be JSON");
	}
	const { statuses } = body;
	if (
		!Array.isArray(statuses) ||
		statuses.length > MAX_BRANCH_STATUSES ||
		!statuses.every(isValidBranchStatus)
	) {
		throw new ApiError(
			400,
			"invalid_statuses",
			"One or more branch statuses are malformed",
		);
	}

	await putBranchStatuses(client(env.DB), userId, machineId, statuses);
	return Response.json({ stored: statuses.length });
}

/**
 * GET /api/spend?days=7|30|180&tz=&project=&machine=
 *
 * What the viewer's sessions in a period would cost at list prices
 * (ONL-343), with the same filters as /api/sessions. Browser-authenticated
 * like the list; every figure is from the viewer's own rows.
 */
export async function handleGetSpend(
	request: Request,
	env: WorkerEnv,
	_params: RouteParams,
	principal: Principal | null,
): Promise<Response> {
	// Non-null for the reason given in handleGetSessions.
	const { userId } = principal as Principal;
	const url = new URL(request.url);
	const spend = await readSpend(env.DB, userId, periodQuery(url));
	return Response.json({ ...spend, prices_as_of: PRICES_AS_OF });
}

/**
 * A Spend-shaped query's period, zone and filters, shared by /api/spend and
 * /api/tools so the two pages can't read different periods.
 */
function periodQuery(url: URL): {
	days: SpendPeriod;
	tz: string;
	machineId: string | null;
	projects: ProjectFilter[];
} {
	const days = Number(url.searchParams.get("days"));
	if (!(SPEND_PERIODS as readonly number[]).includes(days)) {
		throw new ApiError(
			400,
			"invalid_period",
			`days must be one of ${SPEND_PERIODS.join(", ")}`,
		);
	}
	const tz = url.searchParams.get("tz") ?? "";
	if (!isTimeZone(tz)) {
		throw new ApiError(
			400,
			"invalid_timezone",
			"Send the reader's IANA timezone as tz, e.g. America/New_York",
		);
	}
	return {
		days: days as SpendPeriod,
		tz,
		machineId: parseMachineFilter(url),
		projects: parseProjectFilters(url),
	};
}

/**
 * GET /api/tools (ONL-377)
 *
 * How the reader's tool calls went over a Spend period: failure rates per
 * tool, Bash failures by program, steering load, and twelve weeks of loops.
 * Sums and counts from rows already stored; nothing new is collected.
 */
export async function handleGetTools(
	request: Request,
	env: WorkerEnv,
	_params: RouteParams,
	principal: Principal | null,
): Promise<Response> {
	// Non-null for the reason given in handleGetSessions.
	const { userId } = principal as Principal;
	const url = new URL(request.url);
	return Response.json(await readTools(env.DB, userId, periodQuery(url)));
}

/**
 * GET /api/context (ONL-380)
 *
 * How full the reader's sessions' contexts got over a Spend period, and what
 * their compactions kept. Sums over rows `onlooker context on` sent; a
 * session without any counts only toward `sessions_in_period`.
 */
export async function handleGetContext(
	request: Request,
	env: WorkerEnv,
	_params: RouteParams,
	principal: Principal | null,
): Promise<Response> {
	// Non-null for the reason given in handleGetSessions.
	const { userId } = principal as Principal;
	const url = new URL(request.url);
	return Response.json(await readContext(env.DB, userId, periodQuery(url)));
}

/**
 * GET /api/sessions
 *
 * The browser's read of its own session history, across every machine that
 * has reported one. Declared `auth: "session"`, the same way GET /api/activity
 * is - a machine credential names exactly one machine and has no business
 * reading a person's whole feed, so a machine token here fails in
 * `resolvePrincipal` before this handler's body ever runs.
 *
 * Under `/api/` deliberately: this API splits its namespaces by who may call
 * them, browser-authenticated feeds under `/api/` and machine-authenticated
 * routes bare (see router.ts) - the same split `/api/activity` and the bare
 * `/lessons` delta route already draw.
 */
export async function handleGetSessions(
	request: Request,
	env: WorkerEnv,
	_params: RouteParams,
	principal: Principal | null,
): Promise<Response> {
	// The router resolved this from the route's `auth: "session"`, which throws
	// rather than returning null, so it cannot be null here.
	const { userId } = principal as Principal;
	const url = new URL(request.url);

	// Clamped rather than rejected, matching handleActivity: a client asking
	// for more than the ceiling wants as much as it can get, and failing the
	// request serves nobody.
	const requested = Number.parseInt(url.searchParams.get("limit") ?? "", 10);
	const limit = Number.isNaN(requested) ? BROWSE_DEFAULT_LIMIT : requested;
	const projects = parseProjectFilters(url);
	const machineId = parseMachineFilter(url);
	const query = parseQuery(url);

	try {
		const page = await listSessionSummaries(env.DB, userId, {
			cursor: url.searchParams.get("cursor"),
			limit,
			projects,
			machineId,
			query,
		});
		return Response.json({
			sessions: page.sessions,
			cursor: page.cursor,
			has_more: page.hasMore,
		});
	} catch (error) {
		if (error instanceof InvalidCursorError) {
			throw new ApiError(
				400,
				"invalid_cursor",
				"That cursor was not issued by this server; start from the first page",
			);
		}
		throw error;
	}
}

/**
 * GET /api/sessions/:machine_id/:session_id
 *
 * One session and its neighbors, for the session's own page. Browser-
 * authenticated, like the list. Someone else's session is the same 404 as one
 * that doesn't exist, so this never confirms that another account has it.
 */
export async function handleGetSession(
	_request: Request,
	env: WorkerEnv,
	params: RouteParams,
	principal: Principal | null,
): Promise<Response> {
	// Non-null for the reason given in handleGetSessions.
	const { userId } = principal as Principal;
	const detail = await getSessionSummary(
		env.DB,
		userId,
		params.machine_id,
		params.session_id,
	);
	if (!detail) throw new ApiError(404, "not_found", "No such session");
	return Response.json(detail);
}
