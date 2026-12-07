import { readPluginDetail, readPluginsOverview } from "../db/plugin-health.js";
import type { Principal } from "../db/pool.js";
import type { RouteParams, WorkerEnv } from "../types";
import { ApiError } from "../types";
import { isTimeZone } from "../utils/weeks.js";

/**
 * The plugin segment of what ingest accepts as an event type (sessions.ts
 * EVENT_TYPE_PATTERN), so every name the list shows has a page. Anything else
 * names nothing.
 */
const PLUGIN_NAME = /^[a-z][a-z0-9_-]{0,63}$/;

/**
 * Required, and never defaulted to UTC: UTC weeks would quietly disagree with
 * every other page in the app, which splits days in the reader's own zone.
 */
function readTimeZone(request: Request): string {
	const tz = new URL(request.url).searchParams.get("tz") ?? "";
	if (!isTimeZone(tz)) {
		throw new ApiError(
			400,
			"invalid_timezone",
			"Send the reader's IANA timezone as tz, e.g. America/New_York",
		);
	}
	return tz;
}

/**
 * GET /api/plugins
 *
 * Every plugin's last twelve weeks, for the Plugins page (ONL-327).
 * Browser-authenticated like /api/sessions; a machine token fails in
 * resolvePrincipal before this runs.
 */
export async function handleGetPlugins(
	request: Request,
	env: WorkerEnv,
	_params: RouteParams,
	principal: Principal | null,
): Promise<Response> {
	// Non-null: the route's auth: "session" throws rather than returning null.
	const { userId } = principal as Principal;
	const tz = readTimeZone(request);
	return Response.json(
		await readPluginsOverview(env.DB, userId, { tz, now: new Date() }),
	);
}

/**
 * GET /api/plugins/:name
 *
 * One plugin's twelve weeks, its failed sessions and the versions its machines
 * run. A malformed name, one nothing has heard of, and another user's plugin
 * all answer the same 404, so this never says why a name doesn't exist.
 */
export async function handleGetPlugin(
	request: Request,
	env: WorkerEnv,
	params: RouteParams,
	principal: Principal | null,
): Promise<Response> {
	const { userId } = principal as Principal;
	const tz = readTimeZone(request);
	const name = params.name ?? "";
	const detail = PLUGIN_NAME.test(name)
		? await readPluginDetail(env.DB, userId, name, { tz, now: new Date() })
		: null;
	if (!detail) throw new ApiError(404, "not_found", "No such plugin");
	return Response.json(detail);
}
