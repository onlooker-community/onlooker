import type { Principal } from "../db/pool.js";
import { listProjects } from "../db/projects.js";
import {
	readTimeline,
	TIMELINE_PERIODS,
	type TimelinePeriod,
} from "../db/session-git.js";
import type { RouteParams, WorkerEnv } from "../types";
import { ApiError } from "../types";
import { isTimeZone } from "../utils/weeks.js";

/**
 * GET /api/projects
 *
 * The viewer's own projects (ONL-209). Declared `auth: "session"`, like
 * GET /api/project-labels.
 */
export async function handleGetProjects(
	_request: Request,
	env: WorkerEnv,
	_params: RouteParams,
	principal: Principal | null,
): Promise<Response> {
	// The router resolved this from the route's `auth: "session"`, which throws
	// rather than returning null, so it cannot be null here.
	const { userId } = principal as Principal;
	return Response.json({ projects: await listProjects(env.DB, userId) });
}

/**
 * GET /api/projects/:key/timeline?days=7|30|180&tz=&machine=
 *
 * One project's branches over a period, by the reader's week, and whether
 * each reached main (ONL-360). `machine` narrows to one machine's sessions,
 * and names the machine a root key belongs to. Only the viewer's own rows
 * are read, so another account's key is an empty timeline, as a project
 * filter on /api/sessions is.
 */
export async function handleGetProjectTimeline(
	request: Request,
	env: WorkerEnv,
	params: RouteParams,
	principal: Principal | null,
): Promise<Response> {
	const { userId } = principal as Principal;
	const url = new URL(request.url);

	if (!/^[0-9a-f]{12}$/.test(params.key ?? "")) {
		throw new ApiError(400, "invalid_project", "That is not a project");
	}
	const days = Number(url.searchParams.get("days"));
	if (!(TIMELINE_PERIODS as readonly number[]).includes(days)) {
		throw new ApiError(
			400,
			"invalid_period",
			`days must be one of ${TIMELINE_PERIODS.join(", ")}`,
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
	const machines = url.searchParams.getAll("machine");
	if (machines.length > 1 || machines[0] === "") {
		throw new ApiError(400, "invalid_machine", "Ask for one machine at a time");
	}

	return Response.json(
		await readTimeline(env.DB, userId, {
			key: params.key,
			days: days as TimelinePeriod,
			tz,
			machineId: machines[0] ?? null,
		}),
	);
}
