export { redactSecrets } from "./redact";

/**
 * The HTTP contract apps/api serves, asserted against both implementations.
 *
 * This table used to live in apps/web and be checked one way: it pinned the mock
 * to figures captured by hand from a running worker, so the mock could not drift
 * on its own - but nothing re-checked apps/api. If the real API moved, the suite
 * stayed green and the table quietly became fiction. That is the same one-sided
 * guard the table was written to replace, moved up a level.
 *
 * Both sides run this table now. A status code or response shape can only change
 * by changing this file, and changing this file fails whichever implementation
 * has not caught up.
 *
 * Two incidents came out of the gap it closes. /api/dashboard wrapped its payload
 * in { success, data } while the mock returned it bare, so DashboardPage read
 * `.stats` off the envelope, got undefined, and threw mid-render - blanking the
 * page for every logged-in user while the API answered 200 throughout. And the
 * mock's base-URL handling differed from the client's, which made the mock
 * unusable as a substitute for the real thing.
 *
 * Note the first was a SHAPE bug, not a status code: every response involved was
 * a 200 before and after. Status alone would not have caught it, which is why
 * `body` carries as much weight here as `status`.
 *
 * /api/dashboard itself was deleted in onlooker-yfw - it served three numbers
 * invented for a scaffold. The incident that named it is why this table exists,
 * so the account above is kept rather than edited out with the route.
 */

/** A field that must be present and hold an object. */
export const expectObject = Symbol.for("onlooker.contract.object");
/** A field that must be present and hold an array. */
export const expectArray = Symbol.for("onlooker.contract.array");
/** A field that must be present and hold a non-empty string. */
export const expectString = Symbol.for("onlooker.contract.string");

/**
 * The concrete values a runner supplies, because the two implementations cannot
 * share fixtures.
 *
 * apps/web's mock ships with a seeded account. apps/api starts each run against
 * an empty D1 and has to create one. Expressing cases in terms of roles - "the
 * existing account", "an address nobody has used" - is what lets one table
 * describe both without either side pretending to be the other.
 */
export interface ContractFixture {
	/** An account that already exists when the case runs. */
	existingEmail: string;
	/** The correct password for `existingEmail`. */
	existingPassword: string;
	/** An address no account holds yet. Must differ on every call. */
	freshEmail: () => string;
}

export interface ContractCase {
	/** Reads as "<name> answers <status>" in test output. */
	name: string;
	path: string;
	init: RequestInit;
	status: number;
	/**
	 * Compared as a subset, so adding a field to a response is allowed and
	 * renaming or dropping one is not. Omitted where a case has no body worth
	 * pinning - a 401 carries nothing a client reads beyond the code.
	 */
	body?: Record<string, unknown>;
	/**
	 * Response headers that must match. Names are compared case-insensitively,
	 * because HTTP header names are; values exactly.
	 *
	 * Subset, like `body`: a response may carry headers a case does not name.
	 * Added because the mock omitted Content-Type on success responses while the
	 * API set it everywhere, and there was no way to say so - onlooker-5em had
	 * already fixed the same divergence on the error path, without a guard.
	 */
	headers?: Record<string, string>;
	/**
	 * Substrings that must not appear anywhere in the serialized body.
	 *
	 * Blunt on purpose. `password_hash` is excluded today only because
	 * getUserById names its columns one by one; a future `.select()` with no
	 * argument would start returning it, every existing assertion would still
	 * pass, and the leak would ship. A substring search over the whole body
	 * catches it wherever it surfaces.
	 */
	forbidden?: string[];
}

function json(payload: unknown): RequestInit {
	return {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(payload),
	};
}

const NO_SECRETS = ["password_hash", "passwordHash"];

/**
 * Cases needing no authentication, in the order a new user meets them.
 *
 * Nothing is excluded any more. This list once carried three entries where the
 * two sides disagreed and pinning either answer would have invented a decision:
 * session lifecycle, second logins, and forgot-password. The first two became
 * SESSION_LIFECYCLE; the last became real when the API grew a reset flow.
 */
export function anonymousCases(fixture: ContractFixture): ContractCase[] {
	return [
		{
			name: "signup, new account",
			path: "/auth/signup",
			init: json({
				email: fixture.freshEmail(),
				password: "correct-horse-battery",
			}),
			status: 201,
			// The five token responses set Content-Type by hand on both sides,
			// outside either one's helper, and the mock's said nothing (ONL-72).
			headers: { "Content-Type": "application/json" },
			body: { token: expectString, user: expectObject },
			forbidden: NO_SECRETS,
		},
		{
			name: "signup, address already taken",
			path: "/auth/signup",
			init: json({
				email: fixture.existingEmail,
				password: "correct-horse-battery",
			}),
			status: 409,
		},
		{
			name: "login, correct credentials",
			path: "/auth/login",
			init: json({
				email: fixture.existingEmail,
				password: fixture.existingPassword,
			}),
			status: 200,
			headers: { "Content-Type": "application/json" },
			body: { token: expectString, user: expectObject },
			forbidden: NO_SECRETS,
		},
		{
			name: "login, wrong password",
			path: "/auth/login",
			init: json({ email: fixture.existingEmail, password: "wrong" }),
			status: 401,
		},
		{
			// The fallback for an error neither side described. The API reads the
			// body with an unguarded request.json(), so a body that is not JSON
			// throws past every route and errorHandler answers a fixed 500. The
			// mock rethrew instead, so the same request rejected in development
			// and answered in production (ONL-72). This records what is: if the
			// route learns to answer 400, both sides change together.
			name: "login, body is not JSON",
			path: "/auth/login",
			init: {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: "not json",
			},
			status: 500,
			headers: { "Content-Type": "application/json" },
			body: {
				success: false,
				error: { code: "INTERNAL_ERROR", message: "Internal server error" },
			},
		},
		{
			name: "me, no token",
			path: "/auth/me",
			init: { method: "GET" },
			status: 401,
		},
		{
			name: "users/me, no token",
			path: "/api/users/me",
			init: { method: "GET" },
			status: 401,
		},
		{
			name: "activity, no token",
			path: "/api/activity",
			init: { method: "GET" },
			status: 401,
		},
		{
			name: "sessions, no token",
			path: "/api/sessions",
			init: { method: "GET" },
			status: 401,
		},
		{
			name: "tools, no token",
			path: "/api/tools?days=30&tz=UTC",
			init: { method: "GET" },
			status: 401,
		},
		{
			name: "context, no token",
			path: "/api/context?days=30&tz=UTC",
			init: { method: "GET" },
			status: 401,
		},
		{
			name: "session, no token",
			path: "/api/sessions/no-such-machine/no-such-session",
			init: { method: "GET" },
			status: 401,
		},
		{
			name: "plugins, no token",
			path: "/api/plugins?tz=America%2FNew_York",
			init: { method: "GET" },
			status: 401,
		},
		{
			name: "gates, no token",
			path: "/api/gates?tz=America%2FNew_York",
			init: { method: "GET" },
			status: 401,
		},
		{
			name: "project timeline, no token",
			path: "/api/projects/aaaaaaaaaaaa/timeline?days=30&tz=UTC",
			init: { method: "GET" },
			status: 401,
		},
		{
			name: "plugin, no token",
			path: "/api/plugins/curator?tz=America%2FNew_York",
			init: { method: "GET" },
			status: 401,
		},
		{
			name: "projects, no token",
			path: "/api/projects",
			init: { method: "GET" },
			status: 401,
		},
		{
			name: "project labels, no token",
			path: "/api/project-labels",
			init: { method: "GET" },
			status: 401,
		},
		{
			name: "project label write, no token",
			path: "/api/project-labels",
			init: {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					project_key: "6a7678979e31",
					machine_id: null,
					label: "onlooker",
				}),
			},
			status: 401,
		},
		...ORG_LIFECYCLE,
	];
}

/**
 * What a session survives, and what ends it.
 *
 * This is a decision, recorded, not a description of an accident. The two
 * implementations disagreed three ways and the disagreement traced to one
 * question: can an access token be withdrawn before it expires? A stateless JWT
 * cannot be - verification is a signature check with no lookup - so any answer
 * that claims otherwise is either a lie or a per-request database read.
 *
 * The answer taken:
 *
 *   Logout revokes the refresh token for the session that asked, and nothing
 *   else. The access token stays valid for the rest of its short life. Before
 *   this, apps/api revoked NOTHING on logout - measured, not assumed - so a
 *   logged-out session could refresh itself forever, each refresh minting a new
 *   30-day window. That was the actual exposure, and it was unbounded.
 *
 *   Sessions are concurrent and independently terminable. A second login does
 *   not disturb the first, and logging out one device does not sign out the
 *   others. The mock used to rotate on every issue, ending the prior session;
 *   that made a laptop and a phone mutually exclusive in development and not in
 *   production.
 *
 *   The residual window is the access-token lifetime, deliberately. An access
 *   token denylist would close it completely at the cost of a KV read on every
 *   authenticated request, forever; shortening the lifetime buys nearly the same
 *   protection for nothing. TOKEN_REVOCATION in WorkerEnv is where a denylist
 *   would go if that trade ever changes.
 *
 *   DELETION IS NOT THAT WINDOW, and the distinction is easy to lose. Logging
 *   out leaves an account that still exists, so there is nothing to look up and
 *   the residual window above stands. An account that has DEPARTED is a
 *   different question, and the session path is already asking it: it reads the
 *   `users` row on every request to refuse an anonymized account, so refusing a
 *   deleted one costs nothing beyond what that read already pays. ONL-146 found
 *   the two halves disagreeing - a deleted account's token authenticated for
 *   fifteen minutes while an anonymized account's was refused - and the cause
 *   was a predicate that answered "no" for a missing row, not a cost anybody
 *   had weighed. Both are refused now, in resolvePrincipal.
 *
 *   So the reasoning to carry forward is narrower than it first looks: a
 *   stateless token cannot be withdrawn WITHOUT A LOOKUP. Where a lookup is
 *   already happening, "we cannot withdraw it" stops being true, and the
 *   question becomes what that lookup should conclude.
 *
 * Both runners drive these as an ordered flow rather than single requests, since
 * each step depends on the last. The numbers live here so the decision has one
 * home; the mechanics differ per side because the mock and the worker's
 * default export are reached differently.
 */
export const SESSION_LIFECYCLE = {
	/** The access token still works right after logout - it cannot be withdrawn. */
	accessTokenAfterLogout: 200,
	/** The refresh token is gone, so the session cannot renew itself. */
	refreshAfterLogout: 401,
	/** Logging in again leaves the earlier session untouched. */
	firstSessionAfterSecondLogin: 200,
	/** And the earlier session can still be ended on its own. */
	refreshAfterLoggingOutTheFirstSession: 401,
} as const;

/**
 * Minting, listing and revoking a machine credential.
 *
 * Driven as a flow rather than as cases, because every step needs the id or
 * the token the one before it returned, and a static `path` cannot say "revoke
 * the one you just made."
 *
 * This surface had no contract of any kind until 2026-08-25. It was registered
 * outside `/api/`, so no case could reach it through the mock, which made the
 * one place in the product that mints a credential the only one outside the
 * gate this package exists to be.
 */
export const MACHINE_LIFECYCLE = {
	/** Minting answers 201 and hands back the raw token. */
	create: 201,
	/**
	 * The prefix the raw token carries. Not decoration: it makes the value
	 * recognizable in a paste and greppable by secret scanners, which is what
	 * gets a leaked credential noticed.
	 */
	tokenPrefix: "onlk_",
	/** A name that is blank or only whitespace mints nothing. */
	blankName: 400,
	/**
	 * The raw token is in the create response and nowhere else, ever. The list
	 * is where a second copy would surface if one existed, so the list is where
	 * this is asserted.
	 */
	tokenInList: false,
	/** Revoking one you own succeeds. */
	revokeOwn: 200,
	/**
	 * And revoking it again answers 404, not 200. The row is already out of the
	 * caller's reach; reporting success twice would tell a user that a second
	 * revoke did something.
	 */
	revokeTwice: 404,
	/**
	 * Another user's machine answers 404, not 403. A 403 confirms the id
	 * exists, which is an existence oracle over other users' rows.
	 */
	revokeSomeoneElses: 404,
	/** Deleting a revoked machine from the page succeeds. */
	removeRevoked: 200,
	/** A live machine cannot be removed: it would vanish while still working. */
	removeLive: 404,
	/** Removing twice answers 404, as revoking twice does. */
	removeTwice: 404,
	/** 404 and not 403, for revokeSomeoneElses's reason. */
	removeSomeoneElses: 404,
	/**
	 * The exact fields a listed machine carries - nothing more asserted here,
	 * because extra fields are allowed and these are the ones the page
	 * reads by name (`id`, `created_at` and `last_used_at` render the row;
	 * `name` labels it; `revoked_at` decides whether it offers Revoke or
	 * Delete; `removed_at` is listed even though MachinesPage hides such a
	 * row, because the Sessions page still needs it to name the machine an old
	 * session came from).
	 *
	 * Nothing else in this package pins them: the static case below asserts
	 * only `body: { machines: expectArray }`, and apps/api's own
	 * machine-tokens.test.ts reads `revoked_at`/`last_used_at` as raw DB
	 * columns via `db().prepare()`, never as JSON keys a client would see. A
	 * select alias renamed in `listMachineTokens` could ship - every suite and
	 * `tsc` green - while the page silently rendered "Never used" for every
	 * machine and "Invalid Date" under Created. This is the one place that
	 * rename fails.
	 *
	 * `inventory_at` and `plugin_count` joined them when machines began
	 * reporting what they run. The count and never the document: a list
	 * carrying every machine's full inventory is what the browse-then-detail
	 * split exists to prevent, and `inventoryInList` below fails if one leaks.
	 *
	 * `org_id` joined them when minting began binding a token to an org - the
	 * page resolves the org's name itself from the account's own org list, so
	 * this carries only the id, never a join.
	 */
	listFields: [
		"id",
		"name",
		"created_at",
		"last_used_at",
		"revoked_at",
		"removed_at",
		"inventory_at",
		"plugin_count",
		"org_id",
	],
	/**
	 * A listed machine never carries its inventory document. `scopes` is the
	 * tripwire because it appears only inside one - `plugins` alone would also
	 * match a summary field someone adds later, and `inventory` is a prefix of
	 * `inventory_at`, which is supposed to be there.
	 */
	inventoryInList: false,
	inventoryDocumentKey: "scopes",
	/**
	 * The exact fields the create response carries. `name` is rendered by
	 * `TokenReveal` ("the token for <name>") and was asserted nowhere before
	 * this - a rename here would blank that sentence with every other check
	 * still passing.
	 *
	 * `org_id` joined this when minting began binding a token to an org - the
	 * contract's own mint names none, so it comes back null, but the key is
	 * still part of the shape both implementations must agree on.
	 */
	createFields: ["id", "name", "token", "org_id"],
} as const;

/**
 * The account-management surface: reading a profile, editing it, changing a
 * password, deleting an account.
 *
 * These were 501 stubs in apps/api while apps/web's mock implemented all of
 * them, so the settings page worked in development and did not exist in
 * production. The mock therefore set the contract by default, and this records
 * what it had already decided rather than inventing anything.
 *
 * Driven as flows, because each step depends on the last and two of them are
 * destructive.
 */
export const ACCOUNT_CONTRACT = {
	/** Editing to an address another account holds. */
	emailTaken: 409,
	/**
	 * Changing an address clears its verified mark. The new address has proven
	 * nothing, and carrying the old proof across would make the flag a lie.
	 */
	emailChangeClearsVerification: false,
	/** Changing a password without the current one right. */
	wrongCurrentPassword: 401,
	/** The old password stops working immediately. */
	loginWithOldPasswordAfterChange: 401,
	/** And the new one starts. */
	loginWithNewPasswordAfterChange: 200,
	/**
	 * A password change ends every other session.
	 *
	 * This is the one place the two implementations genuinely disagreed rather
	 * than one being unimplemented: the mock changed the password and left every
	 * session alone. That is the wrong answer. Someone changing a password is
	 * usually acting on the belief that the old one is compromised, and leaving
	 * the attacker's session live defeats the act. apps/web's own reset flow
	 * already invalidated sessions, so the mock was inconsistent with itself.
	 *
	 * The session that made the change keeps working - being asked to sign in
	 * again immediately after proving you know both passwords is noise.
	 */
	otherSessionsAfterPasswordChange: 401,
	/** Deleting an account takes its sessions with it. */
	refreshAfterAccountDeleted: 401,
	/** And the account is really gone, not just flagged. */
	loginAfterAccountDeleted: 401,
} as const;

/**
 * Email verification and password reset.
 *
 * The uniform forgot-password response is the load-bearing part. Anything that
 * varies with whether an address is registered - status, body, or noticeably,
 * timing - turns this endpoint into a way to ask who has an account here, which
 * is exactly what someone assembling a credential-stuffing list wants to know.
 *
 * Both implementations answer 200 with the same body either way.
 */
export const EMAIL_FLOW_CONTRACT = {
	/** Asking to reset a registered address. */
	forgotPasswordKnownAddress: 200,
	/** And an unregistered one. Identical, deliberately. */
	forgotPasswordUnknownAddress: 200,
	/** Checking a live reset link is a read, so the link still works afterward. */
	verifyResetTokenStillSpendable: true,
	/** Checking any link answers 200 - "not valid" is an answer, not an error. */
	verifyResetTokenStatus: 200,
	/** A reset link works exactly once. */
	resetPasswordReplayed: 400,
	/** A reset ends every session, since the old credentials are suspect. */
	sessionsAfterReset: 401,
	/** A verification link cannot be spent as a password reset. */
	crossFlowTokenUse: 400,
	/** An unknown or expired verification token. */
	verifyEmailInvalidToken: 400,
} as const;

/**
 * Cases running with a valid access token, which the runner attaches.
 *
 * `body` is the point of this group rather than `status`. All three answered 200
 * before and after the dashboard incident; what broke was the shape underneath.
 *
 * Note that /auth/me and /api/users/me disagree on purpose - the first wraps in
 * `user`, the second returns the profile bare. That is what both implementations
 * do today, and this table records what is, not what would be tidier.
 */
export function authenticatedCases(): ContractCase[] {
	return [
		{
			name: "profile, valid token",
			path: "/auth/profile",
			init: { method: "GET" },
			status: 200,
			// The settings page reads createdAt and emailVerified off this and
			// nothing else provides them - /auth/me returns the slimmer user.
			body: { user: expectObject },
			forbidden: NO_SECRETS,
		},
		{
			name: "me, valid token",
			path: "/auth/me",
			init: { method: "GET" },
			status: 200,
			headers: { "Content-Type": "application/json" },
			body: { user: expectObject },
			forbidden: NO_SECRETS,
		},
		{
			name: "users/me, valid token",
			path: "/api/users/me",
			init: { method: "GET" },
			status: 200,
			body: {
				id: expectString,
				email: expectString,
				createdAt: expectString,
			},
			forbidden: NO_SECRETS,
		},
		{
			name: "lesson pool, empty",
			path: "/api/lessons",
			init: { method: "GET" },
			status: 200,
			headers: { "Content-Type": "application/json" },
			// Bare, and `lessons` is an array even when there is nothing in it.
			// An empty pool is not a 404 and not a null - the two-pane UI
			// renders an empty state from this, and a missing key throws.
			// `cursor` is pinned too - it is the field the pagination loop
			// reads, and its absence produces an infinite loop, not a visible
			// error.
			body: {
				lessons: expectArray,
				cursor: null,
				has_more: false,
				// Pinned for the same reason `cursor` is: the detail pane reads
				// it to decide whether to offer a status control, and an absent
				// key there silently offers nothing rather than failing visibly.
				owned_ids: expectArray,
				// Pinned for the same reason `owned_ids` is: the detail pane reads
				// it to show who wrote an org lesson, and an absent key there
				// silently shows nothing rather than failing visibly.
				authors: expectObject,
				// Pinned for the same reason `authors` is: the detail pane reads
				// it to decide whether to offer a retract control, and an absent
				// key there silently offers nothing rather than failing visibly.
				retractable_in: expectObject,
				// Pinned for the same reason `authors` is: the detail pane reads
				// it to decide whether to say an author has left, and an absent
				// key there silently says nothing rather than failing visibly.
				former_authors: expectArray,
			},
			forbidden: NO_SECRETS,
		},
		{
			name: "lesson pool, filtered and limited",
			path: "/api/lessons?status=active&limit=10",
			init: { method: "GET" },
			status: 200,
			// The query string is the point of this case, not the filter. The
			// mock matches on a path that still carries `?...`, so an equality
			// check there passes the case above and fails every real call the
			// app makes. One case with parameters is what keeps the two
			// implementations honest about parsing them at all.
			body: {
				lessons: expectArray,
				cursor: null,
				has_more: false,
				// Pinned for the same reason `cursor` is: the detail pane reads
				// it to decide whether to offer a status control, and an absent
				// key there silently offers nothing rather than failing visibly.
				owned_ids: expectArray,
				// Pinned for the same reason `owned_ids` is: the detail pane reads
				// it to show who wrote an org lesson, and an absent key there
				// silently shows nothing rather than failing visibly.
				authors: expectObject,
				// Pinned for the same reason `authors` is: the detail pane reads
				// it to decide whether to offer a retract control, and an absent
				// key there silently offers nothing rather than failing visibly.
				retractable_in: expectObject,
				// Pinned for the same reason `authors` is: the detail pane reads
				// it to decide whether to say an author has left, and an absent
				// key there silently says nothing rather than failing visibly.
				former_authors: expectArray,
			},
			forbidden: NO_SECRETS,
		},
		{
			name: "activity feed, valid token",
			path: "/api/activity",
			init: { method: "GET" },
			status: 200,
			headers: { "Content-Type": "application/json" },
			// Bare, and `events` is an array even when there is nothing in it.
			// An empty feed is not a 404 and not a null - the screen renders an
			// empty state from this, and a missing key throws.
			body: {
				events: expectArray,
				cursor: null,
				has_more: false,
			},
			forbidden: NO_SECRETS,
		},
		{
			name: "sessions feed, empty",
			path: "/api/sessions",
			init: { method: "GET" },
			status: 200,
			// `sessions` is an array even when nothing has synced yet - the
			// two-empty-states distinction the web page draws (no machine vs.
			// nothing over threshold) happens above this envelope, not in it.
			body: { sessions: expectArray, has_more: false },
			forbidden: NO_SECRETS,
		},
		{
			// A fresh account owns no sessions, so any id is unknown. The API
			// answers someone else's session with this same 404, so the case
			// covers both.
			name: "session, unknown",
			path: "/api/sessions/no-such-machine/no-such-session",
			init: { method: "GET" },
			status: 404,
			body: { error: { code: "not_found" } },
			forbidden: NO_SECRETS,
		},
		{
			name: "sessions, unusable project filter",
			path: "/api/sessions?project=nope",
			init: { method: "GET" },
			status: 400,
			body: { error: { code: "invalid_project" } },
			forbidden: NO_SECRETS,
		},
		{
			// The route reads the filter before the cursor, so a request wrong
			// in both says the filter is.
			name: "sessions, unusable project filter and cursor",
			path: "/api/sessions?project=nope&cursor=not-a-cursor",
			init: { method: "GET" },
			status: 400,
			body: { error: { code: "invalid_project" } },
			forbidden: NO_SECRETS,
		},
		{
			name: "sessions, empty machine filter",
			path: "/api/sessions?machine=",
			init: { method: "GET" },
			status: 400,
			body: { error: { code: "invalid_machine" } },
			forbidden: NO_SECRETS,
		},
		{
			name: "sessions, two machines",
			path: "/api/sessions?machine=a&machine=b",
			init: { method: "GET" },
			status: 400,
			body: { error: { code: "invalid_machine" } },
			forbidden: NO_SECRETS,
		},
		{
			// One machine is fine, including one the account doesn't have: the
			// page is empty rather than an error.
			name: "sessions, one machine",
			path: "/api/sessions?machine=no-such-machine",
			init: { method: "GET" },
			status: 200,
			body: { sessions: expectArray, has_more: false },
			forbidden: NO_SECRETS,
		},
		{
			// A search reads titles only (ONL-340). Refused past 100 characters
			// rather than cut, since a shorter search is a different one.
			name: "sessions, search too long",
			path: `/api/sessions?q=${"a".repeat(101)}`,
			init: { method: "GET" },
			status: 400,
			body: { error: { code: "invalid_query" } },
			forbidden: NO_SECRETS,
		},
		{
			// Blank is no search at all, not a search for spaces.
			name: "sessions, blank search",
			path: "/api/sessions?q=%20%20",
			init: { method: "GET" },
			status: 200,
			body: { sessions: expectArray, has_more: false },
			forbidden: NO_SECRETS,
		},
		{
			name: "sessions, search",
			path: "/api/sessions?q=pool",
			init: { method: "GET" },
			status: 200,
			body: { sessions: expectArray, has_more: false },
			forbidden: NO_SECRETS,
		},
		{
			// ONL-360. A project with no git data is an empty timeline, not a
			// 404: the page shows today's view and says how to turn it on.
			name: "project timeline, nothing reported",
			path: "/api/projects/aaaaaaaaaaaa/timeline?days=30&tz=UTC",
			init: { method: "GET" },
			status: 200,
			body: {
				days: 30,
				tz: "UTC",
				totals: expectObject,
				weeks: expectArray,
				main: null,
			},
			forbidden: NO_SECRETS,
		},
		{
			// The reader's zone decides the weeks, so a missing one is refused
			// rather than guessed, as for /api/spend.
			name: "project timeline, no time zone",
			path: "/api/projects/aaaaaaaaaaaa/timeline?days=30",
			init: { method: "GET" },
			status: 400,
			body: { error: { code: "invalid_timezone" } },
			forbidden: NO_SECRETS,
		},
		{
			name: "project timeline, unknown period",
			path: "/api/projects/aaaaaaaaaaaa/timeline?days=14&tz=UTC",
			init: { method: "GET" },
			status: 400,
			body: { error: { code: "invalid_period" } },
			forbidden: NO_SECRETS,
		},
		{
			name: "project timeline, not a key",
			path: "/api/projects/nope/timeline?days=30&tz=UTC",
			init: { method: "GET" },
			status: 400,
			body: { error: { code: "invalid_project" } },
			forbidden: NO_SECRETS,
		},
		{
			// Estimated spend (ONL-343). Only the periods the page offers.
			name: "spend, unknown period",
			path: "/api/spend?days=14&tz=UTC",
			init: { method: "GET" },
			status: 400,
			body: { error: { code: "invalid_period" } },
			forbidden: NO_SECRETS,
		},
		{
			// Days are the reader's, so the zone is required, as for plugins.
			name: "spend, no time zone",
			path: "/api/spend?days=30",
			init: { method: "GET" },
			status: 400,
			body: { error: { code: "invalid_timezone" } },
			forbidden: NO_SECRETS,
		},
		{
			// Arrays and counts even for a fresh account: the page reads them,
			// and no usage is zero sessions with usage, not a missing field.
			name: "spend, valid token",
			path: "/api/spend?days=30&tz=UTC",
			init: { method: "GET" },
			status: 200,
			body: {
				prices_as_of: expectString,
				sessions_with_usage: 0,
				tokens: expectObject,
				by_day: expectArray,
				by_repository: expectArray,
				by_model: expectArray,
				top_sessions: expectArray,
				unpriced_models: expectArray,
				// Plugins' own model calls (ONL-376), apart from the rest: none
				// is zero sessions with overhead, never a missing object.
				overhead: {
					sessions_with_overhead: 0,
					usd: 0,
					tokens: expectObject,
					calls: expectObject,
					paired: { sessions: 0 },
					by_plugin: expectArray,
					by_purpose: expectArray,
					unpriced_models: expectArray,
				},
				// ONL-377: no session is none in either basis, never a missing
				// object, and nothing left out.
				efficiency: {
					per_commit: { sessions: 0, usd: 0, count: 0, left_out: expectObject },
					per_prompt: { sessions: 0, usd: 0, count: 0, left_out: expectObject },
					cache: { saved_usd: 0, premium_usd: 0 },
				},
				// ONL-382: part of the estimate, never added; none is zero
				// sessions with subagents, never a missing object.
				subagents: {
					sessions_with_subagents: 0,
					runs: 0,
					usd: 0,
					paired: { sessions: 0 },
					by_agent: expectArray,
					unpriced_models: expectArray,
				},
			},
			forbidden: NO_SECRETS,
		},
		{
			// How tool calls went (ONL-377). The period and zone are Spend's.
			name: "tools, unknown period",
			path: "/api/tools?days=14&tz=UTC",
			init: { method: "GET" },
			status: 400,
			body: { error: { code: "invalid_period" } },
			forbidden: NO_SECRETS,
		},
		{
			name: "tools, no time zone",
			path: "/api/tools?days=30",
			init: { method: "GET" },
			status: 400,
			body: { error: { code: "invalid_timezone" } },
			forbidden: NO_SECRETS,
		},
		{
			// Arrays and counts even for a fresh account, and twelve weeks the
			// chart draws whatever the period.
			name: "tools, valid token",
			path: "/api/tools?days=30&tz=UTC",
			init: { method: "GET" },
			status: 200,
			body: {
				days: 30,
				from: expectString,
				to: expectString,
				sessions_in_period: 0,
				sessions_with_tools: 0,
				tools: expectArray,
				programs: {
					failures: expectArray,
					bash_failed: 0,
					capped_sessions: 0,
				},
				steering: {
					per_call: { sessions: 0, left_out: expectObject },
					per_commit: { sessions: 0, left_out: expectObject },
				},
				loops: expectArray,
			},
			forbidden: NO_SECRETS,
		},
		{
			// How full contexts got (ONL-380). The period and zone are Spend's.
			name: "context, unknown period",
			path: "/api/context?days=14&tz=UTC",
			init: { method: "GET" },
			status: 400,
			body: { error: { code: "invalid_period" } },
			forbidden: NO_SECRETS,
		},
		{
			name: "context, no time zone",
			path: "/api/context?days=30",
			init: { method: "GET" },
			status: 400,
			body: { error: { code: "invalid_timezone" } },
			forbidden: NO_SECRETS,
		},
		{
			// Buckets and counts even for a fresh account; null where a spread
			// has nothing to spread.
			name: "context, valid token",
			path: "/api/context?days=30&tz=UTC",
			init: { method: "GET" },
			status: 200,
			body: {
				days: 30,
				from: expectString,
				to: expectString,
				sessions_in_period: 0,
				sessions_with_context: 0,
				peak_buckets: expectArray,
				request_buckets: expectArray,
				compacted_sessions: 0,
				prompts_before_first: null,
				compactions: {
					total: 0,
					by_trigger: { auto: 0, manual: 0, other: 0 },
					ratio_buckets: expectArray,
					ratio_unknown: 0,
					duration_ms: null,
				},
			},
			forbidden: NO_SECRETS,
		},
		{
			name: "plugins, valid token",
			path: "/api/plugins?tz=America%2FNew_York",
			init: { method: "GET" },
			status: 200,
			// Arrays even for a fresh account: the page reads their lengths, and
			// a missing key throws.
			body: {
				window: expectObject,
				plugins: expectArray,
				unclassified: expectArray,
				silent: expectArray,
			},
			forbidden: NO_SECRETS,
		},
		{
			name: "plugins, no timezone",
			path: "/api/plugins",
			init: { method: "GET" },
			status: 400,
			body: { error: { code: "invalid_timezone" } },
			forbidden: NO_SECRETS,
		},
		{
			name: "gates, valid token",
			path: "/api/gates?tz=America%2FNew_York",
			init: { method: "GET" },
			status: 200,
			// Arrays even for a fresh account: the page draws a panel per gate
			// and reads the holds' length, and a missing key throws. That there
			// are always five gates is the route test's to pin.
			body: {
				window: expectObject,
				gates: expectArray,
				recent_holds: expectArray,
			},
			forbidden: NO_SECRETS,
		},
		{
			name: "gates, no timezone",
			path: "/api/gates",
			init: { method: "GET" },
			status: 400,
			body: { error: { code: "invalid_timezone" } },
			forbidden: NO_SECRETS,
		},
		{
			name: "plugin, no timezone",
			path: "/api/plugins/curator",
			init: { method: "GET" },
			status: 400,
			body: { error: { code: "invalid_timezone" } },
			forbidden: NO_SECRETS,
		},
		{
			// A fresh account has no sessions and no machines, so every name is
			// unknown. The API answers someone else's plugin with this same 404.
			name: "plugin, unknown",
			path: "/api/plugins/curator?tz=America%2FNew_York",
			init: { method: "GET" },
			status: 404,
			body: { error: { code: "not_found" } },
			forbidden: NO_SECRETS,
		},
		{
			name: "projects, valid token",
			path: "/api/projects",
			init: { method: "GET" },
			status: 200,
			// An array even with nothing reported: the page's empty state reads
			// its length, and a missing key throws.
			body: { projects: expectArray },
			forbidden: NO_SECRETS,
		},
		{
			name: "project labels, valid token",
			path: "/api/project-labels",
			init: { method: "GET" },
			status: 200,
			// An array even when nothing is named: the page falls back to the
			// raw key for every repository, and a missing key throws.
			body: { labels: expectArray },
			forbidden: NO_SECRETS,
		},
		{
			name: "project label, remote key",
			path: "/api/project-labels",
			init: {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					project_key: "6a7678979e31",
					machine_id: null,
					label: "  onlooker  ",
				}),
			},
			status: 200,
			// Echoes what was stored - trimmed - so the page can show it without
			// re-reading the list.
			body: {
				project_key: "6a7678979e31",
				machine_id: null,
				label: "onlooker",
			},
			forbidden: NO_SECRETS,
		},
		{
			name: "project label, key that is not 12 hex",
			path: "/api/project-labels",
			init: {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					project_key: "not-a-key",
					machine_id: null,
					label: "onlooker",
				}),
			},
			status: 400,
			body: { error: { code: "invalid_project_key" } },
		},
		{
			name: "project label, bidi override",
			path: "/api/project-labels",
			init: {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					project_key: "6a7678979e31",
					machine_id: null,
					label: "‮ekoolno",
				}),
			},
			status: 400,
			body: { error: { code: "invalid_label" } },
		},
		{
			name: "machines list, valid token",
			path: "/api/machines",
			init: { method: "GET" },
			status: 200,
			// `machines` is an array even when the account has none. The page
			// renders its empty state from this, and a missing key throws.
			body: { machines: expectArray },
			// Not the bare word "token": a machine someone names "work token
			// laptop" would trip a substring search and fail a green suite for
			// no reason. `onlk_` is the prefix every minted token carries and
			// nothing else does, which makes it the exact tripwire for the one
			// thing that must never appear in a list response.
			forbidden: [...NO_SECRETS, "token_hash", "onlk_"],
		},
		{
			name: "machine with a blank name",
			path: "/api/machines",
			init: json({ name: "   " }),
			status: 400,
		},
		{
			name: "an unknown lesson status is rejected",
			path: "/api/lessons?status=banana",
			init: { method: "GET" },
			status: 400,
			forbidden: NO_SECRETS,
		},
		{
			name: "lessons, unusable project filter",
			path: "/api/lessons?project=nope",
			init: { method: "GET" },
			status: 400,
			body: { error: { code: "invalid_project" } },
			forbidden: NO_SECRETS,
		},
		{
			name: "lessons, a machine's root value is not a lesson filter",
			path: "/api/lessons?project=m1:aaaaaaaaaaaa",
			init: { method: "GET" },
			status: 400,
			body: { error: { code: "invalid_project" } },
			forbidden: NO_SECRETS,
		},
		{
			// 38 since the stack filter took one of D1's 100 binds (ONL-14).
			name: "lessons, more project filters than one read binds",
			path: `/api/lessons?${Array.from(
				{ length: 39 },
				(_, i) => `project=${i.toString(16).padStart(12, "0")}`,
			).join("&")}`,
			init: { method: "GET" },
			status: 400,
			body: { error: { code: "invalid_project" } },
			forbidden: NO_SECRETS,
		},
		{
			name: "lessons, stack filter",
			path: "/api/lessons?stack=vite&stack=react",
			init: { method: "GET" },
			status: 200,
			body: { lessons: expectArray },
			forbidden: NO_SECRETS,
		},
		{
			name: "lessons, empty stack filter",
			path: "/api/lessons?stack=",
			init: { method: "GET" },
			status: 400,
			body: { error: { code: "invalid_stack" } },
			forbidden: NO_SECRETS,
		},
		{
			name: "lessons, more stack filters than one read allows",
			path: `/api/lessons?${Array.from(
				{ length: 21 },
				(_, i) => `stack=s${i}`,
			).join("&")}`,
			init: { method: "GET" },
			status: 400,
			body: { error: { code: "invalid_stack" } },
			forbidden: NO_SECRETS,
		},
		{
			name: "an empty cursor is treated as no cursor",
			path: "/api/lessons?cursor=",
			init: { method: "GET" },
			status: 200,
			body: {
				lessons: expectArray,
				cursor: null,
				has_more: false,
				// Pinned for the same reason `cursor` is: the detail pane reads
				// it to decide whether to offer a status control, and an absent
				// key there silently offers nothing rather than failing visibly.
				owned_ids: expectArray,
				// Pinned for the same reason `owned_ids` is: the detail pane reads
				// it to show who wrote an org lesson, and an absent key there
				// silently shows nothing rather than failing visibly.
				authors: expectObject,
				// Pinned for the same reason `authors` is: the detail pane reads
				// it to decide whether to offer a retract control, and an absent
				// key there silently offers nothing rather than failing visibly.
				retractable_in: expectObject,
				// Pinned for the same reason `authors` is: the detail pane reads
				// it to decide whether to say an author has left, and an absent
				// key there silently says nothing rather than failing visibly.
				former_authors: expectArray,
			},
			forbidden: NO_SECRETS,
		},
		{
			name: "a cursor this server did not mint is rejected",
			path: "/api/lessons?cursor=not-a-real-cursor",
			init: { method: "GET" },
			status: 400,
			forbidden: NO_SECRETS,
		},
		{
			// CmFiYw== is base64 of "\nabc" - well-formed base64, two parts, but
			// the first is empty. decodeCursor requires BOTH parts non-empty, not
			// merely two of them, so this must be rejected the same as garbage.
			name: "a cursor missing half its key is rejected",
			path: "/api/lessons?cursor=CmFiYw%3D%3D",
			init: { method: "GET" },
			status: 400,
			forbidden: NO_SECRETS,
		},
		{
			name: "lesson that nobody holds",
			path: "/api/lessons/01NOPE00000000000000000000",
			init: { method: "GET" },
			status: 404,
			forbidden: NO_SECRETS,
		},
		{
			name: "transition to a status the browser may not assert",
			path: "/api/lessons/01NOPE00000000000000000000/status",
			init: {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ status: "refuted" }),
			},
			// 400 and not 404: the status is rejected before the lesson is
			// looked up, so this holds without either side seeding a lesson.
			status: 400,
			body: { error: { code: "status_not_allowed" } },
			forbidden: NO_SECRETS,
		},
		{
			name: "an error carries the shared envelope",
			path: "/api/lessons/01NOPE00000000000000000000",
			init: { method: "GET" },
			status: 404,
			// The one case that pins an ERROR body rather than just its status.
			// Every other error case here asserts status alone, which is how the
			// mock and apps/api managed to disagree about this shape for months:
			// the suite built to catch drift could not see it. `error` must be an
			// object, not a bare code string - that difference put an object in
			// AuthApiError.code and made `err.code === "..."` false in production.
			body: {
				success: false,
				error: { code: "not_found", message: expectString },
			},
			forbidden: NO_SECRETS,
		},
	];
}

/**
 * Orgs. Authenticated cases run with the fixture's own access token; the
 * runner supplies it, because the two implementations cannot share one.
 *
 * Only the cases whose shape apps/web reads are pinned here. The role matrix
 * lives in apps/api's own orgs-authorization.test.ts, which can seed two
 * accounts in one org - something a contract case cannot express.
 */
export const ORG_LIFECYCLE: ContractCase[] = [
	{
		name: "GET /api/orgs with no credential",
		path: "/api/orgs",
		init: { method: "GET" },
		status: 401,
	},
	{
		name: "POST /api/orgs with no credential",
		path: "/api/orgs",
		init: {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name: "Acme" }),
		},
		status: 401,
	},
	{
		name: "GET /api/orgs/:id/members with no credential",
		path: "/api/orgs/any/members",
		init: { method: "GET" },
		status: 401,
	},
	{
		name: "POST /api/orgs/:id/invites with no credential",
		path: "/api/orgs/any/invites",
		init: {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ email: "new@example.com", role: "member" }),
		},
		status: 401,
	},
	{
		name: "POST /api/orgs/:id/lessons/:lessonId/retract with no credential",
		path: "/api/orgs/any/lessons/any/retract",
		init: { method: "POST" },
		status: 401,
	},
	{
		name: "DELETE /api/orgs/:id with no credential",
		path: "/api/orgs/any",
		init: { method: "DELETE" },
		status: 401,
	},
	{
		// The value is irrelevant - 401 lands before the body is read - so this
		// is deliberately a single character rather than anything resembling a
		// credential.
		name: "POST /api/orgs/invites/accept with no credential",
		path: "/api/orgs/invites/accept",
		init: {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ token: "x" }),
		},
		status: 401,
	},
	{
		// The one org route that takes no credential by design. An absent token
		// is 400, which is a different claim from an invalid one answering
		// { valid: false } - worth pinning, because a handler that 400s both
		// would make the web app show an error page where it should show
		// "this invitation is no longer valid".
		name: "GET /api/orgs/invites/verify with nothing to check",
		path: "/api/orgs/invites/verify",
		init: { method: "GET" },
		status: 400,
	},
];

/**
 * Every way `actual` fails to satisfy `expected`, as readable strings. Empty
 * means it matched.
 *
 * Extra keys in `actual` pass: adding a field to a response breaks no client, so
 * the contract should not forbid it. Renaming or dropping one does.
 */
export function shapeFailures(
	actual: unknown,
	expected: Record<string, unknown>,
	/**
	 * Key prefix for failure messages, so a nested failure reads `error.code`
	 * rather than `code`. Internal - callers pass nothing.
	 */
	path = "",
): string[] {
	if (typeof actual !== "object" || actual === null) {
		return [
			`${path || "body"} is ${actual === null ? "null" : typeof actual}, not an object`,
		];
	}
	const value = actual as Record<string, unknown>;

	return Object.entries(expected).flatMap(([key, want]) => {
		const here = path ? `${path}.${key}` : key;
		if (!(key in value)) return [`missing "${here}"`];
		return valueFailures(value[key], want, here);
	});
}

/**
 * One expected value against one actual value, at `here`.
 *
 * Extracted from `shapeFailures` so an array's elements are compared by the
 * same rules as an object's properties. Inlined in the entry loop, the rules
 * were reachable only from a key, so an element could never be a symbol
 * expectation, a nested shape, or an array of its own.
 */
function valueFailures(got: unknown, want: unknown, here: string): string[] {
	if (want === expectObject) {
		return typeof got === "object" && got !== null && !Array.isArray(got)
			? []
			: [`"${here}" should be an object, got ${describe(got)}`];
	}
	if (want === expectArray) {
		return Array.isArray(got)
			? []
			: [`"${here}" should be an array, got ${describe(got)}`];
	}
	if (want === expectString) {
		return typeof got === "string" && got.length > 0
			? []
			: [`"${here}" should be a non-empty string, got ${describe(got)}`];
	}

	// An array expectation describes elements positionally, each compared by
	// these same rules - so an element can itself be a symbol expectation, a
	// nested shape, or another array. Before this branch existed an array fell
	// through to `got === want` below, a reference comparison against a fresh
	// literal that failed unconditionally: the same trap the nested-object
	// branch removed, one type over, and reported the same misleading way -
	// `"xs" should be 1,2, got an array` reads like a value mismatch rather
	// than the impossibility it was.
	//
	// Length is checked rather than treated the way an object's extra keys
	// are. An object's extras are the fields a real response carries beyond
	// what a case pins; an array's extra element is a different answer at a
	// position the expectation named.
	if (Array.isArray(want)) {
		if (!Array.isArray(got)) {
			return [`"${here}" should be an array, got ${describe(got)}`];
		}
		if (got.length !== want.length) {
			return [
				`"${here}" should have ${want.length} elements, got ${got.length}`,
			];
		}
		return want.flatMap((element, index) =>
			valueFailures(got[index], element, `${here}[${index}]`),
		);
	}

	// A plain object expectation describes a nested shape, and is compared as
	// a subset just like the top level. Before this branch existed the value
	// fell through to `got === want` below - a reference comparison against a
	// fresh object literal, which failed unconditionally. So nobody could
	// write a nested expectation, everyone reached for `expectObject`, and
	// that says nothing about the contents. A renamed `code` passed the suite.
	//
	// Placement relative to the symbol checks above is not load-bearing: the
	// three expectations are `Symbol.for(...)` values, and `typeof aSymbol` is
	// "symbol", so this guard cannot catch them wherever it sits. The
	// `!Array.isArray` half is kept for the same reason - the array branch
	// above already claimed those, but the guard should not depend on it.
	if (typeof want === "object" && want !== null && !Array.isArray(want)) {
		return shapeFailures(got, want as Record<string, unknown>, here);
	}

	return got === want
		? []
		: [`"${here}" should be ${String(want)}, got ${describe(got)}`];
}

/** Forbidden substrings that do appear in the serialized body. */
export function forbiddenPresent(
	body: unknown,
	forbidden: readonly string[],
): string[] {
	const serialized = JSON.stringify(body ?? null);
	return forbidden.filter((needle) => serialized.includes(needle));
}

function describe(value: unknown): string {
	if (value === null) return "null";
	if (Array.isArray(value)) return "an array";
	return typeof value;
}
