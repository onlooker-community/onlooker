import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock("../api/client", () => ({
	apiClient: { get: mocks.get },
}));

import { getSession, listSessions } from "../api/sessionsApi";
import { sessionPath } from "../lib/sessionPath";

describe("listSessions", () => {
	beforeEach(() => {
		mocks.get.mockReset();
		mocks.get.mockResolvedValue({
			sessions: [],
			cursor: null,
			has_more: false,
		});
	});

	it("asks for no limit when none is given", async () => {
		await listSessions();
		expect(mocks.get).toHaveBeenCalledWith("/api/sessions");
	});

	it("forwards a limit", async () => {
		await listSessions({ limit: 200 });
		expect(mocks.get).toHaveBeenCalledWith("/api/sessions?limit=200");
	});

	// The route clamps at BROWSE_MAX_LIMIT rather than rejecting, so sending a
	// cursor and a limit together has to keep both - a page 2 that silently
	// dropped the limit would return 50 rows into a 200-row rollup and make the
	// header under-report without any error to notice.
	it("keeps both when paging", async () => {
		await listSessions({ cursor: "c1", limit: 200 });
		expect(mocks.get).toHaveBeenCalledWith("/api/sessions?cursor=c1&limit=200");
	});

	// One value per key under a name, so the parameter repeats rather than
	// joining with a separator a key could in principle contain.
	it("repeats the project parameter for each value", async () => {
		await listSessions({ limit: 200, project: ["aaa", "m1:bbb"] });
		expect(mocks.get).toHaveBeenCalledWith(
			"/api/sessions?limit=200&project=aaa&project=m1%3Abbb",
		);
	});

	it("asks for one machine's sessions", async () => {
		await listSessions({ limit: 200, machine: "m 1" });
		expect(mocks.get).toHaveBeenCalledWith(
			"/api/sessions?limit=200&machine=m+1",
		);
	});

	// ONL-340. The route treats blank as no search, but sending `q=` would
	// still make a different URL for the same page.
	it("sends a title search, trimmed, and leaves a blank one off", async () => {
		await listSessions({ limit: 200, q: "  pool & 100%  " });
		expect(mocks.get).toHaveBeenLastCalledWith(
			"/api/sessions?limit=200&q=pool+%26+100%25",
		);
		await listSessions({ limit: 200, q: "   " });
		expect(mocks.get).toHaveBeenLastCalledWith("/api/sessions?limit=200");
	});
});

describe("getSession", () => {
	beforeEach(() => {
		mocks.get.mockReset();
		mocks.get.mockResolvedValue({ session: {}, earlier: null, later: null });
	});

	it("asks for one session by machine and session id", async () => {
		await getSession("m1", "s1");
		expect(mocks.get).toHaveBeenCalledWith("/api/sessions/m1/s1");
	});

	// A session id is whatever the harness minted. Encoding keeps a "/" or "?"
	// in one from reaching a different route.
	it("encodes each segment", async () => {
		await getSession("m/1", "s?1");
		expect(mocks.get).toHaveBeenCalledWith("/api/sessions/m%2F1/s%3F1");
	});
});

describe("sessionPath", () => {
	it("builds the page's route, encoding each segment", () => {
		expect(sessionPath("m1", "s1")).toBe("/sessions/m1/s1");
		expect(sessionPath("m/1", "s 1")).toBe("/sessions/m%2F1/s%201");
	});
});
