import { AuthApiError } from "@onlooker/auth-react";
import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import {
	MemoryRouter,
	Route,
	Routes,
	useOutletContext,
} from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { labelIdentity } from "../api/labelsApi";
import type { Project } from "../api/projectsApi";
import LessonsPage, { type LessonsContext } from "../pages/LessonsPage";

// auth and lessonsApi are the seams, matching machines-route.test.tsx.
// Everything between them - App's route table, the layout route, the Outlet
// context - stays real, so a route that stops nesting correctly fails here
// rather than in production. Mounting the real App is also what keeps this
// file from carrying a second copy of the route tree that could drift.
vi.mock("../auth", () => ({
	auth: {
		RequireAuth: ({ children }: { children: unknown }) => children,
		useAuth: () => ({
			user: { id: "u1", email: "someone@example.com" },
			logout: vi.fn(),
			refresh: vi.fn(),
			sessionExpiresAt: null,
			sessionExpiringSoon: false,
		}),
	},
}));

const mocks = vi.hoisted(() => ({
	listLessons: vi.fn(),
	getLesson: vi.fn(),
	setLessonStatus: vi.fn(),
	retractOrgLesson: vi.fn(),
	listLabels: vi.fn(),
	listProjects: vi.fn(),
}));

vi.mock("../api/projectsApi", () => ({
	PROJECT_ENDPOINTS: { projects: "/api/projects" },
	listProjects: mocks.listProjects,
}));

// importOriginal so labelIdentity and nameForKey stay real, the reasoning
// sessions-page.test.tsx gives: the page and these tests must agree on how a
// label is keyed.
vi.mock("../api/labelsApi", async (importOriginal) => ({
	...(await importOriginal<typeof import("../api/labelsApi")>()),
	listLabels: mocks.listLabels,
}));

vi.mock("../api/lessonsApi", () => ({
	LESSON_ENDPOINTS: { lessons: "/api/lessons" },
	listLessons: mocks.listLessons,
	getLesson: mocks.getLesson,
	setLessonStatus: mocks.setLessonStatus,
	retractOrgLesson: mocks.retractOrgLesson,
}));

const { default: App } = await import("../App");

// Every field ZLesson demands, with identifiers that satisfy its regexes:
// ULID is Crockford base32 with I, L, O and U excluded; project_key is 12 hex
// characters and author_key is 32.
const VITE = {
	id: "01KZ45MKAM734ZS7JK24D2DK0R",
	schema_version: 2 as const,
	claim: "Vite 5 drops a top-level await in a worker entry",
	rationale: "esbuild lowers it to a promise the worker runtime never awaits.",
	evidence: {
		artifact_ids: ["01KZ45MKAM734ZS7JK24D2DK1A"],
		session_ids: ["sess-1"],
		project_key: "4c1de90ab372",
		observed_at: "2026-08-20T10:00:00.000Z",
		resolution: "Moved the await inside the fetch handler.",
	},
	applies_to: {
		stack: ["vite"],
		scope: { kind: "versioned" as const, versions: { vite: "<6" } },
		file_patterns: ["src/worker.ts"],
		task_kinds: ["build"],
	},
	visibility: "private" as const,
	consensus: { judges: 3, agreed: 3, decided_at: "2026-08-21T10:00:00.000Z" },
	status: "active" as const,
	superseded_by: null,
	source: "local" as const,
	author_key: "9f2c41ba7d5e08c3b6a1f470d2e95c8b",
	promoted_at: "2026-08-22T10:00:00.000Z",
};

const D1 = {
	...VITE,
	id: "01KZ45MKAM734ZS7JK24D2DK0S",
	claim: "D1 caps bound parameters at 100 per statement",
	promoted_at: "2026-08-23T10:00:00.000Z",
};

// The old filter's next page, arriving after a newer filter has already
// replaced the list. It must never be seen on screen.
const STALE = {
	...VITE,
	id: "01KZ45MKAM734ZS7JK24D2DK0X",
	claim: "This page belongs to a query nobody is displaying anymore",
	promoted_at: "2026-08-24T10:00:00.000Z",
};

// A lesson that reaches the pool after the page has loaded, sorting above
// everything shown. Load more never returns it, because each page asks for
// rows older than the last one shown.
const FRESH = {
	...VITE,
	id: "01KZ45MKAM734ZS7JK24D2DK0W",
	claim: "This lesson arrived while the page was open",
	promoted_at: "2026-08-25T10:00:00.000Z",
};

function withPool(lessons: unknown[], extra: Record<string, unknown> = {}) {
	mocks.listLessons.mockResolvedValue({
		lessons,
		cursor: null,
		has_more: false,
		// The viewer owns the whole page unless a test says otherwise, which
		// is what every test written before the pool could return other
		// people's lessons assumes. Ownership is the subject of exactly one
		// describe block; everywhere else it is the uninteresting case, and
		// spelling it out per call would bury what those tests are about.
		owned_ids: (lessons as Array<{ id: string }>).map((entry) => entry.id),
		...extra,
	});
}

async function at(path: string) {
	const result = render(
		<MemoryRouter initialEntries={[path]}>
			<App />
		</MemoryRouter>,
	);
	await waitFor(() => expect(mocks.listLessons).toHaveBeenCalled());
	return result;
}

// The two places one lesson shows at once: its row in the list and the
// detail. Its status, stack and author appear in both. Asserting within
// each, rather than counting matches page-wide, holds when a fixture carries
// a second lesson that shares the value, and says which pane went wrong when
// one does.
const rowFor = (lesson: { claim: string }) =>
	within(screen.getByRole("navigation", { name: "Lessons" })).getByRole(
		"link",
		{ name: new RegExp(lesson.claim) },
	);
const detailPane = () =>
	document.querySelector(".lessons-detail") as HTMLElement;

// jsdom never changes visibility on its own. Shadowing the getter on the
// document instance, and deleting it after, leaves the prototype's alone.
function tabBecomes(state: "visible" | "hidden") {
	Object.defineProperty(document, "visibilityState", {
		configurable: true,
		get: () => state,
	});
	document.dispatchEvent(new Event("visibilitychange"));
}

// What an unconfigured getLesson() call resolves to. Individual tests
// override this with their own mockResolvedValue/mockRejectedValue; this
// exists so a call a test did NOT expect fails on a wrong heading instead of
// throwing `.then` of `undefined` into the error boundary and hiding what
// actually broke.
const UNEXPECTED_FETCH = {
	...VITE,
	id: "01KZ45MKAM734ZS7JK24D2DK0V",
	claim: "getLesson should not have been called for this test",
};

// The org every "org retract control" test below names, when one is needed at
// all - its identity does not vary case to case, so one constant stands in
// for every fixture and every assertion that reads it back off the button.
const ORG = { org_id: "org-1", org_name: "Acme" };

beforeEach(() => {
	mocks.listLessons.mockReset();
	mocks.getLesson.mockReset();
	mocks.getLesson.mockResolvedValue({ lesson: UNEXPECTED_FETCH, own: true });
	mocks.setLessonStatus.mockReset();
	mocks.retractOrgLesson.mockReset();
	mocks.listLabels.mockReset();
	mocks.listLabels.mockResolvedValue(new Map());
	// No projects, so no Project control: every test that is not about the
	// filter sees the page as it was before one existed.
	mocks.listProjects.mockReset();
	mocks.listProjects.mockResolvedValue({ projects: [] });
});

describe("the list pane", () => {
	it("renders inside the app shell", async () => {
		withPool([VITE]);
		await at("/lessons");
		expect(
			await screen.findByRole("navigation", { name: /sections/i }),
		).toBeDefined();
		await waitFor(() =>
			expect(
				screen
					.getByRole("link", { name: /lessons/i })
					.getAttribute("aria-current"),
			).toBe("page"),
		);
	});

	it("lists each lesson by its claim", async () => {
		withPool([VITE, D1]);
		await at("/lessons");
		expect(await screen.findByText(VITE.claim)).toBeDefined();
		expect(screen.getByText(D1.claim)).toBeDefined();
	});

	// One page, one request per load. The click-down-the-column claim is
	// covered separately, by "does not refetch the pool when clicking from
	// one lesson to another" below - this test only pins the count after the
	// initial load.
	it("fetches exactly one page", async () => {
		withPool([VITE, D1]);
		await at("/lessons");
		await screen.findByText(VITE.claim);
		expect(mocks.listLessons).toHaveBeenCalledTimes(1);
	});

	// An empty pool is the state at launch, so it says what to do about it and
	// links to the page where it can be done. A link, not a button - the
	// button in EmptyState is for Retry, and one that navigated would be a
	// control that looks like an action and is not.
	it("sends an empty pool to Machines", async () => {
		withPool([]);
		await at("/lessons");
		expect(
			await screen.findByRole("heading", { name: /nothing has synced yet/i }),
		).toBeDefined();
		expect(
			screen
				.getByRole("link", { name: /connect a machine/i })
				.getAttribute("href"),
		).toBe("/machines");
	});

	// Nothing to select, so no pane asking for a selection, and the panel takes
	// the width instead of sitting in a column beside a blank one.
	it("gives an empty pool one panel and no lesson to select", async () => {
		withPool([]);
		await at("/lessons");
		await screen.findByRole("heading", { name: /nothing has synced yet/i });
		expect(
			screen.getByText(/each shows up here with its rationale/i),
		).toBeDefined();
		expect(screen.queryByText(/select a lesson/i)).toBeNull();
		expect(
			document.querySelector(".lessons-layout")?.getAttribute("data-empty"),
		).toBe("true");
	});

	it("does not draw the status line twice when an empty state says it", async () => {
		withPool([]);
		await at("/lessons");
		await screen.findByRole("heading", { name: /nothing has synced yet/i });
		// Still in the document, for a screen reader; just not drawn.
		const region = screen.getByRole("status");
		expect(region.textContent).toBe("Nothing has synced yet");
		expect(region.style.position).toBe("absolute");
	});

	it("draws the status line when there are lessons to count", async () => {
		withPool([VITE]);
		await at("/lessons");
		await screen.findByText(VITE.claim);
		expect(screen.getByRole("status").style.position).toBe("");
		expect(
			document.querySelector(".lessons-layout")?.getAttribute("data-empty"),
		).toBeNull();
	});

	// The error state offers Retry and the empty state does not, because one
	// of them is worth trying again and the other is not.
	it("offers a retry when the pool cannot be read", async () => {
		mocks.listLessons.mockRejectedValueOnce(new Error("network is down"));
		await at("/lessons");
		expect(await screen.findByText(/network is down/i)).toBeDefined();

		withPool([VITE]);
		fireEvent.click(screen.getByRole("button", { name: /retry/i }));
		expect(await screen.findByText(VITE.claim)).toBeDefined();
	});
});

describe("the lead sentence", () => {
	const headline = () => screen.getByTestId("lessons-headline").textContent;
	const RETRACTED = {
		...D1,
		id: "01KZ45MKAM734ZS7JK24D2DK0T",
		claim: "A claim the pool has since retracted",
		status: "retracted" as const,
	};

	it("says what the pool holds, and that all of it is active", async () => {
		withPool([VITE, D1]);
		await at("/lessons");
		await screen.findByText(VITE.claim);
		expect(headline()).toBe("The pool holds 2 lessons, all active.");
	});

	it("counts the active ones when some are not", async () => {
		withPool([VITE, RETRACTED]);
		await at("/lessons");
		await screen.findByText(VITE.claim);
		expect(headline()).toBe("The pool holds 2 lessons, 1 active.");
	});

	// A cursor means the rows are the first pages and not the pool, so the
	// sentence must not claim a total.
	it("says loaded so far while more pages remain", async () => {
		withPool([VITE], { cursor: "Y3Vyc29yLTE=", has_more: true });
		await at("/lessons");
		await screen.findByText(VITE.claim);
		expect(headline()).toBe("The pool has 1 lesson loaded so far, all active.");
	});

	it("names the status filter instead of tallying it", async () => {
		withPool([VITE]);
		await at("/lessons");
		await screen.findByText(VITE.claim);

		withPool([RETRACTED]);
		fireEvent.change(screen.getByLabelText(/status/i), {
			target: { value: "retracted" },
		});
		await screen.findByText(RETRACTED.claim);
		expect(headline()).toBe("The pool holds 1 retracted lesson.");
	});

	// The empty states already speak, and a sentence about zero would repeat
	// them.
	it("is absent when the pool is empty", async () => {
		withPool([]);
		await at("/lessons");
		await screen.findByRole("heading", { name: /nothing has synced yet/i });
		expect(screen.queryByTestId("lessons-headline")).toBeNull();
	});
});

describe("org authorship", () => {
	it("names the author of an org lesson", async () => {
		withPool([VITE], { authors: { [VITE.id]: "Bob" } });
		await at("/lessons");
		expect(await screen.findByText("Bob")).toBeDefined();
	});

	// The server omits the key rather than inventing a label when a member
	// has no name set, and the row must not invent one either.
	it("renders no author line when the server names nobody", async () => {
		withPool([VITE], { authors: {} });
		await at("/lessons");
		await screen.findByText(VITE.claim);
		expect(screen.queryByTestId("lesson-author")).not.toBeInTheDocument();
	});
});

describe("the detail pane", () => {
	// The whole reason the list returns full bodies. If this ever issues a
	// request, the in-memory read has quietly stopped working and every click
	// down the column costs a round-trip again.
	it("renders from memory without fetching", async () => {
		withPool([VITE, D1]);
		await at(`/lessons/${D1.id}`);
		expect(
			await screen.findByRole("heading", { name: D1.claim }),
		).toBeDefined();
		expect(mocks.getLesson).not.toHaveBeenCalled();
	});

	it("leads with the claim, then the rationale and what it applies to", async () => {
		withPool([VITE, D1]);
		await at(`/lessons/${VITE.id}`);
		expect(
			await screen.findByRole("heading", { name: VITE.claim }),
		).toBeDefined();
		expect(screen.getByText(VITE.rationale)).toBeDefined();
		// The row's meta-line chip and the detail's Applies to panel both carry
		// the stack tag, so each pane is asked for its own.
		expect(within(rowFor(VITE)).getByText("vite")).toBeDefined();
		expect(within(detailPane()).getByText("vite")).toBeDefined();
		expect(screen.getByText(/3 of 3/)).toBeDefined();
		expect(screen.getByText(VITE.evidence.resolution)).toBeDefined();
	});

	it("says a private lesson had no jury rather than 0 of 0 agreed", async () => {
		const UNJUDGED = {
			...VITE,
			id: "01KZ45MKAM734ZS7JK24D2DK0Z",
			claim: "Keep the dev database seeded before e2e runs",
			consensus: {
				judges: 0,
				agreed: 0,
				decided_at: VITE.consensus.decided_at,
			},
		};
		withPool([UNJUDGED]);
		await at(`/lessons/${UNJUDGED.id}`);
		await screen.findByRole("heading", { name: UNJUDGED.claim });
		const pane = within(detailPane());
		expect(pane.getByText(/no jury/i)).toBeDefined();
		expect(pane.queryByText(/0 of 0/)).toBeNull();
	});

	it("renders a no_stack lesson with its topics and no Stack row", async () => {
		const NO_STACK = {
			...VITE,
			id: "01KZ45MKAM734ZS7JK24D2DK0Y",
			claim: "Retries need a jitter or they stampede",
			applies_to: {
				stack: [],
				scope: { kind: "no_stack" as const },
				file_patterns: [],
				task_kinds: [],
				topics: ["rate-limiting", "retries"],
			},
		};
		withPool([NO_STACK]);
		await at(`/lessons/${NO_STACK.id}`);
		await screen.findByRole("heading", { name: NO_STACK.claim });
		const pane = within(detailPane());
		expect(
			pane.getByText("Names no tool, so no version applies."),
		).toBeDefined();
		expect(pane.getByText("rate-limiting")).toBeDefined();
		expect(pane.getByText("retries")).toBeDefined();
		expect(pane.queryByText("Stack")).toBeNull();
	});

	// The author name reaches the detail pane through the same `authors` map
	// the row reads, carried on through LessonsContext rather than refetched -
	// the same split LessonDetail.tsx's `own` already makes for ownership.
	it("also names the author in the detail pane for a listed lesson", async () => {
		withPool([VITE, D1], { authors: { [VITE.id]: "Bob", [D1.id]: "Bob" } });
		await at(`/lessons/${VITE.id}`);
		await screen.findByRole("heading", { name: VITE.claim });

		// The detail pane is the subject here. The row's line is covered by
		// "names the author of an org lesson" in the org authorship block, and
		// is checked again so a regression says which pane lost the name.
		expect(within(detailPane()).getByText("Bob")).toBeDefined();
		expect(within(rowFor(VITE)).getByText("Bob")).toBeDefined();
	});

	// Same listed/fetched split authorName uses; seed former_authors with the
	// listed lesson's id. The server reports which lessons lost an author, but
	// the label is this client's wording, not the server's.
	it("says a lesson's author has left", async () => {
		withPool([VITE], { authors: {}, former_authors: [VITE.id] });
		await at(`/lessons/${VITE.id}`);
		await screen.findByRole("heading", { name: VITE.claim });
		expect(await screen.findByText(/former member/i)).toBeInTheDocument();
	});

	// authors empty, former_authors empty: neither a name nor the label -
	// this is the case the ablation in Step 8 of the brief has to fail.
	it("shows no attribution for a member who never set a name", async () => {
		withPool([VITE], { authors: {}, former_authors: [] });
		await at(`/lessons/${VITE.id}`);
		await screen.findByRole("heading", { name: VITE.claim });
		expect(screen.queryByText(/former member/i)).not.toBeInTheDocument();
	});

	// The one path `authors` cannot answer for - a lesson on no loaded page -
	// so only author_name on getLesson's own response can name it here.
	it("names the author of a lesson reached only by deep link", async () => {
		withPool([VITE]);
		mocks.getLesson.mockResolvedValue({
			lesson: D1,
			own: true,
			author_name: "Carol",
		});
		await at(`/lessons/${D1.id}`);

		expect(await screen.findByText("Carol")).toBeDefined();
	});

	// A pasted link to a lesson outside the loaded pages. This is the one case
	// memory cannot answer, and the only reason GET /api/lessons/:id exists.
	it("fetches a lesson the loaded page does not hold", async () => {
		withPool([VITE]);
		mocks.getLesson.mockResolvedValue({ lesson: D1, own: true });
		await at(`/lessons/${D1.id}`);
		expect(
			await screen.findByRole("heading", { name: D1.claim }),
		).toBeDefined();
		expect(mocks.getLesson).toHaveBeenCalledWith(D1.id);
	});

	// A deep link to an id nobody holds answers 404, and the pane says so
	// rather than sitting on a spinner forever.
	it("says so when the id resolves to nothing", async () => {
		withPool([VITE]);
		mocks.getLesson.mockRejectedValue(new Error("No such lesson"));
		await at("/lessons/01KZ45MKAM734ZS7JK24D2DK0T");
		expect(await screen.findByText(/no such lesson/i)).toBeDefined();
	});

	// Narrow shows one pane at a time, so the detail carries the only way back
	// to the list. The CSS hides it above the breakpoint, where the list is
	// already on screen.
	it("offers a way back to the list", async () => {
		withPool([VITE]);
		await at(`/lessons/${VITE.id}`);
		expect(
			(await screen.findByRole("link", { name: /all lessons/i })).getAttribute(
				"href",
			),
		).toBe("/lessons");
	});

	// The bug this guards: `lessons` is empty on the first render because the
	// pool has not loaded yet, and effects run child-first, so the detail asks
	// before the list has even started. Reading that emptiness as "not present"
	// fired a fallback fetch for every cold deep link to a lesson that was in
	// the pool all along.
	it("waits for the pool before deciding an id is absent", async () => {
		withPool([VITE]);
		await at(`/lessons/${VITE.id}`);
		expect(
			await screen.findByRole("heading", { name: VITE.claim }),
		).toBeDefined();
		expect(mocks.getLesson).not.toHaveBeenCalled();
	});

	// poolSettled is true even when the load failed, so a deep link still
	// resolves through GET /api/lessons/:id instead of hanging on a pool that
	// never arrived.
	it("still fetches a deep link when the pool itself failed to load", async () => {
		mocks.listLessons.mockRejectedValue(new Error("network is down"));
		mocks.getLesson.mockResolvedValue({ lesson: D1, own: true });
		await at(`/lessons/${D1.id}`);
		expect(
			await screen.findByRole("heading", { name: D1.claim }),
		).toBeDefined();
		expect(mocks.getLesson).toHaveBeenCalledWith(D1.id);
	});

	// LessonDetail is not remounted when :id changes - same route element, same
	// position - so a fetch error from an absent id survives into the next
	// lesson unless something clears it. At >=60rem the list is on screen
	// beside the error, so this is one click away from a stale shared link.
	it("drops a fetch error once a lesson is in memory", async () => {
		withPool([VITE]);
		mocks.getLesson.mockRejectedValue(new Error("No such lesson"));
		await at("/lessons/01KZ45MKAM734ZS7JK24D2DK0T");
		expect(await screen.findByText(/no such lesson/i)).toBeDefined();

		// A RegExp, not the bare claim: getByRole's `name` option has no
		// `exact: false` - the row link's accessible name is the claim plus
		// its status badge and date, and only a RegExp does a partial match.
		fireEvent.click(screen.getByRole("link", { name: new RegExp(VITE.claim) }));

		expect(
			await screen.findByRole("heading", { name: VITE.claim }),
		).toBeDefined();
		expect(screen.queryByText(/no such lesson/i)).toBeNull();
	});

	// The plan's central premise: the list returns full bodies so that
	// clicking down the column reads from memory instead of round-tripping.
	// Every other test here renders at a fixed path with `at()`, so this is
	// the only one that clicks between two lessons in a single mount - the
	// only way this claim could actually be checked.
	it("does not refetch the pool when clicking from one lesson to another", async () => {
		withPool([VITE, D1]);
		await at(`/lessons/${VITE.id}`);
		expect(
			await screen.findByRole("heading", { name: VITE.claim }),
		).toBeDefined();
		expect(mocks.listLessons).toHaveBeenCalledTimes(1);

		fireEvent.click(screen.getByRole("link", { name: new RegExp(D1.claim) }));

		expect(
			await screen.findByRole("heading", { name: D1.claim }),
		).toBeDefined();
		expect(mocks.listLessons).toHaveBeenCalledTimes(1);
		expect(mocks.getLesson).not.toHaveBeenCalled();
	});

	// The line under "What was observed": when, how many sessions, how many
	// artifacts. A commit-mined lesson has no session (ONL-108), and "0
	// sessions" would read as missing data rather than as how it was made.
	const observedLine = (resolution: string) =>
		screen.getByText(resolution).nextElementSibling?.textContent ?? "";

	it("counts the sessions behind a lesson", async () => {
		withPool([VITE]);
		await at(`/lessons/${VITE.id}`);
		await screen.findByRole("heading", { name: VITE.claim });
		expect(observedLine(VITE.evidence.resolution)).toMatch(
			/1 session · 1 artifact$/,
		);
	});

	it("says nothing about sessions for a lesson mined from a commit", async () => {
		const MINED = {
			...VITE,
			evidence: { ...VITE.evidence, session_ids: [] as string[] },
		};
		withPool([MINED]);
		await at(`/lessons/${MINED.id}`);
		await screen.findByRole("heading", { name: MINED.claim });
		const line = observedLine(MINED.evidence.resolution);
		expect(line).not.toMatch(/session/);
		expect(line).toMatch(/ · 1 artifact$/);
	});
});

describe("retract", () => {
	it("reflects the retraction in the detail and the row once the server agrees", async () => {
		withPool([VITE]);
		mocks.setLessonStatus.mockResolvedValue({ id: VITE.id, seq: 7 });
		await at(`/lessons/${VITE.id}`);

		fireEvent.click(await screen.findByRole("button", { name: /^retract$/i }));
		fireEvent.click(screen.getByRole("button", { name: /yes, retract/i }));

		await waitFor(() =>
			expect(mocks.setLessonStatus).toHaveBeenCalledWith(VITE.id, "retracted"),
		);
		// The row in the list and the heading in the detail both come from the
		// same patched lesson, so both must move.
		await waitFor(() => {
			expect(within(rowFor(VITE)).getByText("Retracted")).toBeDefined();
			expect(within(detailPane()).getByText("Retracted")).toBeDefined();
		});
		// `confirming` must not survive a success: the button that reappears
		// reads "Make active" now that the status flipped, and if the confirm
		// stayed armed it would already read "Yes, make active" - a one-click
		// undo of the retraction nobody asked to undo.
		expect(
			screen.queryByRole("button", { name: /yes, make active/i }),
		).toBeNull();
		expect(
			screen.getByRole("button", { name: /^make active$/i }),
		).toBeDefined();
	});

	// Nothing was marked retracted ahead of the server, so there is nothing to
	// roll back. A row that claimed a lesson was retracted while it was still
	// in force is worse than a slow button - the entire point of the action is
	// to stop trusting the claim.
	it("leaves the lesson untouched when the server refuses", async () => {
		withPool([VITE]);
		mocks.setLessonStatus.mockRejectedValue(new Error("Something went wrong"));
		await at(`/lessons/${VITE.id}`);

		fireEvent.click(await screen.findByRole("button", { name: /^retract$/i }));
		fireEvent.click(screen.getByRole("button", { name: /yes, retract/i }));

		expect(await screen.findByText(/something went wrong/i)).toBeDefined();
		expect(
			screen.queryByText("Retracted", { selector: ":not(option)" }),
		).toBeNull();
		expect(within(rowFor(VITE)).getByText("Active")).toBeDefined();
		expect(within(detailPane()).getByText("Active")).toBeDefined();
	});

	// The API went out of its way to distinguish contention from a real
	// failure - "nothing was written, so retry" is a guarantee no other error
	// here makes. Flattening it into one generic message would discard that
	// distinction at the last step.
	it("says a sequence contention is worth retrying, and offers the retry", async () => {
		const contention = new AuthApiError(
			503,
			"sequence_contention",
			"Could not assign a lesson sequence; nothing was written, so retry",
		);
		withPool([VITE]);
		mocks.setLessonStatus.mockRejectedValueOnce(contention);
		await at(`/lessons/${VITE.id}`);

		fireEvent.click(await screen.findByRole("button", { name: /^retract$/i }));
		fireEvent.click(screen.getByRole("button", { name: /yes, retract/i }));

		expect(await screen.findByText(/nothing was written/i)).toBeDefined();

		mocks.setLessonStatus.mockResolvedValue({ id: VITE.id, seq: 8 });
		fireEvent.click(screen.getByRole("button", { name: /try again/i }));
		await waitFor(() => {
			expect(within(rowFor(VITE)).getByText("Retracted")).toBeDefined();
			expect(within(detailPane()).getByText("Retracted")).toBeDefined();
		});
	});

	// A 400 is not worth retrying and must not offer a button that would fail
	// the same way twice.
	it("offers no retry for a failure that would repeat", async () => {
		const refused = new AuthApiError(
			400,
			"status_not_allowed",
			"A lesson may be retracted or made active again from here.",
		);
		withPool([VITE]);
		mocks.setLessonStatus.mockRejectedValue(refused);
		await at(`/lessons/${VITE.id}`);

		fireEvent.click(await screen.findByRole("button", { name: /^retract$/i }));
		fireEvent.click(screen.getByRole("button", { name: /yes, retract/i }));

		expect(
			await screen.findByText(/may be retracted or made active/i),
		).toBeDefined();
		expect(screen.queryByRole("button", { name: /try again/i })).toBeNull();
		// Not just the labeled retry: the primed destructive control itself
		// must not survive the failure either, or the page offers exactly the
		// one-click repeat it just said would fail again - only unlabeled.
		expect(screen.queryByRole("button", { name: /yes, retract/i })).toBeNull();
	});

	// A human may set retracted, and may set it back. Nothing else - and the
	// two buttons the UI renders are a convenience, not the enforcement.
	it("offers to restore a retracted lesson", async () => {
		withPool([{ ...VITE, status: "retracted" }]);
		mocks.setLessonStatus.mockResolvedValue({ id: VITE.id, seq: 9 });
		await at(`/lessons/${VITE.id}`);

		fireEvent.click(
			await screen.findByRole("button", { name: /make active/i }),
		);
		fireEvent.click(screen.getByRole("button", { name: /yes, make active/i }));

		await waitFor(() =>
			expect(mocks.setLessonStatus).toHaveBeenCalledWith(VITE.id, "active"),
		);
	});

	// refuted belongs to the counter-observation that produced it and
	// superseded must name a replacement, so neither is a control this page
	// gets to render.
	it("offers nothing for a status the browser may not assert", async () => {
		withPool([{ ...VITE, status: "refuted" }]);
		await at(`/lessons/${VITE.id}`);
		await screen.findByRole("heading", { name: VITE.claim });
		expect(screen.queryByRole("button", { name: /retract/i })).toBeNull();
		expect(screen.queryByRole("button", { name: /make active/i })).toBeNull();
	});

	// LessonDetail is reconciled in place when :id changes - same route
	// element, same position - so nothing here resets on its own unless
	// something clears it. Without that reset, a confirm armed on one lesson
	// stays armed under the next one the user opens, putting a live
	// "Yes, retract" over a claim nobody asked to retract.
	it("does not let an armed confirm follow the user to a different lesson", async () => {
		withPool([VITE, D1]);
		await at(`/lessons/${VITE.id}`);

		fireEvent.click(await screen.findByRole("button", { name: /^retract$/i }));
		expect(screen.getByRole("button", { name: /yes, retract/i })).toBeDefined();

		fireEvent.click(screen.getByRole("link", { name: new RegExp(D1.claim) }));
		await screen.findByRole("heading", { name: D1.claim });

		expect(screen.queryByRole("button", { name: /yes, retract/i })).toBeNull();
		expect(
			screen.queryByText(/stop trusting this lesson everywhere/i),
		).toBeNull();
		// No confirm is armed for D1, so there is nothing a stray click could
		// fire the PATCH from.
		expect(mocks.setLessonStatus).not.toHaveBeenCalled();
	});

	// Same root cause as the confirm above, for the error path: a failed
	// retract on one lesson must not leave its message, or its retry control,
	// attached to a lesson the user has since moved on to.
	it("does not let a failed retract's error follow the user to a different lesson", async () => {
		withPool([VITE, D1]);
		mocks.setLessonStatus.mockRejectedValueOnce(
			new Error("Something went wrong"),
		);
		await at(`/lessons/${VITE.id}`);

		fireEvent.click(await screen.findByRole("button", { name: /^retract$/i }));
		fireEvent.click(screen.getByRole("button", { name: /yes, retract/i }));
		expect(await screen.findByText(/something went wrong/i)).toBeDefined();

		fireEvent.click(screen.getByRole("link", { name: new RegExp(D1.claim) }));
		await screen.findByRole("heading", { name: D1.claim });

		expect(screen.queryByText(/something went wrong/i)).toBeNull();
		expect(screen.queryByRole("button", { name: /yes, retract/i })).toBeNull();
	});

	// The async twin of the confirm test above: here the request is still in
	// flight - not yet settled - when the user navigates away, so nothing can
	// clear it on navigation because there is nothing to clear yet. The write
	// has to be refused when it lands instead.
	it("does not let a request in flight for one lesson write into the page for another once it settles", async () => {
		withPool([VITE, D1]);
		let reject: (error: unknown) => void = () => {};
		mocks.setLessonStatus.mockImplementationOnce(
			() =>
				new Promise((_, rej) => {
					reject = rej;
				}),
		);
		await at(`/lessons/${VITE.id}`);

		fireEvent.click(await screen.findByRole("button", { name: /^retract$/i }));
		fireEvent.click(screen.getByRole("button", { name: /yes, retract/i }));

		// Navigate to a different lesson while VITE's request is still
		// outstanding.
		fireEvent.click(screen.getByRole("link", { name: new RegExp(D1.claim) }));
		await screen.findByRole("heading", { name: D1.claim });

		// The request settles only now, after the user has moved on. Without
		// the guard this would paint VITE's error onto the page now showing D1.
		// D1's pending state is keyed to D1, so it is not at stake here; the
		// test below covers the other write the settlement is gated from.
		await act(async () => {
			reject(new Error("Something went wrong"));
		});

		expect(screen.queryByText(/something went wrong/i)).toBeNull();
	});

	// The other gated write in `transition`'s finally: a settlement bumps
	// settleCount, which disarms the confirm on screen. One that lands for a
	// lesson the user has left must not disarm the confirm they have since
	// armed on the lesson they are looking at.
	it("does not let a request settling for one lesson disarm a confirm armed on another", async () => {
		withPool([VITE, D1]);
		let resolve: (value: unknown) => void = () => {};
		mocks.setLessonStatus.mockImplementationOnce(
			() =>
				new Promise((res) => {
					resolve = res;
				}),
		);
		await at(`/lessons/${VITE.id}`);

		fireEvent.click(await screen.findByRole("button", { name: /^retract$/i }));
		fireEvent.click(screen.getByRole("button", { name: /yes, retract/i }));

		fireEvent.click(screen.getByRole("link", { name: new RegExp(D1.claim) }));
		await screen.findByRole("heading", { name: D1.claim });
		fireEvent.click(screen.getByRole("button", { name: /^retract$/i }));
		expect(screen.getByRole("button", { name: /yes, retract/i })).toBeDefined();

		await act(async () => {
			resolve({ id: VITE.id, seq: 7 });
		});

		expect(screen.getByRole("button", { name: /yes, retract/i })).toBeDefined();
	});

	// The reset that clears a stale error on navigation also cleared "this
	// request is in flight". Leaving and coming back inside one round-trip
	// re-enabled the control, so a second PATCH could start on a lesson that
	// already had one outstanding (ONL-73).
	it("does not start a second transition on a lesson whose first is still in flight", async () => {
		withPool([VITE, D1]);
		mocks.setLessonStatus.mockImplementation(() => new Promise(() => {}));
		await at(`/lessons/${VITE.id}`);

		fireEvent.click(await screen.findByRole("button", { name: /^retract$/i }));
		fireEvent.click(screen.getByRole("button", { name: /yes, retract/i }));
		await waitFor(() => expect(mocks.setLessonStatus).toHaveBeenCalledTimes(1));

		fireEvent.click(screen.getByRole("link", { name: new RegExp(D1.claim) }));
		await screen.findByRole("heading", { name: D1.claim });
		fireEvent.click(screen.getByRole("link", { name: new RegExp(VITE.claim) }));
		await screen.findByRole("heading", { name: VITE.claim });

		// Still in flight, so still busy, and pressing it again sends nothing.
		const retract = screen.getByRole("button", { name: /^retract$/i });
		expect(retract.getAttribute("aria-disabled")).toBe("true");
		fireEvent.click(retract);
		const confirm = screen.queryByRole("button", { name: /yes, retract/i });
		if (confirm) fireEvent.click(confirm);
		expect(mocks.setLessonStatus).toHaveBeenCalledTimes(1);
	});

	// Different lessons are independent: one outstanding request must not
	// lock the control on every other lesson.
	it("still lets another lesson change while one lesson's request is in flight", async () => {
		withPool([VITE, D1]);
		mocks.setLessonStatus.mockImplementation(() => new Promise(() => {}));
		await at(`/lessons/${VITE.id}`);

		fireEvent.click(await screen.findByRole("button", { name: /^retract$/i }));
		fireEvent.click(screen.getByRole("button", { name: /yes, retract/i }));

		fireEvent.click(screen.getByRole("link", { name: new RegExp(D1.claim) }));
		await screen.findByRole("heading", { name: D1.claim });
		fireEvent.click(screen.getByRole("button", { name: /^retract$/i }));
		fireEvent.click(screen.getByRole("button", { name: /yes, retract/i }));

		await waitFor(() =>
			expect(mocks.setLessonStatus).toHaveBeenCalledWith(D1.id, "retracted"),
		);
	});
});

describe("the status filter", () => {
	it("asks the server rather than filtering what it already has", async () => {
		withPool([VITE, D1]);
		await at("/lessons");
		await screen.findByText(VITE.claim);

		withPool([]);
		fireEvent.change(screen.getByLabelText(/status/i), {
			target: { value: "retracted" },
		});

		// Server-side, because a client-side filter would filter ONE loaded
		// page and call it the pool - wrong the moment a second page exists.
		await waitFor(() =>
			expect(mocks.listLessons).toHaveBeenLastCalledWith({
				statuses: ["retracted"],
			}),
		);
	});

	// The row that matters. An empty filter result saying "connect a machine"
	// would be a lie told to someone whose pool is full.
	it("says something different when a filter matches nothing", async () => {
		withPool([VITE]);
		await at("/lessons");
		await screen.findByText(VITE.claim);

		withPool([]);
		fireEvent.change(screen.getByLabelText(/status/i), {
			target: { value: "retracted" },
		});

		expect(
			await screen.findByRole("heading", { name: /no retracted lessons/i }),
		).toBeDefined();
		expect(screen.queryByText(/nothing has synced yet/i)).toBeNull();
		expect(
			screen.queryByRole("link", { name: /connect a machine/i }),
		).toBeNull();
	});

	it("still says the pool is empty when no filter is set", async () => {
		withPool([]);
		await at("/lessons");
		expect(
			await screen.findByRole("heading", { name: /nothing has synced yet/i }),
		).toBeDefined();
		expect(screen.queryByText(/no retracted lessons/i)).toBeNull();
	});
});

describe("concurrent filter changes", () => {
	// The bug this guards: `load` had no way to tell which of several
	// in-flight requests was the newest, so whichever SETTLED last won,
	// rather than whichever was ASKED last - leaving the select reading one
	// status while the list showed rows for a different one.
	it("keeps the list in step with the last filter asked, not the last one to answer", async () => {
		withPool([VITE, D1]);
		await at("/lessons");
		await screen.findByText(VITE.claim);

		let resolveFirst: (value: unknown) => void = () => {};
		mocks.listLessons.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					resolveFirst = resolve;
				}),
		);
		fireEvent.change(screen.getByLabelText(/status/i), {
			target: { value: "active" },
		});

		withPool([D1]);
		fireEvent.change(screen.getByLabelText(/status/i), {
			target: { value: "retracted" },
		});
		await screen.findByText(D1.claim);

		// The stale "active" request answers now, after "retracted" already
		// rendered. Its result must lose regardless of arriving last.
		await act(async () => {
			resolveFirst({ lessons: [VITE], cursor: null, has_more: false });
		});

		expect(screen.queryByText(VITE.claim)).toBeNull();
		expect(screen.getByText(D1.claim)).toBeDefined();
	});

	// The rejection twin: a stale failure must not blank a list a newer
	// request already filled, or show an error nothing is waiting on anymore.
	it("does not let a stale rejection blank a list a newer request already filled", async () => {
		withPool([VITE, D1]);
		await at("/lessons");
		await screen.findByText(VITE.claim);

		let rejectFirst: (error: unknown) => void = () => {};
		mocks.listLessons.mockImplementationOnce(
			() =>
				new Promise((_, reject) => {
					rejectFirst = reject;
				}),
		);
		fireEvent.change(screen.getByLabelText(/status/i), {
			target: { value: "active" },
		});

		withPool([D1]);
		fireEvent.change(screen.getByLabelText(/status/i), {
			target: { value: "retracted" },
		});
		await screen.findByText(D1.claim);

		await act(async () => {
			rejectFirst(new Error("network is down"));
		});

		expect(screen.getByText(D1.claim)).toBeDefined();
		expect(screen.queryByText(/network is down/i)).toBeNull();
		expect(
			screen.queryByRole("heading", { name: /could not load the pool/i }),
		).toBeNull();
	});

	// The narrower bug inside `finally`: guarding `lessons` is not enough,
	// because a stale settle's `finally` still runs. Unguarded, it would mark
	// the pool settled while the newest request is still in flight and
	// `lessons` is still empty - and the detail pane would read that as
	// "asked and absent" and fetch a lesson that is about to arrive in the
	// response already on its way.
	it("does not mark the pool settled from a stale request while the newest is still in flight", async () => {
		let resolveFirst: (value: unknown) => void = () => {};
		mocks.listLessons.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					resolveFirst = resolve;
				}),
		);
		// Never settles for the rest of the test - the newest request has to
		// stay in flight for the precondition this guards against to hold.
		mocks.listLessons.mockImplementationOnce(() => new Promise(() => {}));

		render(
			<MemoryRouter initialEntries={[`/lessons/${D1.id}`]}>
				<App />
			</MemoryRouter>,
		);
		await waitFor(() => expect(mocks.listLessons).toHaveBeenCalledTimes(1));

		fireEvent.change(screen.getByLabelText(/status/i), {
			target: { value: "retracted" },
		});
		await waitFor(() => expect(mocks.listLessons).toHaveBeenCalledTimes(2));

		await act(async () => {
			resolveFirst({ lessons: [], cursor: null, has_more: false });
		});

		expect(mocks.getLesson).not.toHaveBeenCalled();
	});
});

describe("a failed filter refetch does not disturb the open lesson", () => {
	// The hazard the filter creates: load()'s catch sets lessons back to null,
	// which used to only happen on the very first load, when nothing was on
	// screen to lose. A filter change reaches it while a lesson is open -
	// `listed` goes null, poolSettled stays true, and without a fix the detail
	// pane would blank a lesson the user is reading and re-fetch one it
	// already had. The list query failing says nothing about the lesson on
	// screen.
	it("keeps showing the open lesson when the list vanishes under it", async () => {
		withPool([VITE, D1]);
		await at(`/lessons/${VITE.id}`);
		await screen.findByRole("heading", { name: VITE.claim });

		mocks.listLessons.mockRejectedValueOnce(new Error("network is down"));
		fireEvent.change(screen.getByLabelText(/status/i), {
			target: { value: "retracted" },
		});

		await waitFor(() => expect(mocks.listLessons).toHaveBeenCalledTimes(2));
		expect(
			await screen.findByRole("heading", { name: VITE.claim }),
		).toBeDefined();
		expect(mocks.getLesson).not.toHaveBeenCalled();
	});
});

describe("paging past the first page", () => {
	it("appends the next page without discarding the first", async () => {
		withPool([VITE], { cursor: "Y3Vyc29yLTE=", has_more: true });
		await at("/lessons");
		await screen.findByText(VITE.claim);

		mocks.listLessons.mockResolvedValue({
			lessons: [D1],
			cursor: null,
			has_more: false,
			owned_ids: [D1.id],
		});
		fireEvent.click(screen.getByRole("button", { name: /load more/i }));

		// The cursor the FIRST page returned, echoed back untouched. Sending
		// anything else - or nothing - restarts from the top and loops.
		await waitFor(() =>
			expect(mocks.listLessons).toHaveBeenLastCalledWith({
				cursor: "Y3Vyc29yLTE=",
			}),
		);
		expect(await screen.findByText(D1.claim)).toBeDefined();
		expect(screen.getByText(VITE.claim)).toBeDefined();
	});

	it("stops offering more once the server says there is none", async () => {
		withPool([VITE], { cursor: null, has_more: false });
		await at("/lessons");
		await screen.findByText(VITE.claim);
		expect(screen.queryByRole("button", { name: /load more/i })).toBeNull();
	});

	// Retiring the button unmounts the element the person just pressed, and a
	// keyboard user is left on <body> with nothing said. The pool shares this
	// control with the activity feed, so it shares the answer: a message where
	// the button was, and focus moved onto it.
	//
	// The message is NOT a second live region, unlike the summary above it.
	// That region already announces the new count when this page appends, and
	// a `role="status"` here would make one press speak three times - the
	// count, the region's own arrival, and the focus move. Focus carries the
	// announcement on its own.
	it("moves focus to a message saying so when the last page retires the button", async () => {
		withPool([VITE], { cursor: "Y3Vyc29yLTE=", has_more: true });
		await at("/lessons");
		await screen.findByText(VITE.claim);

		mocks.listLessons.mockResolvedValue({
			lessons: [D1],
			cursor: null,
			has_more: false,
			owned_ids: [D1.id],
		});
		fireEvent.click(screen.getByRole("button", { name: /load more/i }));
		await screen.findByText(D1.claim);

		expect(document.activeElement?.textContent).toBe("That's the whole pool.");
	});

	// The pool's own hazard, and the reason the message cannot key on the
	// cursor alone. `load()` clears the cursor SYNCHRONOUSLY when the filter
	// changes, so "no cursor" arrives here for a reason that has nothing to do
	// with reaching the end - and the reader, mid-refetch, would be told the
	// pool was exhausted and have their focus taken to hear it.
	it("does not call the pool exhausted when a filter change clears the cursor", async () => {
		withPool([VITE], { cursor: "Y3Vyc29yLTE=", has_more: true });
		await at("/lessons");
		await screen.findByText(VITE.claim);
		expect(screen.getByRole("button", { name: /load more/i })).toBeDefined();

		let resolveRefetch: (value: unknown) => void = () => {};
		mocks.listLessons.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					resolveRefetch = resolve;
				}),
		);
		fireEvent.change(screen.getByLabelText(/status/i), {
			target: { value: "retracted" },
		});

		await waitFor(() =>
			expect(screen.queryByRole("button", { name: /load more/i })).toBeNull(),
		);
		expect(screen.queryByText(/whole pool/i)).toBeNull();

		await act(async () => {
			resolveRefetch({ lessons: [], cursor: null, has_more: false });
		});
	});

	// Changing the filter is a different query, so its first page must start
	// from no cursor. Carrying the old one over would page through a boundary
	// the new filter never established.
	//
	// Asserting only the refetch payload here would pass even if the OLD
	// cursor were never cleared at all - load() has no cursor parameter to
	// send regardless. What actually pins the constraint is the button: it
	// must be gone WHILE the new filter's first page is still in flight, not
	// merely once that page eventually answers with none of its own.
	it("starts over when the filter changes", async () => {
		withPool([VITE], { cursor: "Y3Vyc29yLTE=", has_more: true });
		await at("/lessons");
		await screen.findByText(VITE.claim);
		expect(screen.getByRole("button", { name: /load more/i })).toBeDefined();

		let resolveRefetch: (value: unknown) => void = () => {};
		mocks.listLessons.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					resolveRefetch = resolve;
				}),
		);
		fireEvent.change(screen.getByLabelText(/status/i), {
			target: { value: "retracted" },
		});

		await waitFor(() =>
			expect(mocks.listLessons).toHaveBeenLastCalledWith({
				statuses: ["retracted"],
			}),
		);
		// The OLD cursor must be gone the moment the new query started, not
		// once this response lands - a click here would otherwise send the
		// NEW filter paired with a cursor minted under the OLD one.
		expect(screen.queryByRole("button", { name: /load more/i })).toBeNull();

		await act(async () => {
			resolveRefetch({ lessons: [], cursor: null, has_more: false });
		});
	});

	// loadMore's cursor is meaningless without the filter it was minted
	// under - a boundary the SERVER computed within one status's ordering.
	// Sending the cursor alone would ask the server to keep paging through
	// whichever status the boundary actually belongs to, silently ignoring
	// the one currently selected.
	it("carries the active filter along with the cursor when paging", async () => {
		withPool([VITE], { cursor: "Y3Vyc29yLTE=", has_more: true });
		await at("/lessons");
		await screen.findByText(VITE.claim);

		withPool([D1], { cursor: "Y3Vyc29yLTI=", has_more: true });
		fireEvent.change(screen.getByLabelText(/status/i), {
			target: { value: "active" },
		});
		await screen.findByText(D1.claim);

		mocks.listLessons.mockResolvedValue({
			lessons: [VITE],
			cursor: null,
			has_more: false,
			owned_ids: [VITE.id],
		});
		fireEvent.click(screen.getByRole("button", { name: /load more/i }));

		await waitFor(() =>
			expect(mocks.listLessons).toHaveBeenLastCalledWith({
				statuses: ["active"],
				cursor: "Y3Vyc29yLTI=",
			}),
		);
	});

	// The hazard `load()`'s requestSeq guard does not cover: loadMore closes
	// over the filter and cursor of the query it started under. If the filter
	// changes while that request is still in flight, load() replaces `lessons`
	// for the new filter - and loadMore's response, when it lands, must not
	// then append the OLD filter's next page onto the NEW filter's list.
	it("discards a load-more page that lands after the filter has moved on", async () => {
		withPool([VITE], { cursor: "Y3Vyc29yLTE=", has_more: true });
		await at("/lessons");
		await screen.findByText(VITE.claim);

		let resolveLoadMore: (value: unknown) => void = () => {};
		mocks.listLessons.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					resolveLoadMore = resolve;
				}),
		);
		fireEvent.click(screen.getByRole("button", { name: /load more/i }));
		await waitFor(() => expect(mocks.listLessons).toHaveBeenCalledTimes(2));

		withPool([D1]);
		fireEvent.change(screen.getByLabelText(/status/i), {
			target: { value: "retracted" },
		});
		await screen.findByText(D1.claim);
		// The new filter's own page says there is nothing more to load - if the
		// stale response below is wrongly applied, this button would reappear.
		expect(screen.queryByRole("button", { name: /load more/i })).toBeNull();

		// The old filter's next page, arriving late. `has_more: true` here so an
		// unguarded write would surface a fresh "Load more" button too.
		await act(async () => {
			resolveLoadMore({
				lessons: [STALE],
				cursor: "Y3Vyc29yLTI=",
				has_more: true,
			});
		});

		expect(screen.queryByText(STALE.claim)).toBeNull();
		expect(screen.getByText(D1.claim)).toBeDefined();
		expect(screen.queryByText(VITE.claim)).toBeNull();
		expect(screen.queryByRole("button", { name: /load more/i })).toBeNull();
		expect(screen.queryByRole("alert")).toBeNull();
	});

	// The rejection twin of the test above. A superseded loadMore does not
	// only risk appending a stale page - it can also fail, and that failure
	// must not raise an alert about "more lessons" over a list the failed
	// request has nothing to do with anymore.
	it("discards a load-more rejection that lands after the filter has moved on", async () => {
		withPool([VITE], { cursor: "Y3Vyc29yLTE=", has_more: true });
		await at("/lessons");
		await screen.findByText(VITE.claim);

		let rejectLoadMore: (error: unknown) => void = () => {};
		mocks.listLessons.mockImplementationOnce(
			() =>
				new Promise((_, reject) => {
					rejectLoadMore = reject;
				}),
		);
		fireEvent.click(screen.getByRole("button", { name: /load more/i }));
		await waitFor(() => expect(mocks.listLessons).toHaveBeenCalledTimes(2));

		withPool([D1]);
		fireEvent.change(screen.getByLabelText(/status/i), {
			target: { value: "retracted" },
		});
		await screen.findByText(D1.claim);

		await act(async () => {
			rejectLoadMore(new Error("network is down"));
		});

		expect(screen.queryByRole("alert")).toBeNull();
		expect(screen.getByText(D1.claim)).toBeDefined();
	});

	// The happy-path twin of every "discards a stale ..." test above: those
	// all assert the alert's ABSENCE, which proves nothing about whether it
	// can appear at all - they would still pass if the alert-rendering block
	// were deleted outright. This is the one test where the failing request
	// is the CURRENT one, not a superseded one, so the alert is expected.
	it("renders the alert when the current load-more request fails", async () => {
		withPool([VITE], { cursor: "Y3Vyc29yLTE=", has_more: true });
		await at("/lessons");
		await screen.findByText(VITE.claim);

		mocks.listLessons.mockRejectedValueOnce(new Error("network is down"));
		fireEvent.click(screen.getByRole("button", { name: /load more/i }));

		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toMatch(/network is down/i);
	});

	// The bug: `loadingMore` was written only inside loadMore itself, so
	// load()'s synchronous prefix - which clears `loadError`, `moreError` and
	// `cursor` the instant a new query starts - left it untouched. A filter
	// change made while a loadMore was outstanding would remount "Load more"
	// already reading "Loading..." and disabled, for a request nobody
	// watching it had started, until the stale request eventually settled.
	it("does not leave the button stuck loading after a filter change supersedes an outstanding loadMore", async () => {
		withPool([VITE], { cursor: "Y3Vyc29yLTE=", has_more: true });
		await at("/lessons");
		await screen.findByText(VITE.claim);

		// Never settles during this test - the stale loadMore must not decide
		// what the button shows once the new filter's own page lands.
		mocks.listLessons.mockImplementationOnce(() => new Promise(() => {}));
		fireEvent.click(screen.getByRole("button", { name: /load more/i }));
		expect(screen.getByRole("button", { name: /loading/i })).toBeDefined();

		// The new filter's own page says there is more too, so the button
		// should remount live - not stuck on a request nobody started under
		// this filter.
		withPool([D1], { cursor: "Y3Vyc29yLTI=", has_more: true });
		fireEvent.change(screen.getByLabelText(/status/i), {
			target: { value: "retracted" },
		});
		await screen.findByText(D1.claim);

		const button = screen.getByRole("button", { name: /load more/i });
		expect(button).toBeDefined();
		expect((button as HTMLButtonElement).disabled).toBe(false);
	});

	// The hazard closing the fix above reopens: once loadingMore clears on
	// filter change, a SECOND loadMore can start under the new filter while
	// the first, superseded one is still out there settling late. Its
	// `finally` must not clear the second one's loading state when it does.
	it("does not let a stale loadMore's finally clear a newer loadMore still in flight", async () => {
		withPool([VITE], { cursor: "Y3Vyc29yLTE=", has_more: true });
		await at("/lessons");
		await screen.findByText(VITE.claim);

		let resolveStale: (value: unknown) => void = () => {};
		mocks.listLessons.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					resolveStale = resolve;
				}),
		);
		fireEvent.click(screen.getByRole("button", { name: /load more/i }));

		withPool([D1], { cursor: "Y3Vyc29yLTI=", has_more: true });
		fireEvent.change(screen.getByLabelText(/status/i), {
			target: { value: "retracted" },
		});
		await screen.findByText(D1.claim);

		// A second loadMore, started under the new filter, still outstanding.
		mocks.listLessons.mockImplementationOnce(() => new Promise(() => {}));
		fireEvent.click(screen.getByRole("button", { name: /load more/i }));
		expect(screen.getByRole("button", { name: /loading/i })).toBeDefined();

		// The stale request settles now, after the second one has already
		// started, and must not clear the second one's loading state.
		await act(async () => {
			resolveStale({
				lessons: [STALE],
				cursor: "Y3Vyc29yLTE=",
				has_more: true,
			});
		});

		expect(screen.getByRole("button", { name: /loading/i })).toBeDefined();
	});

	// Two presses inside one frame, before either has rendered. A guard that
	// reads committed state sees "not loading" both times and appends the same
	// cursor's page twice (ONL-73).
	it("starts one request for a double-click on Load more", async () => {
		withPool([VITE], { cursor: "Y3Vyc29yLTE=", has_more: true });
		await at("/lessons");
		await screen.findByText(VITE.claim);

		mocks.listLessons.mockClear();
		mocks.listLessons.mockImplementation(() => new Promise(() => {}));
		const button = screen.getByRole("button", { name: /load more/i });
		act(() => {
			button.click();
			button.click();
		});

		expect(mocks.listLessons).toHaveBeenCalledTimes(1);
	});

	// setAuthors merges a loaded-more page into what is already on screen, the
	// same way setLessons does just above it - replacing instead would drop a
	// first-page author's name off the (still-rendered) first-page row the
	// instant "Load more" resolves, which is the worst outcome this feature
	// has: one person's name on another person's lesson becomes one person's
	// name MISSING, but a silent regression either way. The merge was
	// untested until now.
	it("keeps a first page's author after loading a second page", async () => {
		withPool([VITE], {
			cursor: "Y3Vyc29yLTE=",
			has_more: true,
			authors: { [VITE.id]: "Ada" },
		});
		await at("/lessons");
		await screen.findByText(VITE.claim);
		expect(await screen.findByText("Ada")).toBeDefined();

		withPool([D1], {
			cursor: null,
			has_more: false,
			authors: { [D1.id]: "Bob" },
		});
		fireEvent.click(screen.getByRole("button", { name: /load more/i }));
		await screen.findByText(D1.claim);

		// Both must still be on screen - the second page's response names only
		// Bob, so Ada surviving is evidence of a merge, not a coincidence.
		expect(screen.getByText("Ada")).toBeDefined();
		expect(screen.getByText("Bob")).toBeDefined();
	});

	// setOwnedIds, just above setAuthors in loadMore, merges the same way and
	// was equally untested. Same shape as the author test above: the second
	// page's owned_ids names only D1, so VITE still offering its control is
	// evidence the first page's ownership survived the merge.
	it("keeps a first page's lesson owned after loading a second page", async () => {
		withPool([VITE], {
			cursor: "Y3Vyc29yLTE=",
			has_more: true,
			owned_ids: [VITE.id],
		});
		await at("/lessons");
		await screen.findByText(VITE.claim);

		withPool([D1], { cursor: null, has_more: false, owned_ids: [] });
		fireEvent.click(screen.getByRole("button", { name: /load more/i }));
		await screen.findByText(D1.claim);

		fireEvent.click(screen.getByRole("link", { name: new RegExp(VITE.claim) }));
		expect(
			await screen.findByRole("button", { name: /^retract$/i }),
		).toBeDefined();
	});
});

// The org retract control (below, in "org retract control") now renders off
// this map, but only one lesson's entry at a time - so no render test ever
// looks at the whole thing, and none would notice if `setRetractableIn`
// regressed from a merge to a plain replace. This probe is what still can: it
// reads LessonsContext straight off the Outlet and proves the shape across a
// `loadMore` page boundary, without adding a second copy of App's route table.
function RetractableProbe() {
	const { retractableIn } = useOutletContext<LessonsContext>();
	return (
		<pre data-testid="retractable-in">{JSON.stringify(retractableIn)}</pre>
	);
}

function renderLessonsPageAt(path: string) {
	return render(
		<MemoryRouter initialEntries={[path]}>
			<Routes>
				<Route path="/lessons" element={<LessonsPage />}>
					<Route path=":id" element={<RetractableProbe />} />
				</Route>
			</Routes>
		</MemoryRouter>,
	);
}

// The layout used to decide which pane to show by matching "/lessons/:id"
// itself, a second copy of App's child path. Renaming that path left the
// layout on its placeholder while the router had matched the child, and the
// narrow layout hid the detail pane entirely (ONL-75).
describe("the two-pane layout", () => {
	it("shows the detail pane for whatever path the child route uses", async () => {
		withPool([VITE]);
		render(
			<MemoryRouter initialEntries={[`/lessons/read/${VITE.id}`]}>
				<Routes>
					<Route path="/lessons" element={<LessonsPage />}>
						<Route path="read/:id" element={<p>the child</p>} />
					</Route>
				</Routes>
			</MemoryRouter>,
		);

		expect(await screen.findByText("the child")).toBeDefined();
		expect(
			document.querySelector(".lessons-layout")?.getAttribute("data-pane"),
		).toBe("detail");
	});
});

// ZAppliesTo puts no uniqueness rule on these lists, so a contract-valid
// lesson can name a stack twice. Keyed by value, the two chips collided.
describe("a lesson that repeats a stack", () => {
	it("renders each chip without a key collision", async () => {
		const repeated = {
			...VITE,
			applies_to: { ...VITE.applies_to, stack: ["vite", "vite"] },
		};
		withPool([repeated]);
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			await at(`/lessons/${VITE.id}`);
			await screen.findByRole("heading", { name: VITE.claim });
			expect(
				errors.mock.calls.some((call) => String(call[0]).includes("same key")),
			).toBe(false);
		} finally {
			errors.mockRestore();
		}
	});
});

describe("org retract authority", () => {
	// setRetractableIn merges a loaded-more page into what is already on
	// screen, the same way setAuthors does just above it in LessonsPage - and
	// for the same stakes raised there, pointed at a worse outcome: replacing
	// instead of merging would drop a first-page org's authority the instant
	// "Load more" resolves, or - if a later page reused an id carelessly -
	// attach one org's authority to a DIFFERENT lesson. The merge was
	// untested until now.
	it("keeps a first page's retractable org after loading a second page", async () => {
		withPool([VITE], {
			cursor: "Y3Vyc29yLTE=",
			has_more: true,
			retractable_in: { [VITE.id]: { org_id: "org-1", org_name: "Acme" } },
		});
		renderLessonsPageAt(`/lessons/${VITE.id}`);
		await waitFor(() =>
			expect(screen.getByTestId("retractable-in")).toHaveTextContent(VITE.id),
		);

		// The second page names only D1's org - Ada's first-page entry
		// surviving below is evidence of a merge, not a coincidence.
		withPool([D1], {
			cursor: null,
			has_more: false,
			retractable_in: { [D1.id]: { org_id: "org-2", org_name: "Beta" } },
		});
		fireEvent.click(screen.getByRole("button", { name: /load more/i }));
		await waitFor(() =>
			expect(screen.getByTestId("retractable-in")).toHaveTextContent(D1.id),
		);

		const parsed = JSON.parse(
			screen.getByTestId("retractable-in").textContent ?? "{}",
		);
		expect(parsed).toEqual({
			[VITE.id]: { org_id: "org-1", org_name: "Acme" },
			[D1.id]: { org_id: "org-2", org_name: "Beta" },
		});
	});
});

describe("org retract control", () => {
	it("lets an org owner retract a teammate's org lesson, naming the org", async () => {
		withPool([VITE], {
			owned_ids: [],
			retractable_in: { [VITE.id]: ORG },
		});
		await at(`/lessons/${VITE.id}`);
		await screen.findByRole("heading", { name: VITE.claim });

		expect(
			await screen.findByRole("button", {
				name: `Retract for ${ORG.org_name}`,
			}),
		).toBeDefined();
	});

	// The fixture's lesson is still readable - only retractable_in is empty -
	// so a control rendering here would mean nothing distinguishes a member
	// from an owner at all, rather than the gate working. Without the lesson
	// staying readable this would pass for the wrong reason: nothing rendered
	// at all.
	it("offers no control to a member who may read the lesson but not retract it at org level", async () => {
		withPool([VITE], { owned_ids: [], retractable_in: {} });
		await at(`/lessons/${VITE.id}`);
		await screen.findByRole("heading", { name: VITE.claim });

		expect(screen.queryByRole("button", { name: /retract for/i })).toBeNull();
		expect(screen.queryByRole("button", { name: /^retract$/i })).toBeNull();
	});

	// retractable_in is populated here even though the viewer owns the
	// lesson - something the server would not actually send, since D6 gates
	// it on the viewer NOT being the author. It is set anyway so this proves
	// the component's own `!own` gate, rather than relying on the server
	// never sending both facts at once.
	it("shows the author's own control, not the org one, on the reader's own org lesson", async () => {
		withPool([VITE], {
			owned_ids: [VITE.id],
			retractable_in: { [VITE.id]: ORG },
		});
		await at(`/lessons/${VITE.id}`);

		expect(
			await screen.findByRole("button", { name: /^retract$/i }),
		).toBeDefined();
		expect(screen.queryByRole("button", { name: /retract for/i })).toBeNull();
	});

	it("patches the row to retracted after a successful org retract, without a refetch", async () => {
		withPool([VITE], {
			owned_ids: [],
			retractable_in: { [VITE.id]: ORG },
		});
		mocks.retractOrgLesson.mockResolvedValue({
			id: VITE.id,
			seq: 7,
			status: "retracted",
		});
		await at(`/lessons/${VITE.id}`);

		fireEvent.click(
			await screen.findByRole("button", {
				name: `Retract for ${ORG.org_name}`,
			}),
		);
		fireEvent.click(
			screen.getByRole("button", { name: "Yes, retract for the org" }),
		);

		await waitFor(() =>
			expect(mocks.retractOrgLesson).toHaveBeenCalledWith(ORG.org_id, VITE.id),
		);
		// The row in the list and the heading in the detail, the same pairing
		// the author's own retract test above already pins.
		await waitFor(() => {
			expect(within(rowFor(VITE)).getByText("Retracted")).toBeDefined();
			expect(within(detailPane()).getByText("Retracted")).toBeDefined();
		});
		expect(mocks.getLesson).not.toHaveBeenCalled();
		// The control's one job is done, and there is no org-level route back
		// to active - so unlike the author's pair it must not flip to a
		// second state, it must disappear. `retractOrgLesson` carries no
		// server-side precondition, so a control that stayed mounted here
		// would "succeed" again on a second click while appearing to have
		// done nothing new. This reads status through `listed`, since the
		// lesson is on the loaded page - `patchLesson` is what has to carry
		// it.
		expect(
			screen.queryByRole("button", { name: `Retract for ${ORG.org_name}` }),
		).toBeNull();
	});

	// Direct proof of the status gate, distinct from the success-flow case
	// above: a lesson already retracted before this pane ever rendered it,
	// with retract authority otherwise intact, must not offer the control.
	it("offers no org control on a lesson already retracted", async () => {
		withPool([{ ...VITE, status: "retracted" }], {
			owned_ids: [],
			retractable_in: { [VITE.id]: ORG },
		});
		await at(`/lessons/${VITE.id}`);
		await screen.findByRole("heading", { name: VITE.claim });

		expect(screen.queryByRole("button", { name: /retract for/i })).toBeNull();
	});

	// D6 exists so an owner's only route for an org lesson is never "ask the
	// platform operator." The author's own pair offers nothing for
	// `refuted` because its `next` is a two-state toggle with nothing left
	// to toggle there - not because retraction is inappropriate for a
	// refuted lesson - and `BROWSER_TRANSITIONS` accepts `retracted` from
	// any status. An earlier gate of `lesson.status === "active"` withheld
	// this control for `refuted` too, leaving exactly the gap D6 exists to
	// prevent.
	it("offers the control for a refuted org lesson", async () => {
		withPool([{ ...VITE, status: "refuted" }], {
			owned_ids: [],
			retractable_in: { [VITE.id]: ORG },
		});
		await at(`/lessons/${VITE.id}`);
		await screen.findByRole("heading", { name: VITE.claim });

		expect(
			await screen.findByRole("button", {
				name: `Retract for ${ORG.org_name}`,
			}),
		).toBeDefined();
	});

	// The deep-fetched twin of the first case above - the split that shipped
	// untested in ONL-141.
	it("names the org on a deep link to a teammate's org lesson", async () => {
		withPool([VITE]);
		mocks.getLesson.mockResolvedValue({
			lesson: D1,
			own: false,
			retractable_in: ORG,
		});
		await at(`/lessons/${D1.id}`);
		await screen.findByRole("heading", { name: D1.claim });

		expect(
			await screen.findByRole("button", {
				name: `Retract for ${ORG.org_name}`,
			}),
		).toBeDefined();
	});

	// The deep-fetched twin of the member case above.
	it("offers no control on a deep link to a lesson the viewer may only read", async () => {
		withPool([VITE]);
		mocks.getLesson.mockResolvedValue({
			lesson: D1,
			own: false,
			retractable_in: null,
		});
		await at(`/lessons/${D1.id}`);
		await screen.findByRole("heading", { name: D1.claim });

		expect(screen.queryByRole("button", { name: /retract for/i })).toBeNull();
	});

	// The deep-fetched twin of the own-lesson case above. `own` comes from two
	// different sources depending on path - `ownedIds` for a listed lesson,
	// `fetchedOwn` for one only this pane holds - and the listed-path test
	// above exercises only the first. A defect that mis-wires the second -
	// reading the context's `own` where `fetchedOwn` belongs, or ignoring it
	// outright - would pass every other test in this file. This project has
	// already paid for that exact gap once: the single-lesson path shipped
	// with zero coverage on this split and had to be fixed after review.
	//
	// `retractable_in` is populated here even though `own` is true -
	// something the server would not actually do, since it populates that
	// field only for a lesson the viewer did NOT author. It is fed in anyway
	// to prove the client's own `!own` gate holds, rather than relying on the
	// server to never send both facts at once. Do not "fix" this fixture into
	// a more realistic shape - that would quietly delete the coverage.
	it("shows the author's own control, not the org one, on a deep-fetched own lesson", async () => {
		withPool([VITE]);
		mocks.getLesson.mockResolvedValue({
			lesson: D1,
			own: true,
			retractable_in: ORG,
		});
		await at(`/lessons/${D1.id}`);

		expect(
			await screen.findByRole("button", { name: /^retract$/i }),
		).toBeDefined();
		expect(screen.queryByRole("button", { name: /retract for/i })).toBeNull();
	});

	// Proves `fetchedRetractableIn` is set from the same `getLesson` response
	// that sets `fetched`, carrying all the way through to a successful write -
	// not merely read once at arrival and then stale.
	it("patches a deep-fetched lesson to retracted after a successful org retract", async () => {
		withPool([VITE]);
		mocks.getLesson.mockResolvedValue({
			lesson: D1,
			own: false,
			retractable_in: ORG,
		});
		mocks.retractOrgLesson.mockResolvedValue({
			id: D1.id,
			seq: 3,
			status: "retracted",
		});
		await at(`/lessons/${D1.id}`);

		fireEvent.click(
			await screen.findByRole("button", {
				name: `Retract for ${ORG.org_name}`,
			}),
		);
		fireEvent.click(
			screen.getByRole("button", { name: "Yes, retract for the org" }),
		);

		await waitFor(() =>
			expect(mocks.retractOrgLesson).toHaveBeenCalledWith(ORG.org_id, D1.id),
		);
		expect(
			await screen.findByText("Retracted", { selector: ":not(option)" }),
		).toBeDefined();
		expect(mocks.getLesson).toHaveBeenCalledTimes(1);
		// Same disappearance as the listed success test above, proved on the
		// other source: this lesson is on no loaded page, so it is `setFetched`
		// that has to carry the new status, not `patchLesson`.
		expect(
			screen.queryByRole("button", { name: `Retract for ${ORG.org_name}` }),
		).toBeNull();
	});

	// No rejection case existed for the org control at all before this. The
	// error alert below renders only because a failed attempt leaves the
	// lesson's status unpatched: the gate above is `!== "retracted"`, so the
	// control stays mounted after the failure, which is what gives the
	// error alert somewhere to render beneath.
	it("leaves the org lesson untouched when the server refuses, without repeating its 404 verbatim", async () => {
		withPool([VITE], {
			owned_ids: [],
			retractable_in: { [VITE.id]: ORG },
		});
		mocks.retractOrgLesson.mockRejectedValue(
			new AuthApiError(404, "not_found", "No such org"),
		);
		await at(`/lessons/${VITE.id}`);

		fireEvent.click(
			await screen.findByRole("button", {
				name: `Retract for ${ORG.org_name}`,
			}),
		);
		fireEvent.click(
			screen.getByRole("button", { name: "Yes, retract for the org" }),
		);

		// `requireOrgRole`'s literal "No such org" must not surface: it
		// claims to know a cause the design deliberately keeps ambiguous
		// (a 404 here could equally be `retractOrgLesson`'s "No such
		// lesson"), and it reads as the org itself being gone, which is
		// wrong for the demoted-owner case that is the common way this
		// actually fires.
		expect(
			await screen.findByText(/could not be retracted for the org/i),
		).toBeDefined();
		expect(screen.queryByText(/^no such org$/i)).toBeNull();
		expect(
			screen.queryByText("Retracted", { selector: ":not(option)" }),
		).toBeNull();
		// Still mounted: the gate above still admits it, since the failed
		// write never patched the status to "retracted".
		expect(
			screen.getByRole("button", { name: `Retract for ${ORG.org_name}` }),
		).toBeDefined();
	});
});

describe("the visual language", () => {
	it("gives every row a status icon", async () => {
		withPool([VITE, D1]);
		await at("/lessons");
		await screen.findByText(VITE.claim);
		// Scoped to the rows' own <nav>, not the whole document: `at()` mounts
		// the real App, and AppShell alone renders 5 chrome icons unconditionally
		// - a count taken off `document` would still pass even with every row
		// plate deleted.
		const icons = screen
			.getByRole("navigation", { name: "Lessons" })
			.querySelectorAll("img.pixel-icon");
		expect(icons.length).toBeGreaterThanOrEqual(2);
		// Array.from, not a bare for-of: the project's `lib` has no DOM.Iterable,
		// so NodeListOf<Element> is not directly iterable under this tsconfig.
		for (const img of Array.from(icons)) {
			expect(img.getAttribute("src")).toBeTruthy();
		}
	});

	// Every icon in the app is 16, 32 or 48. Anything else is mush.
	it("renders every icon at a legal size", async () => {
		withPool([VITE]);
		await at(`/lessons/${VITE.id}`);
		await screen.findByRole("heading", { name: VITE.claim });
		const icons = Array.from(document.querySelectorAll("img.pixel-icon"));
		// Without this the loop below passes vacuously if nothing rendered.
		expect(icons.length).toBeGreaterThan(0);
		for (const img of icons) {
			expect(["16", "32", "48"]).toContain(img.getAttribute("width"));
		}
	});

	it("splits the detail's facts into what it applies to and why it was trusted", async () => {
		withPool([VITE]);
		await at(`/lessons/${VITE.id}`);
		expect(
			await screen.findByRole("heading", { name: /applies to/i }),
		).toBeDefined();
		expect(
			screen.getByRole("heading", { name: /why it was trusted/i }),
		).toBeDefined();
	});

	// h2 -> h3, not h2 -> h2: without this, everything a panel is grouping -
	// Stack, Scope, Consensus, Provenance - reads as a SIBLING of the panel
	// titling it rather than something inside it, reproducing the flatness this
	// restructure exists to fix, one level down. That is what the last two
	// assertions hold, and it is unchanged.
	//
	// The claim was an h1 until onlooker-eqb gave AppShell the page heading.
	// It is an h2 now, beside the panels rather than above them - the trade
	// that bead's design records, taken because Panel renders a literal h2
	// shared by five routes and moving it reaches far past this pane.
	it("nests the detail pane's headings without a skip", async () => {
		withPool([VITE]);
		await at(`/lessons/${VITE.id}`);
		expect(
			(await screen.findByRole("heading", { name: VITE.claim })).tagName,
		).toBe("H2");
		expect(screen.getByRole("heading", { name: /applies to/i }).tagName).toBe(
			"H2",
		);
		expect(
			screen.getByRole("heading", { name: /why it was trusted/i }).tagName,
		).toBe("H2");
		expect(screen.getByRole("heading", { name: /^stack$/i }).tagName).toBe(
			"H3",
		);
	});

	// The rationale is its own labeled section, so the pane reads as claim,
	// why, then the facts.
	it("sets the rationale under a Why heading, after the claim", async () => {
		withPool([VITE]);
		await at(`/lessons/${VITE.id}`);
		const claim = await screen.findByRole("heading", { name: VITE.claim });
		const why = screen.getByRole("heading", { name: /^why$/i });
		expect(why.tagName).toBe("H3");
		expect(why.nextElementSibling?.textContent).toBe(VITE.rationale);
		expect(
			claim.compareDocumentPosition(why) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
	});

	// Retraction reaches every mirror on its next delta pull, so the evidence
	// should be passed on the way to the button rather than after it.
	it("puts the retract control after the evidence in document order", async () => {
		withPool([VITE]);
		await at(`/lessons/${VITE.id}`);
		const trusted = await screen.findByRole("heading", {
			name: /why it was trusted/i,
		});
		const retract = screen.getByRole("button", { name: /^retract$/i });
		expect(
			trusted.compareDocumentPosition(retract) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
	});

	// Changing the filter replaces the list with no navigation and no focus
	// change, so without a live region a screen-reader user hears nothing at
	// all - not the new count, not an empty result, not a failure.
	//
	// waitFor + getByRole, not findByRole: the region is a single node
	// present from the first render onward, so a query that only waits for
	// the NODE to exist would resolve immediately, against whatever it said
	// before the filter changed. Waiting for its TEXT is what actually pins
	// the announcement to the new state.
	it("announces the pool's state when the filter changes it", async () => {
		withPool([VITE, D1]);
		await at("/lessons");
		await screen.findByText(VITE.claim);

		withPool([]);
		fireEvent.change(screen.getByLabelText(/status/i), {
			target: { value: "retracted" },
		});

		await waitFor(() =>
			expect(screen.getByRole("status").textContent).toMatch(
				/no retracted lessons/i,
			),
		);
	});

	// The case the region exists specifically to cover and the test above does
	// not: neither the loading paragraph nor either EmptyState renders when a
	// filter change lands on a DIFFERENT non-empty result, so without a count
	// living in the region itself, this transition stays exactly as silent as
	// it was before Step 6.
	it("announces a new count when the filter changes to a different non-empty set", async () => {
		withPool([VITE, D1]);
		await at("/lessons");
		await screen.findByText(VITE.claim);

		withPool([D1]);
		fireEvent.change(screen.getByLabelText(/status/i), {
			target: { value: "active" },
		});

		await waitFor(() =>
			expect(screen.getByRole("status").textContent).toMatch(/1 lesson/i),
		);
	});

	// The pool's own hazard again, this time at mount instead of at a click:
	// the region above already says "Loading the pool…" while `lessons` is
	// null, so the loading branch below it must not ALSO carry role="status" -
	// two live regions announcing the same words at once is exactly what the
	// "load more" retirement message reasons about avoiding. getByRole throws
	// on more than one match, so this fails loudly if that branch ever goes
	// back to the primitive.
	it("announces the pool's first load only once", async () => {
		let resolveLoad: (value: unknown) => void = () => {};
		mocks.listLessons.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					resolveLoad = resolve;
				}),
		);

		render(
			<MemoryRouter initialEntries={["/lessons"]}>
				<App />
			</MemoryRouter>,
		);
		await waitFor(() => expect(mocks.listLessons).toHaveBeenCalled());

		expect(screen.getByRole("status").textContent).toMatch(/loading the pool/i);

		await act(async () => {
			resolveLoad({
				lessons: [VITE],
				cursor: null,
				has_more: false,
				owned_ids: [VITE.id],
			});
		});
	});
});

/**
 * The pool answers with other people's public lessons; the write path does
 * not. `transitionLesson`'s WHERE is still `id = ? AND user_id = ?`, so a
 * retract offered on somebody else's lesson can only 404 - and a button that
 * reliably fails is worse than no button, which this file's own retry logic
 * already says three screens down.
 *
 * Ownership cannot be derived here: a lesson body carries no user_id, by
 * design. It arrives as `owned_ids` beside the listed documents, and as `own`
 * on the single-lesson fetch the deep link uses.
 */
describe("the project filter", () => {
	const KEY_A = "aaaaaaaaaaaa";
	const KEY_B = "bbbbbbbbbbbb";
	const KEY_IDLE = "dddddddddddd";
	const KEY_ROOT = "cccccccccccc";
	// A key the pool knows only from a lesson, which records no machine.
	const KEY_LESSON = VITE.evidence.project_key;

	function project(
		key: string,
		machineId: string | null,
		sessions: number,
		basis: Project["basis"] = machineId === null ? "remote" : "root",
	): Project {
		return {
			project_key: key,
			basis,
			machine_id: machineId,
			sessions,
			events: sessions * 10,
			last_seen_at: null,
			sessions_with_usage: 0,
			cost: null,
			cost_has_unpriced: false,
		};
	}

	function offer(
		projects: Project[],
		names: [string, string | null, string][],
	) {
		mocks.listProjects.mockResolvedValue({ projects });
		mocks.listLabels.mockResolvedValue(
			new Map(
				names.map(([key, machineId, name]) => [
					labelIdentity(key, machineId),
					name,
				]),
			),
		);
	}

	function offerDefaults() {
		offer(
			[
				project(KEY_A, null, 3),
				project(KEY_B, null, 2),
				project(KEY_ROOT, "m1", 1),
				project(KEY_IDLE, null, 0),
				project(KEY_LESSON, null, 0, null),
			],
			[
				[KEY_A, null, "alpha"],
				[KEY_B, null, "beta"],
				[KEY_ROOT, "m1", "scratch"],
				[KEY_IDLE, null, "idle"],
			],
		);
	}

	const control = () => screen.findByLabelText(/^repository$/i);

	function choose(name: string) {
		fireEvent.change(screen.getByLabelText(/^repository$/i), {
			target: { value: name },
		});
	}

	it("offers all projects and one entry per name, unsessioned keys included", async () => {
		offerDefaults();
		withPool([VITE]);
		await at("/lessons");

		const select = (await control()) as HTMLSelectElement;
		expect(Array.from(select.options, (option) => option.text)).toEqual([
			"All repositories",
			KEY_LESSON,
			"alpha",
			"beta",
			"idle",
			"scratch",
		]);
	});

	it("shows no control when there are no projects", async () => {
		withPool([VITE]);
		await at("/lessons");
		await screen.findByText(VITE.claim);
		await waitFor(() => expect(mocks.listProjects).toHaveBeenCalled());

		expect(screen.queryByLabelText(/^repository$/i)).toBeNull();
	});

	it("shows no control, and still loads the pool, when projects cannot be read", async () => {
		mocks.listProjects.mockRejectedValue(new Error("offline"));
		withPool([VITE]);
		await at("/lessons");

		expect(await screen.findByText(VITE.claim)).toBeDefined();
		await waitFor(() => expect(mocks.listProjects).toHaveBeenCalled());
		expect(screen.queryByLabelText(/^repository$/i)).toBeNull();
		expect(screen.queryByText(/could not load the pool/i)).toBeNull();
	});

	it("sends no project on the first load", async () => {
		offerDefaults();
		withPool([VITE]);
		await at("/lessons");
		await control();

		expect(mocks.listLessons).toHaveBeenNthCalledWith(1, {});
	});

	it("reads with the chosen entry's keys", async () => {
		offerDefaults();
		withPool([VITE]);
		await at("/lessons");
		await control();

		choose("alpha");

		await waitFor(() =>
			expect(mocks.listLessons).toHaveBeenLastCalledWith({ project: [KEY_A] }),
		);
	});

	it("sends every key that shares the chosen name", async () => {
		offer(
			[project(KEY_A, null, 1), project(KEY_B, null, 1)],
			[
				[KEY_A, null, "shared"],
				[KEY_B, null, "shared"],
			],
		);
		withPool([VITE]);
		await at("/lessons");
		await control();

		choose("shared");

		await waitFor(() =>
			expect(mocks.listLessons).toHaveBeenLastCalledWith({
				project: [KEY_A, KEY_B],
			}),
		);
	});

	// A lesson stores no machine, so a prefix would match nothing.
	it("sends a root project as the bare key", async () => {
		offerDefaults();
		withPool([VITE]);
		await at("/lessons");
		await control();

		choose("scratch");

		await waitFor(() =>
			expect(mocks.listLessons).toHaveBeenLastCalledWith({
				project: [KEY_ROOT],
			}),
		);
	});

	it("combines a status with a project, status first", async () => {
		offerDefaults();
		withPool([VITE]);
		await at("/lessons");
		await control();

		fireEvent.change(screen.getByLabelText(/status/i), {
			target: { value: "active" },
		});
		await waitFor(() =>
			expect(mocks.listLessons).toHaveBeenLastCalledWith({
				statuses: ["active"],
			}),
		);
		choose("alpha");

		await waitFor(() =>
			expect(mocks.listLessons).toHaveBeenLastCalledWith({
				statuses: ["active"],
				project: [KEY_A],
			}),
		);
	});

	it("combines a status with a project, project first", async () => {
		offerDefaults();
		withPool([VITE]);
		await at("/lessons");
		await control();

		choose("alpha");
		await waitFor(() =>
			expect(mocks.listLessons).toHaveBeenLastCalledWith({ project: [KEY_A] }),
		);
		fireEvent.change(screen.getByLabelText(/status/i), {
			target: { value: "retracted" },
		});

		await waitFor(() =>
			expect(mocks.listLessons).toHaveBeenLastCalledWith({
				statuses: ["retracted"],
				project: [KEY_A],
			}),
		);
	});

	it("carries the project with the cursor when loading more", async () => {
		offerDefaults();
		withPool([VITE]);
		await at("/lessons");
		await control();

		withPool([VITE], { cursor: "Y3Vyc29yLTE=", has_more: true });
		choose("alpha");
		await screen.findByRole("button", { name: /load more/i });

		withPool([D1]);
		fireEvent.click(screen.getByRole("button", { name: /load more/i }));

		await waitFor(() =>
			expect(mocks.listLessons).toHaveBeenLastCalledWith({
				project: [KEY_A],
				cursor: "Y3Vyc29yLTE=",
			}),
		);
		expect(await screen.findByText(D1.claim)).toBeDefined();
	});

	// An empty project is not an empty pool, and "connect a machine" would be
	// a lie to someone whose pool is full.
	it("names the project when it holds no lessons", async () => {
		offerDefaults();
		withPool([VITE]);
		await at("/lessons");
		await control();

		withPool([]);
		choose("alpha");

		expect(
			await screen.findByRole("heading", { name: "No lessons in alpha" }),
		).toBeDefined();
		expect(screen.getByRole("status").textContent).toBe("No lessons in alpha");
		expect(screen.queryByText(/nothing has synced yet/i)).toBeNull();
		expect(
			screen.queryByRole("link", { name: /connect a machine/i }),
		).toBeNull();
	});

	it("still names the project when a status filter is set too", async () => {
		offerDefaults();
		withPool([VITE]);
		await at("/lessons");
		await control();

		withPool([]);
		fireEvent.change(screen.getByLabelText(/status/i), {
			target: { value: "retracted" },
		});
		choose("alpha");

		expect(
			await screen.findByRole("heading", { name: "No lessons in alpha" }),
		).toBeDefined();
		expect(screen.getByRole("status").textContent).toBe("No lessons in alpha");
		expect(screen.queryByText(/no retracted lessons/i)).toBeNull();
	});

	// The control and the region live outside the branches that swap, so a
	// failed read cannot strand someone inside a project they cannot leave.
	it("keeps the control through a failed read, and All repositories recovers", async () => {
		offerDefaults();
		withPool([VITE]);
		await at("/lessons");
		await control();

		mocks.listLessons.mockRejectedValue(new Error("network is down"));
		choose("alpha");

		expect(await screen.findByRole("button", { name: /retry/i })).toBeDefined();
		const select = screen.getByLabelText(/^repository$/i) as HTMLSelectElement;
		expect(select.value).toBe("alpha");
		expect(screen.getByRole("status").textContent).toBe(
			"Could not load the pool",
		);

		withPool([D1]);
		choose("");

		expect(await screen.findByText(D1.claim)).toBeDefined();
		expect(mocks.listLessons).toHaveBeenLastCalledWith({});
	});

	it("ignores a slow answer to a first choice that lands after a second", async () => {
		offerDefaults();
		withPool([VITE]);
		await at("/lessons");
		await control();

		let resolveFirst: (value: unknown) => void = () => {};
		mocks.listLessons.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					resolveFirst = resolve;
				}),
		);
		choose("alpha");

		withPool([D1]);
		choose("beta");
		await screen.findByText(D1.claim);

		await act(async () => {
			resolveFirst({ lessons: [STALE], cursor: null, has_more: false });
		});

		expect(screen.queryByText(STALE.claim)).toBeNull();
		expect(screen.getByText(D1.claim)).toBeDefined();
		expect(
			(screen.getByLabelText(/^repository$/i) as HTMLSelectElement).value,
		).toBe("beta");
	});

	// The selection is a name, so labels landing after a choice, which take
	// that name away, cannot leave the page filtering on keys nobody can see
	// chosen.
	it("falls back to all projects when late labels take the selected name away", async () => {
		let resolveLabels: (value: Map<string, string>) => void = () => {};
		mocks.listLabels.mockImplementation(
			() =>
				new Promise((resolve) => {
					resolveLabels = resolve;
				}),
		);
		mocks.listProjects.mockResolvedValue({
			projects: [project(KEY_A, null, 1)],
		});
		withPool([VITE]);
		await at("/lessons");
		await control();

		// Named by its key until the labels arrive.
		choose(KEY_A);
		await waitFor(() =>
			expect(mocks.listLessons).toHaveBeenLastCalledWith({ project: [KEY_A] }),
		);

		await act(async () => {
			resolveLabels(new Map([[labelIdentity(KEY_A, null), "renamed"]]));
		});

		await waitFor(() => expect(mocks.listLessons).toHaveBeenLastCalledWith({}));
		expect(
			(screen.getByLabelText(/^repository$/i) as HTMLSelectElement).value,
		).toBe("");
	});
});

/**
 * A lesson's project_key under the name the viewer gave it on Sessions.
 *
 * The key stays beside the name: it is what two lessons are correlated by,
 * and a name is only the viewer's own.
 */
describe("the project's name", () => {
	const KEY = VITE.evidence.project_key;

	it("names the project by the viewer's label", async () => {
		mocks.listLabels.mockResolvedValue(
			new Map([[labelIdentity(KEY, null), "onlooker"]]),
		);
		withPool([VITE]);
		await at(`/lessons/${VITE.id}`);

		expect(await screen.findByText(`project: onlooker (${KEY})`)).toBeDefined();
	});

	it("shows the bare key when the project has no name", async () => {
		withPool([VITE]);
		await at(`/lessons/${VITE.id}`);

		expect(await screen.findByText(`project: ${KEY}`)).toBeDefined();
	});

	it("shows the bare key when the labels cannot be read", async () => {
		mocks.listLabels.mockRejectedValue(new Error("offline"));
		withPool([VITE]);
		await at(`/lessons/${VITE.id}`);

		expect(await screen.findByText(`project: ${KEY}`)).toBeDefined();
	});

	it("names the viewer's own lesson by a root label", async () => {
		mocks.listLabels.mockResolvedValue(
			new Map([[labelIdentity(KEY, "m1"), "scratch"]]),
		);
		withPool([VITE]);
		await at(`/lessons/${VITE.id}`);

		expect(await screen.findByText(`project: scratch (${KEY})`)).toBeDefined();
	});

	// A root key hashes a path. Someone else's path hashing to the same key
	// says nothing about which repository it is.
	it("does not put a root label on another account's lesson", async () => {
		mocks.listLabels.mockResolvedValue(
			new Map([[labelIdentity(KEY, "m1"), "scratch"]]),
		);
		withPool([VITE], { owned_ids: [] });
		await at(`/lessons/${VITE.id}`);

		expect(await screen.findByText(`project: ${KEY}`)).toBeDefined();
		expect(screen.queryByText(/scratch/)).toBeNull();
	});
});

describe("a lesson the viewer does not own", () => {
	it("offers no status control", async () => {
		withPool([VITE], { owned_ids: [] });
		await at(`/lessons/${VITE.id}`);
		await screen.findByRole("heading", { name: VITE.claim });

		expect(screen.queryByRole("button", { name: /retract/i })).toBeNull();
		expect(screen.queryByRole("button", { name: /make active/i })).toBeNull();
	});

	it("says the lesson came from another account", async () => {
		withPool([VITE], { owned_ids: [] });
		await at(`/lessons/${VITE.id}`);
		await screen.findByRole("heading", { name: VITE.claim });

		// Hiding the control without saying why reads as a missing feature.
		expect(screen.getByText(/another account/i)).toBeDefined();
	});

	// The other half of the same rule: hiding too much is its own bug, and
	// without this the whole feature could be "never render the control".
	it("still offers the control on a lesson the viewer owns", async () => {
		withPool([VITE], { owned_ids: [VITE.id] });
		await at(`/lessons/${VITE.id}`);

		expect(
			await screen.findByRole("button", { name: /^retract$/i }),
		).toBeDefined();
		expect(screen.queryByText(/another account/i)).toBeNull();
	});

	// The deep link cannot consult owned_ids: the lesson is not on any loaded
	// page, which is the whole reason getLesson is called. The single fetch
	// has to carry its own answer.
	it("offers no control on a deep link to somebody else's lesson", async () => {
		withPool([VITE], { owned_ids: [VITE.id] });
		mocks.getLesson.mockResolvedValue({ lesson: D1, own: false });
		await at(`/lessons/${D1.id}`);
		await screen.findByRole("heading", { name: D1.claim });

		expect(screen.queryByRole("button", { name: /retract/i })).toBeNull();
		expect(screen.getByText(/another account/i)).toBeDefined();
	});

	it("offers the control on a deep link to the viewer's own lesson", async () => {
		withPool([VITE], { owned_ids: [VITE.id] });
		mocks.getLesson.mockResolvedValue({ lesson: D1, own: true });
		await at(`/lessons/${D1.id}`);

		expect(
			await screen.findByRole("button", { name: /^retract$/i }),
		).toBeDefined();
	});
});

describe("lessons that arrive while you read", () => {
	afterEach(() => {
		Reflect.deleteProperty(document, "visibilityState");
	});

	it("says how many new lessons page 1 holds when the tab comes back", async () => {
		withPool([VITE, D1]);
		await at("/lessons");
		await screen.findByText(VITE.claim);

		withPool([FRESH, VITE, D1]);
		await act(async () => tabBecomes("visible"));

		expect(
			await screen.findByRole("button", { name: "1 new lesson, show it" }),
		).toBeDefined();
		// The rows on screen stay until the reader asks for the new page.
		expect(screen.queryByText(FRESH.claim)).toBeNull();
	});

	it("shows nothing when page 1 holds nothing new", async () => {
		withPool([VITE, D1]);
		await at("/lessons");
		await screen.findByText(VITE.claim);

		await act(async () => tabBecomes("visible"));

		await waitFor(() => expect(mocks.listLessons).toHaveBeenCalledTimes(2));
		expect(screen.queryByRole("button", { name: /new lesson/i })).toBeNull();
	});

	it("asks nothing when the tab is hidden", async () => {
		withPool([VITE, D1]);
		await at("/lessons");
		await screen.findByText(VITE.claim);

		await act(async () => tabBecomes("hidden"));

		expect(mocks.listLessons).toHaveBeenCalledTimes(1);
	});

	it("drops a check that lands after the filter has moved on", async () => {
		withPool([VITE, D1]);
		await at("/lessons");
		await screen.findByText(VITE.claim);

		let resolve: (value: unknown) => void = () => {};
		mocks.listLessons.mockImplementationOnce(
			() =>
				new Promise((res) => {
					resolve = res;
				}),
		);
		await act(async () => tabBecomes("visible"));

		withPool([VITE]);
		fireEvent.change(screen.getByLabelText(/status/i), {
			target: { value: "active" },
		});
		await waitFor(() => expect(mocks.listLessons).toHaveBeenCalledTimes(3));

		await act(async () => {
			resolve({
				lessons: [FRESH, VITE, D1],
				cursor: null,
				has_more: false,
				owned_ids: [FRESH.id, VITE.id, D1.id],
			});
		});

		expect(screen.queryByRole("button", { name: /new lesson/i })).toBeNull();
	});

	it("shows nothing when the check fails, and keeps the list", async () => {
		withPool([VITE, D1]);
		await at("/lessons");
		await screen.findByText(VITE.claim);

		mocks.listLessons.mockRejectedValueOnce(new Error("Something went wrong"));
		await act(async () => tabBecomes("visible"));

		await waitFor(() => expect(mocks.listLessons).toHaveBeenCalledTimes(2));
		expect(screen.queryByText(/something went wrong/i)).toBeNull();
		expect(screen.queryByRole("button", { name: /new lesson/i })).toBeNull();
		expect(screen.getByText(VITE.claim)).toBeDefined();
	});

	it("calls the count a floor when every row is new and there are more", async () => {
		withPool([VITE]);
		await at("/lessons");
		await screen.findByText(VITE.claim);

		withPool([FRESH, D1], { cursor: "Y3Vyc29yLTE=", has_more: true });
		await act(async () => tabBecomes("visible"));

		expect(
			await screen.findByRole("button", { name: "2+ new lessons, show them" }),
		).toBeDefined();
	});

	it("shows the new lesson and drops the notice when asked", async () => {
		withPool([VITE, D1]);
		await at("/lessons");
		await screen.findByText(VITE.claim);

		withPool([FRESH, VITE, D1]);
		await act(async () => tabBecomes("visible"));
		fireEvent.click(
			await screen.findByRole("button", { name: "1 new lesson, show it" }),
		);

		expect(await screen.findByText(FRESH.claim)).toBeDefined();
		expect(screen.queryByRole("button", { name: /new lesson/i })).toBeNull();
	});

	it("puts the new count in the status region", async () => {
		withPool([VITE, D1]);
		await at("/lessons");
		await screen.findByText(VITE.claim);

		withPool([FRESH, VITE, D1]);
		await act(async () => tabBecomes("visible"));

		expect(await screen.findByText("2 lessons · 1 new")).toBeDefined();
	});

	it("moves focus to the first row once the new page lands", async () => {
		withPool([VITE, D1]);
		await at("/lessons");
		await screen.findByText(VITE.claim);

		withPool([FRESH, VITE, D1]);
		await act(async () => tabBecomes("visible"));
		const notice = await screen.findByRole("button", {
			name: "1 new lesson, show it",
		});
		notice.focus();
		fireEvent.click(notice);

		await screen.findByText(FRESH.claim);
		await waitFor(() => expect(document.activeElement).toBe(rowFor(FRESH)));
	});

	// The likeliest reader of an empty pool is waiting for their first
	// machine's first lesson.
	it("offers the new lesson over an empty list too", async () => {
		withPool([]);
		await at("/lessons");
		await screen.findByRole("heading", { name: /nothing has synced yet/i });

		withPool([FRESH]);
		await act(async () => tabBecomes("visible"));
		// The status region is what a screen reader hears; the button alone
		// would arrive silently.
		expect(
			await screen.findByText("Nothing has synced yet · 1 new"),
		).toBeDefined();
		fireEvent.click(
			await screen.findByRole("button", { name: "1 new lesson, show it" }),
		);

		expect(await screen.findByText(FRESH.claim)).toBeDefined();
	});

	it("leaves focus where the reader moved it while the page loads", async () => {
		withPool([VITE, D1]);
		await at("/lessons");
		await screen.findByText(VITE.claim);

		withPool([FRESH, VITE, D1]);
		await act(async () => tabBecomes("visible"));
		const notice = await screen.findByRole("button", {
			name: "1 new lesson, show it",
		});

		let resolve: (value: unknown) => void = () => {};
		mocks.listLessons.mockImplementationOnce(
			() =>
				new Promise((res) => {
					resolve = res;
				}),
		);
		notice.focus();
		fireEvent.click(notice);

		const select = screen.getByLabelText(/status/i);
		select.focus();
		await act(async () => {
			resolve({
				lessons: [FRESH, VITE, D1],
				cursor: null,
				has_more: false,
				owned_ids: [FRESH.id, VITE.id, D1.id],
			});
		});

		await screen.findByText(FRESH.claim);
		expect(document.activeElement).toBe(select);
	});
});

// ONL-14. Set from the detail pane's stack chips rather than a control of its
// own: there is no list of stacks to offer, and a row is a link, so its chip
// cannot be a button inside it.
describe("the stack filter", () => {
	const showVite = () =>
		screen.getByRole("button", { name: /show lessons for vite/i });

	it("asks the server for the stack a detail chip names", async () => {
		withPool([VITE, D1]);
		await at(`/lessons/${VITE.id}`);
		await screen.findByRole("heading", { name: VITE.claim });

		fireEvent.click(showVite());

		await waitFor(() =>
			expect(mocks.listLessons).toHaveBeenLastCalledWith({ stack: ["vite"] }),
		);
	});

	it("keeps the stack when it loads more", async () => {
		withPool([VITE], { cursor: "Y3Vyc29yLTE=", has_more: true });
		await at(`/lessons/${VITE.id}`);
		await screen.findByRole("heading", { name: VITE.claim });
		fireEvent.click(showVite());
		await waitFor(() =>
			expect(mocks.listLessons).toHaveBeenLastCalledWith({ stack: ["vite"] }),
		);

		fireEvent.click(await screen.findByRole("button", { name: /load more/i }));

		await waitFor(() =>
			expect(mocks.listLessons).toHaveBeenLastCalledWith({
				stack: ["vite"],
				cursor: "Y3Vyc29yLTE=",
			}),
		);
	});

	it("shows the stack it is filtering by, and clears it", async () => {
		withPool([VITE]);
		await at(`/lessons/${VITE.id}`);
		await screen.findByRole("heading", { name: VITE.claim });
		fireEvent.click(showVite());

		expect(await screen.findByText("Stack: vite")).toBeDefined();
		fireEvent.click(screen.getByRole("button", { name: /clear stack/i }));

		await waitFor(() => expect(mocks.listLessons).toHaveBeenLastCalledWith({}));
		expect(screen.queryByText("Stack: vite")).toBeNull();
		// The button that had focus is gone; the status control beside it is
		// the nearest thing still standing.
		expect(document.activeElement).toBe(screen.getByLabelText(/status/i));
	});

	// An empty filter result is not an empty pool: see the status filter's
	// version of this test.
	it("says it is the stack that matched nothing", async () => {
		withPool([VITE]);
		await at(`/lessons/${VITE.id}`);
		await screen.findByRole("heading", { name: VITE.claim });

		withPool([]);
		fireEvent.click(showVite());

		expect(
			await screen.findByRole("heading", { name: /no lessons for vite/i }),
		).toBeDefined();
		expect(screen.queryByText(/nothing has synced yet/i)).toBeNull();
	});

	it("leaves the list row's stack a plain chip", async () => {
		withPool([VITE]);
		await at(`/lessons/${VITE.id}`);
		await screen.findByRole("heading", { name: VITE.claim });

		// One control, the detail's. The row's chip sits inside a link.
		expect(
			screen.getAllByRole("button", { name: /show lessons for vite/i }),
		).toHaveLength(1);
	});

	it("offers a repeated stack twice, and both set the same filter", async () => {
		const repeated = {
			...VITE,
			applies_to: { ...VITE.applies_to, stack: ["vite", "vite"] },
		};
		withPool([repeated]);
		await at(`/lessons/${VITE.id}`);
		await screen.findByRole("heading", { name: VITE.claim });

		const both = screen.getAllByRole("button", {
			name: /show lessons for vite/i,
		});
		expect(both).toHaveLength(2);
		fireEvent.click(both[1]);

		await waitFor(() =>
			expect(mocks.listLessons).toHaveBeenLastCalledWith({ stack: ["vite"] }),
		);
	});
});
