import { readGatesOverview } from "../db/gates.js";
import type { Principal } from "../db/pool.js";
import type { RouteParams, WorkerEnv } from "../types";
import { readTimeZone } from "./plugins.js";

/**
 * GET /api/gates
 *
 * What each gate decided over the last twelve weeks, and the recent sessions
 * where one held something (ONL-371). Browser-authenticated like
 * /api/plugins; a machine token fails in resolvePrincipal before this runs.
 */
export async function handleGetGates(
	request: Request,
	env: WorkerEnv,
	_params: RouteParams,
	principal: Principal | null,
): Promise<Response> {
	// Non-null: the route's auth: "session" throws rather than returning null.
	const { userId } = principal as Principal;
	const tz = readTimeZone(request);
	return Response.json(
		await readGatesOverview(env.DB, userId, { tz, now: new Date() }),
	);
}
