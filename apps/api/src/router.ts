/**
 * Route dispatcher - maps HTTP method + path to handler functions.
 * Organizes all endpoints by feature area (auth, account, data).
 */

import type { Principal } from "./db/pool.js";
import { errorHandler } from "./middleware";
import { enforceAccountLimit } from "./middleware/account-limit";
import type { RouteAuth, RouteCors } from "./middleware/principal.js";
import { resolvePrincipal } from "./middleware/principal.js";
import {
	handleAcceptInvite,
	handleActivity,
	handleBlockAuthor,
	handleBrowseLessons,
	handleBrowserTransition,
	handleChangePassword,
	handleClientError,
	handleCreateInvite,
	handleCreateLessonTrigger,
	handleCreateMachine,
	handleCreateOrg,
	handleDeleteAccount,
	handleDeleteGitContext,
	handleDeleteMachineProjectLabels,
	handleDeleteOrg,
	handleDeleteSessionContext,
	handleDeleteSessionOverhead,
	handleDeleteSessionQuality,
	handleDeleteSessionSubagents,
	handleDeleteSessionTiming,
	handleDeleteSessionTitles,
	handleDeleteSessionTools,
	handleDeleteSessionUsage,
	handleDeletionPreview,
	handleForgotPassword,
	handleGetContext,
	handleGetGates,
	handleGetInventory,
	handleGetLesson,
	handleGetPlugin,
	handleGetPlugins,
	handleGetProfile,
	handleGetProjectLabels,
	handleGetProjects,
	handleGetProjectTimeline,
	handleGetSession,
	handleGetSessions,
	handleGetSpend,
	handleGetTools,
	handleGetUserProfile,
	handleListInvites,
	handleListLessonTriggers,
	handleListMachines,
	handleListMembers,
	handleListOrgs,
	handleLogin,
	handleLogout,
	handleMe,
	handleOperatorRetract,
	handlePatchLessonTrigger,
	handlePostBranchStatus,
	handlePostSessions,
	handlePublicLesson,
	handlePushLessons,
	handlePutInventory,
	handlePutMachineProjectLabels,
	handlePutProjectLabel,
	handleReadLessons,
	handleRefresh,
	handleRemoveMachine,
	handleRemoveMember,
	handleRenameOrg,
	handleResendVerification,
	handleResetPassword,
	handleRetractOrgLesson,
	handleRevokeInvite,
	handleRevokeMachine,
	handleSetMemberRole,
	handleSignup,
	handleTransitionLesson,
	handleUnblockAuthor,
	handleUpdateProfile,
	handleVerifyEmail,
	handleVerifyInvite,
	handleVerifyResetToken,
} from "./routes";
import type { RouteParams, WorkerEnv } from "./types";
import { ApiError } from "./types";

/**
 * `auth` and `cors` are required, not merely conventional, and that
 * requiredness is enforced by the compiler: an entry in `ROUTES` missing
 * either field fails to typecheck. Deliberately not a test - a required
 * field on an object literal cannot fail to be present at runtime, so a test
 * asserting it would only ever pass, which is not evidence of anything.
 */
export interface Route {
	method: "GET" | "POST" | "PATCH" | "DELETE" | "PUT";
	path: string;
	/**
	 * How this route authenticates. Required, so a new route cannot be added
	 * without the author choosing - which is the whole point of the field.
	 * Resolved centrally in `dispatch`, before the handler runs, via
	 * `resolvePrincipal`.
	 */
	auth: RouteAuth;
	/** Which origins may read the response. The default posture is "app". */
	cors: RouteCors;
	/**
	 * `params` is optional so the handlers on fixed paths - which is most of
	 * them - need no signature change. Only the parameterized routes read it.
	 *
	 * `principal` is what a handler acts on: `dispatch` resolves it from the
	 * route's declared `auth` before the handler runs, via `resolvePrincipal`,
	 * and almost every handler reads `userId` off it rather than verifying its
	 * own credential. Six handlers still make their own call because each
	 * needs a field `Principal` deliberately does not carry (see `db/pool.ts`):
	 * `handlePutInventory`, `handlePostSessions` and the two
	 * `machine-project-labels` handlers need `machineId`,
	 * `handleGetUserProfile` needs `email`, and `handlePushLessons` needs the
	 * machine token's `orgId`. The `machineId` and `orgId` ones get back the
	 * verification `resolvePrincipal` already made for this request, so they
	 * add no D1 read and no second `last_used_at` write (ONL-223, see
	 * middleware/machine-auth.ts); the `email` one is a local HMAC verify with
	 * no I/O.
	 *
	 * `handlePushLessons` is the only one that resolves CONDITIONALLY, and on
	 * purpose: it screens the batch first and calls `requireMachineToken`
	 * only when some lesson in it is `visibility: "org"`. Through the router
	 * that call is now answered from the request's own verification, so the
	 * condition saves nothing there; it matters only when the handler is
	 * called directly. See the comments in `routes/lessons.ts`.
	 */
	handler: (
		request: Request,
		env: WorkerEnv,
		params: RouteParams,
		principal: Principal | null,
	) => Promise<Response>;
}

export const ROUTES: Route[] = [
	// =========================================================================
	// Authentication routes (WS1 - login/signup/refresh/logout)
	// =========================================================================
	{
		method: "POST",
		path: "/auth/login",
		auth: "none",
		cors: "app",
		handler: handleLogin,
	},
	{
		method: "POST",
		path: "/auth/signup",
		auth: "none",
		cors: "app",
		handler: handleSignup,
	},
	{
		method: "POST",
		path: "/auth/refresh",
		auth: "none",
		cors: "app",
		handler: handleRefresh,
	},
	{
		method: "GET",
		path: "/auth/me",
		auth: "session",
		cors: "app",
		handler: handleMe,
	},
	{
		// Unauthenticated: handleLogout calls optionalAuth, which never throws,
		// because a logout request must not fail on a token that is already bad
		// - that is the caller it most needs to let through.
		method: "POST",
		path: "/auth/logout",
		auth: "none",
		cors: "app",
		handler: handleLogout,
	},

	// =========================================================================
	// Account management routes (WS2 - profile, password, email verification)
	// =========================================================================
	{
		method: "GET",
		path: "/auth/profile",
		auth: "session",
		cors: "app",
		handler: handleGetProfile,
	},
	{
		method: "PATCH",
		path: "/auth/profile",
		auth: "session",
		cors: "app",
		handler: handleUpdateProfile,
	},
	{
		method: "POST",
		path: "/auth/change-password",
		auth: "session",
		cors: "app",
		handler: handleChangePassword,
	},
	{
		method: "DELETE",
		path: "/auth/account",
		auth: "session",
		cors: "app",
		handler: handleDeleteAccount,
	},
	{
		// Two segments under /auth/account, the shape /auth/reset-password/verify
		// already uses beside /auth/reset-password. Matching is exact on method
		// and path, so this cannot shadow the DELETE above.
		method: "GET",
		path: "/auth/account/deletion-preview",
		auth: "session",
		cors: "app",
		handler: handleDeletionPreview,
	},
	{
		// Unauthenticated: the credential here is the verification token in the
		// request body, not a session.
		method: "POST",
		path: "/auth/verify-email",
		auth: "none",
		cors: "app",
		handler: handleVerifyEmail,
	},
	{
		method: "POST",
		path: "/auth/resend-verification",
		auth: "session",
		cors: "app",
		handler: handleResendVerification,
	},
	{
		method: "POST",
		path: "/auth/forgot-password",
		auth: "none",
		cors: "app",
		handler: handleForgotPassword,
	},
	{
		method: "GET",
		path: "/auth/reset-password/verify",
		auth: "none",
		cors: "app",
		handler: handleVerifyResetToken,
	},
	{
		// Unauthenticated: the credential is the reset token in the body, the
		// same as verify-email above.
		method: "POST",
		path: "/auth/reset-password",
		auth: "none",
		cors: "app",
		handler: handleResetPassword,
	},

	// =========================================================================
	// Protected data routes (WS4 - user profile)
	// =========================================================================
	{
		method: "GET",
		path: "/api/users/me",
		auth: "session",
		cors: "app",
		handler: handleGetUserProfile,
	},

	// =========================================================================
	// Telemetry - where the browser reports what only it can see
	// =========================================================================
	{
		method: "POST",
		path: "/api/client-errors",
		auth: "none",
		cors: "app",
		handler: handleClientError,
	},

	// =========================================================================
	// Machine tokens (subsystem 3 - credentials for non-browser clients)
	//
	// Under /api/ with the other session-authenticated routes, not beside the
	// machine-authenticated /lessons ingest. The prefix is what createMockFetch
	// claims, so a route outside it cannot be mocked in development and cannot
	// be reached by an api-contract case - which is how this surface, the one
	// place in the product that mints a credential, spent three PRs as the only
	// one outside the drift gate built after the blanked dashboard.
	// =========================================================================
	{
		method: "POST",
		path: "/api/machines",
		auth: "session",
		cors: "app",
		handler: handleCreateMachine,
	},
	{
		method: "GET",
		path: "/api/machines",
		auth: "session",
		cors: "app",
		handler: handleListMachines,
	},
	{
		method: "DELETE",
		path: "/api/machines/:id",
		auth: "session",
		cors: "app",
		handler: handleRevokeMachine,
	},
	{
		method: "POST",
		path: "/api/machines/:id/remove",
		auth: "session",
		cors: "app",
		handler: handleRemoveMachine,
	},
	{
		method: "GET",
		path: "/api/machines/:id/inventory",
		auth: "session",
		cors: "app",
		handler: handleGetInventory,
	},

	// =========================================================================
	// Machine self-report
	//
	// Machine-authenticated, so it lives outside /api/ beside /lessons rather
	// than with the browser-authenticated machine routes above. A machine may
	// describe itself; it still may not name, mint, or revoke any other.
	// =========================================================================
	{
		method: "PUT",
		path: "/machine/inventory",
		auth: "machine",
		cors: "app",
		handler: handlePutInventory,
	},
	{
		method: "POST",
		path: "/machine/sessions",
		auth: "machine",
		cors: "app",
		handler: handlePostSessions,
	},
	{
		method: "DELETE",
		path: "/machine/session-titles",
		auth: "machine",
		cors: "app",
		handler: handleDeleteSessionTitles,
	},
	{
		method: "DELETE",
		path: "/machine/session-usage",
		auth: "machine",
		cors: "app",
		handler: handleDeleteSessionUsage,
	},
	{
		method: "DELETE",
		path: "/machine/session-tools",
		auth: "machine",
		cors: "app",
		handler: handleDeleteSessionTools,
	},
	{
		method: "DELETE",
		path: "/machine/session-timing",
		auth: "machine",
		cors: "app",
		handler: handleDeleteSessionTiming,
	},
	{
		method: "DELETE",
		path: "/machine/session-quality",
		auth: "machine",
		cors: "app",
		handler: handleDeleteSessionQuality,
	},
	{
		method: "DELETE",
		path: "/machine/session-overhead",
		auth: "machine",
		cors: "app",
		handler: handleDeleteSessionOverhead,
	},
	{
		method: "DELETE",
		path: "/machine/session-context",
		auth: "machine",
		cors: "app",
		handler: handleDeleteSessionContext,
	},
	{
		method: "DELETE",
		path: "/machine/session-subagents",
		auth: "machine",
		cors: "app",
		handler: handleDeleteSessionSubagents,
	},
	{
		method: "DELETE",
		path: "/machine/git-context",
		auth: "machine",
		cors: "app",
		handler: handleDeleteGitContext,
	},
	{
		method: "POST",
		path: "/machine/branch-status",
		auth: "machine",
		cors: "app",
		handler: handlePostBranchStatus,
	},
	{
		method: "PUT",
		path: "/machine/project-labels",
		auth: "machine",
		cors: "app",
		handler: handlePutMachineProjectLabels,
	},
	{
		method: "DELETE",
		path: "/machine/project-labels",
		auth: "machine",
		cors: "app",
		handler: handleDeleteMachineProjectLabels,
	},

	{
		method: "GET",
		path: "/machine/lesson-triggers",
		auth: "machine",
		cors: "app",
		handler: handleListLessonTriggers,
	},
	{
		method: "POST",
		path: "/machine/lesson-triggers",
		auth: "machine",
		cors: "app",
		handler: handleCreateLessonTrigger,
	},
	{
		method: "PATCH",
		path: "/machine/lesson-triggers/:id",
		auth: "machine",
		cors: "app",
		handler: handlePatchLessonTrigger,
	},

	// =========================================================================
	// Lessons (hosted pool ingest)
	// =========================================================================
	{
		method: "POST",
		path: "/lessons",
		auth: "machine",
		cors: "app",
		handler: handlePushLessons,
	},
	{
		method: "GET",
		path: "/lessons",
		auth: "machine",
		cors: "app",
		handler: handleReadLessons,
	},
	{
		method: "POST",
		path: "/lessons/:id/status",
		auth: "machine",
		cors: "app",
		handler: handleTransitionLesson,
	},

	// =========================================================================
	// Lessons (browsing - session-authenticated, separate from the sync routes
	// above on purpose; see routes/lessons-browser.ts)
	// =========================================================================
	{
		method: "GET",
		path: "/api/lessons",
		auth: "session",
		cors: "app",
		handler: handleBrowseLessons,
	},
	{
		method: "GET",
		path: "/api/lessons/:id",
		auth: "session",
		cors: "app",
		handler: handleGetLesson,
	},
	{
		method: "PATCH",
		path: "/api/lessons/:id/status",
		auth: "session",
		cors: "app",
		handler: handleBrowserTransition,
	},

	// =========================================================================
	// Activity feed (session-authenticated; the /lessons sync routes read the
	// same feed for machines - see routes/activity.ts)
	// =========================================================================
	{
		method: "GET",
		path: "/api/activity",
		auth: "session",
		cors: "app",
		handler: handleActivity,
	},

	// =========================================================================
	// Sessions (the hosted session feed, as the browser reads it)
	// =========================================================================
	{
		method: "GET",
		path: "/api/sessions",
		auth: "session",
		cors: "app",
		handler: handleGetSessions,
	},
	{
		method: "GET",
		path: "/api/sessions/:machine_id/:session_id",
		auth: "session",
		cors: "app",
		handler: handleGetSession,
	},
	{
		method: "GET",
		path: "/api/spend",
		auth: "session",
		cors: "app",
		handler: handleGetSpend,
	},
	{
		method: "GET",
		path: "/api/tools",
		auth: "session",
		cors: "app",
		handler: handleGetTools,
	},
	{
		method: "GET",
		path: "/api/context",
		auth: "session",
		cors: "app",
		handler: handleGetContext,
	},

	// =========================================================================
	// Plugins (is a plugin getting better or worse - ONL-327)
	// =========================================================================
	{
		method: "GET",
		path: "/api/plugins",
		auth: "session",
		cors: "app",
		handler: handleGetPlugins,
	},
	{
		method: "GET",
		path: "/api/plugins/:name",
		auth: "session",
		cors: "app",
		handler: handleGetPlugin,
	},

	// =========================================================================
	// Gates (what each gate decided - ONL-371)
	// =========================================================================
	{
		method: "GET",
		path: "/api/gates",
		auth: "session",
		cors: "app",
		handler: handleGetGates,
	},

	// =========================================================================
	// Projects and their labels
	// =========================================================================
	{
		method: "GET",
		path: "/api/projects",
		auth: "session",
		cors: "app",
		handler: handleGetProjects,
	},
	{
		method: "GET",
		path: "/api/projects/:key/timeline",
		auth: "session",
		cors: "app",
		handler: handleGetProjectTimeline,
	},
	{
		method: "GET",
		path: "/api/project-labels",
		auth: "session",
		cors: "app",
		handler: handleGetProjectLabels,
	},
	{
		method: "PUT",
		path: "/api/project-labels",
		auth: "session",
		cors: "app",
		handler: handlePutProjectLabel,
	},

	// =========================================================================
	// Public lessons (anonymous, one by id)
	//
	// Inside /api/ despite taking no credential: outside that prefix a route
	// cannot be mocked by createMockFetch and cannot be reached by an
	// api-contract case, which is how the machine-token surface spent three PRs
	// as the only one outside the drift gate. The `public` segment is the marker
	// for a human; auth: "none" is the marker for a machine.
	// =========================================================================
	{
		method: "GET",
		path: "/api/public/lessons/:id",
		auth: "none",
		cors: "any",
		handler: handlePublicLesson,
	},

	// =========================================================================
	// Orgs
	//
	// Every route here carries `auth: "session"` except
	// GET /api/orgs/invites/verify, whose credential is the invitation token
	// in the query string rather than a session. The org role a session route
	// needs is checked by requireOrgRole inside the handler - RouteAuth cannot
	// express "owner of the org named in this path", since that needs a path
	// parameter and a D1 read. The full set of unauthenticated routes is
	// enumerated in EXPECTED_UNAUTHENTICATED in router.test.ts; this comment is
	// a signpost, not a second source of truth. routes/orgs-authorization.test.ts
	// enumerates every route below with its required role and fails if one is
	// added without an entry.
	// =========================================================================
	{
		method: "POST",
		path: "/api/orgs",
		auth: "session",
		cors: "app",
		handler: handleCreateOrg,
	},
	{
		method: "GET",
		path: "/api/orgs",
		auth: "session",
		cors: "app",
		handler: handleListOrgs,
	},
	{
		method: "PATCH",
		path: "/api/orgs/:id",
		auth: "session",
		cors: "app",
		handler: handleRenameOrg,
	},
	{
		method: "DELETE",
		path: "/api/orgs/:id",
		auth: "session",
		cors: "app",
		handler: handleDeleteOrg,
	},
	{
		method: "GET",
		path: "/api/orgs/:id/members",
		auth: "session",
		cors: "app",
		handler: handleListMembers,
	},
	{
		method: "PATCH",
		path: "/api/orgs/:id/members/:userId",
		auth: "session",
		cors: "app",
		handler: handleSetMemberRole,
	},
	{
		// Owner for anyone; any member for their own id, which is "leave". The
		// only route in this surface whose required role depends on its
		// arguments - see orgs-members.ts.
		method: "DELETE",
		path: "/api/orgs/:id/members/:userId",
		auth: "session",
		cors: "app",
		handler: handleRemoveMember,
	},
	{
		method: "POST",
		path: "/api/orgs/:id/invites",
		auth: "session",
		cors: "app",
		handler: handleCreateInvite,
	},
	{
		method: "GET",
		path: "/api/orgs/:id/invites",
		auth: "session",
		cors: "app",
		handler: handleListInvites,
	},
	{
		method: "DELETE",
		path: "/api/orgs/:id/invites/:inviteId",
		auth: "session",
		cors: "app",
		handler: handleRevokeInvite,
	},
	{
		method: "POST",
		path: "/api/orgs/:id/lessons/:lessonId/retract",
		auth: "session",
		cors: "app",
		handler: handleRetractOrgLesson,
	},
	{
		// Unauthenticated: the credential is the token in the query string, the
		// same as /auth/reset-password/verify. Its literal `invites` segment
		// cannot be swallowed by /api/orgs/:id/invites - matchPath requires every
		// non-parameter segment to match, so that pattern fails at `verify`, and
		// resolve prefers exact routes over parameterized ones regardless.
		method: "GET",
		path: "/api/orgs/invites/verify",
		auth: "none",
		cors: "app",
		handler: handleVerifyInvite,
	},
	{
		// Session required ON TOP of the token: accepting checks that the
		// invited address is this account's, so a forwarded link is inert.
		method: "POST",
		path: "/api/orgs/invites/accept",
		auth: "session",
		cors: "app",
		handler: handleAcceptInvite,
	},

	// =========================================================================
	// Operator moderation
	//
	// auth: "operator" 404s a signed-in non-operator rather than 403ing, so
	// this surface does not confirm its existence to them specifically. A
	// credential-less request still gets 401 first, the same as any other
	// protected route - resolvePrincipal calls requireAuth before the operator
	// check runs. OPERATOR_USER_IDS now names one account in staging and in
	// production, so these routes are live rather than inert; development is
	// still empty. The 404-not-403 behavior matters more now than it did when
	// nobody held the authority at all.
	// =========================================================================
	{
		method: "POST",
		path: "/api/admin/lessons/:id/retract",
		auth: "operator",
		cors: "app",
		handler: handleOperatorRetract,
	},
	{
		method: "POST",
		path: "/api/admin/author-blocks",
		auth: "operator",
		cors: "app",
		handler: handleBlockAuthor,
	},
	{
		method: "DELETE",
		path: "/api/admin/author-blocks/:authorKey",
		auth: "operator",
		cors: "app",
		handler: handleUnblockAuthor,
	},
];

/**
 * Whether a `:param`-bearing pattern matches a concrete path.
 *
 * Segment count must agree, so /machines/:id does not swallow
 * /machines/a/b. Only whole segments are parameters; there is no partial or
 * wildcard matching, because nothing here needs one.
 */
/**
 * Match a `:param`-bearing pattern against a concrete path, returning the
 * captured parameters, or null when it does not match.
 *
 * Returning the captures rather than a boolean is the whole point. The router
 * already works out which segment was the parameter; discarding that forced
 * every handler to re-derive it positionally, and they did it differently -
 * `.pop()` for `/machines/:id`, `[length - 2]` for `/lessons/:id/status`. Both
 * were correct only for their own shape, and a third route of a different shape
 * would have read the wrong segment and failed silently, as a 404 or a mutation
 * applied to nothing.
 *
 * Segment count must agree, so `/machines/:id` does not swallow
 * `/machines/a/b`. Only whole segments are parameters; there is no partial or
 * wildcard matching, because nothing here needs one.
 */
function matchPath(pattern: string, path: string): RouteParams | null {
	const patternSegments = pattern.split("/");
	const pathSegments = path.split("/");
	if (patternSegments.length !== pathSegments.length) return null;

	const params: RouteParams = {};

	for (const [i, segment] of patternSegments.entries()) {
		if (segment.startsWith(":")) {
			params[segment.slice(1)] = pathSegments[i];
			continue;
		}
		if (segment !== pathSegments[i]) return null;
	}

	return params;
}

/**
 * Resolve a request to a route within a given table.
 *
 * Exact routes win over parameterized ones. Without that ordering, a literal
 * route registered after a parameterized one of the same shape would become
 * unreachable, and the symptom would be a working endpoint quietly answering
 * from the wrong handler.
 *
 * Takes `routes` explicitly, rather than reading the module's ROUTES itself,
 * so this ordering is exercisable against a table built for the test - a
 * shape collision like /machines/settings beside /machines/:id doesn't have
 * to exist in production for the precedence rule to be checked.
 */
/** A resolved route together with whatever its pattern captured. */
export interface ResolvedRoute {
	route: Route;
	params: RouteParams;
}

export function resolveRoute(
	routes: Route[],
	method: string,
	path: string,
): ResolvedRoute | undefined {
	const exact = routes.find(
		(route) => route.method === method && route.path === path,
	);
	if (exact) return { route: exact, params: {} };

	for (const route of routes) {
		if (route.method !== method || !route.path.includes(":")) continue;

		const params = matchPath(route.path, path);
		if (params) return { route, params };
	}

	return undefined;
}

/**
 * Match a request to a route in the live route table.
 */
function findRoute(method: string, path: string): ResolvedRoute | undefined {
	return resolveRoute(ROUTES, method, path);
}

/**
 * Route a request to the appropriate handler.
 * Handles errors consistently across all routes.
 */
export async function dispatch(
	request: Request,
	env: WorkerEnv,
): Promise<Response> {
	const url = new URL(request.url);
	const method = request.method;
	const path = url.pathname;

	// Find matching route
	const matched = findRoute(method, path);

	if (!matched) {
		return errorHandler(new ApiError(404, "not_found", "Route not found"));
	}

	try {
		// Before the handler, so a handler cannot run unauthenticated even if it
		// forgets to check. This is what the required `auth` field buys - see
		// resolvePrincipal. Almost every handler acts on this principal instead
		// of verifying its own credential; the few that still call
		// requireAuth/requireMachineToken themselves do so because each needs a
		// field Principal does not carry.
		//
		// The `handler` field's doc comment on `Route` names them and says why.
		// Deliberately not restated here: this comment used to carry its own
		// copy of the list, and the two drifted apart the moment a fourth
		// handler was added. One list to keep correct is the point.
		const principal = await resolvePrincipal(request, env, matched.route.auth);
		// After the principal, so the key comes from a verified credential
		// rather than a claimed one, and before the handler, which is where the
		// cost is. A route with no credential has no principal and isn't
		// counted; the zone rule covers those. See middleware/account-limit.ts.
		if (principal) {
			await enforceAccountLimit(
				env,
				principal.userId,
				`${matched.route.method} ${matched.route.path}`,
			);
		}
		return await matched.route.handler(request, env, matched.params, principal);
	} catch (error) {
		return errorHandler(error);
	}
}

/**
 * List all registered routes (for debugging/docs).
 */
export function listRoutes(): Array<{ method: string; path: string }> {
	return ROUTES.map(({ method, path }) => ({ method, path }));
}
