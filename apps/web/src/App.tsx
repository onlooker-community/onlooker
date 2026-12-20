import { type ReactNode, useEffect, useState } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { auth } from "./auth";
import AppShell from "./components/AppShell";
import ErrorBoundary from "./components/ErrorBoundary";
import { Button, Loading } from "./components/ui";
import {
	PluginViewTabs,
	ProjectViewTabs,
	SessionViewTabs,
} from "./components/ViewTabs";
import { monitor } from "./monitoring";
import AcceptInvitePage from "./pages/AcceptInvitePage";
import ActivityPage from "./pages/ActivityPage";
import ForgotPasswordPage from "./pages/ForgotPasswordPage";
import GatesPage from "./pages/GatesPage";
import HomePage from "./pages/HomePage";
import LessonDetail from "./pages/LessonDetail";
import LessonsPage from "./pages/LessonsPage";
import LoginPage from "./pages/LoginPage";
import MachineDetailPage from "./pages/MachineDetailPage";
import MachinesPage from "./pages/MachinesPage";
import NotFoundPage from "./pages/NotFoundPage";
import OrgsPage from "./pages/OrgsPage";
import PluginDetailPage from "./pages/PluginDetailPage";
import PluginsPage from "./pages/PluginsPage";
import ProfilePage from "./pages/ProfilePage";
import ProjectDetailPage from "./pages/ProjectDetailPage";
import ProjectsPage from "./pages/ProjectsPage";
import ResetPasswordPage from "./pages/ResetPasswordPage";
import SessionDetailPage from "./pages/SessionDetailPage";
import SessionsContextPage from "./pages/SessionsContextPage";
import SessionsPage from "./pages/SessionsPage";
import SessionsStartersPage from "./pages/SessionsStartersPage";
import SessionsTimePage from "./pages/SessionsTimePage";
import SessionsToolsPage from "./pages/SessionsToolsPage";
import SettingsPage from "./pages/SettingsPage";
import SignupPage from "./pages/SignupPage";
import SpendPage from "./pages/SpendPage";
import VerifyEmailPage from "./pages/VerifyEmailPage";
import { InertWhileRevealed, RevealHost, RevealProvider } from "./reveal";
import { useDocumentTitle } from "./titles";

/**
 * What an authenticated route shows while the session can't be checked - a
 * 429, a 5xx, offline - but hasn't been refused. The tokens are kept and
 * auth-react retries at `retryAt`; Try again runs the check now (ONL-243).
 */
function SessionUnavailable({
	retryAt,
	retry,
}: {
	retryAt: number;
	retry: () => void;
}) {
	const [now, setNow] = useState(() => Date.now());
	// Stops at zero, where the notice has nothing left to count, and starts
	// again when a later failure sets a new retryAt (ONL-247).
	useEffect(() => {
		// Resync first: after a stop, `now` is as old as the last tick.
		setNow(Date.now());
		if (Date.now() >= retryAt) return;
		const id = setInterval(() => {
			const next = Date.now();
			setNow(next);
			if (next >= retryAt) clearInterval(id);
		}, 1000);
		return () => clearInterval(id);
	}, [retryAt]);
	const seconds = Math.max(0, Math.ceil((retryAt - now) / 1000));

	return (
		<div>
			<p role="status" aria-live="polite">
				Can't reach Onlooker right now.{" "}
				{seconds > 0 ? `Trying again in ${seconds} s.` : "Trying again…"}
			</p>
			<Button onClick={retry}>Try again</Button>
		</div>
	);
}

/**
 * Every authenticated route: the guard, the chrome, and what to show while the
 * session is still resolving.
 *
 * The third of those is why this exists. RequireAuth's loadingFallback
 * defaults to null and nothing here ever passed one, so a hard refresh of any
 * shell route painted a blank page - no nav, no heading - until the session
 * came back. Composing it once means a sixth route gets the fallback by using
 * this wrapper rather than by someone remembering a prop.
 *
 * AppShell renders correctly with a null user; it already guards that case for
 * the header (`{user ? … : null}`), so the frame can be drawn before anyone is
 * known to be signed in.
 *
 * A signed-out person hitting a shell URL sees this frame briefly before
 * RequireAuth redirects them to /login. That is the accepted cost: the
 * alternative was a blank screen for everyone, including the signed-in case,
 * which is the common one.
 *
 * The unreachable case gets the same frame, with a notice instead of the
 * loading line.
 */
function Protected({ children }: { children: ReactNode }) {
	return (
		<auth.RequireAuth
			loadingFallback={
				<AppShell>
					<Loading label="Loading your session…" />
				</AppShell>
			}
			unavailableFallback={({ retryAt, retry }) => (
				<AppShell>
					<SessionUnavailable retryAt={retryAt} retry={retry} />
				</AppShell>
			)}
		>
			<AppShell>{children}</AppShell>
		</auth.RequireAuth>
	);
}

/**
 * `/` is a decision, not a page.
 *
 * onlooker-yfw deleted the placeholder dashboard and landed signed-in people
 * on /lessons. ONL-298 gave them a real one: /home summarizes the week and
 * links into each section.
 *
 * It waits for the session rather than guessing. Redirecting on an unresolved
 * one would send a signed-in person refreshing / to /login and then back,
 * which reads as having been logged out.
 *
 * It doesn't redirect while the session is unreachable either: a 429 or a 5xx
 * is not a sign-out, and /login would read as one.
 *
 * AppShell's Sign out navigates here, so signing out resolves through this one
 * decision rather than through a second copy of it.
 */
function RootRedirect() {
	const { user, loading, unavailable, retrySession } = auth.useAuth();

	if (loading) return <Loading label="Loading your session…" />;

	if (!user && unavailable) {
		return (
			<SessionUnavailable retryAt={unavailable.retryAt} retry={retrySession} />
		);
	}

	return <Navigate to={user ? "/home" : "/login"} replace />;
}

export default function App() {
	const location = useLocation();

	// Once, here, rather than in each page - see titles.ts.
	useDocumentTitle();

	// Inside the router, so the fallback's links work and a broken page does not
	// strand the session - BrowserRouter lives in main.tsx, above this.
	//
	// resetKey, not key: a boundary that has caught stays caught, so it still
	// needs to clear on navigation - but a React `key` remounted every page on
	// every navigation, whether or not anything had thrown, which is what made
	// a lesson click refetch the whole pool instead of reading it from memory.
	// resetKey only resets state that is already set; see ErrorBoundary.
	return (
		// Above Routes, so neither a route change nor RequireAuth's
		// session-expiry redirect can unmount it and take the token with it. It
		// reads no auth state at all: session expiry nulls `user` through the
		// same path a logout does, so the two are indistinguishable from here,
		// and only one of them may end a reveal. The Sign out buttons dismiss it
		// themselves. See reveal.tsx for the full story.
		//
		// Outside ErrorBoundary for the same reason (ONL-77): the boundary
		// replaces everything inside it with its fallback, so with the provider
		// inside, a page that threw during render took the token down with it.
		<RevealProvider>
			<InertWhileRevealed>
				<ErrorBoundary
					resetKey={location.pathname}
					// The prop existed and nothing passed it, so a render throw in
					// production left a trace in exactly one place: the console of
					// the person it broke for. That is where the blank dashboard
					// went.
					onError={(error, info) =>
						monitor.captureException(error, {
							tags: { kind: "render" },
							extra: { componentStack: info.componentStack ?? undefined },
						})
					}
				>
					<Routes>
						<Route path="/" element={<RootRedirect />} />
						<Route path="/login" element={<LoginPage />} />
						<Route path="/signup" element={<SignupPage />} />
						<Route path="/forgot-password" element={<ForgotPasswordPage />} />
						<Route
							path="/reset-password/:token"
							element={<ResetPasswordPage />}
						/>
						<Route path="/verify-email/:token" element={<VerifyEmailPage />} />
						{/*
						  Deliberately outside Protected: an invitee may arrive with no
						  session at all and needs to see which org invited them before
						  signing up. See AcceptInvitePage's own doc comment.
						*/}
						<Route path="/orgs/invites/:token" element={<AcceptInvitePage />} />
						<Route
							path="/home"
							element={
								<Protected>
									<HomePage />
								</Protected>
							}
						/>
						<Route
							path="/settings"
							element={
								<Protected>
									<SettingsPage />
								</Protected>
							}
						/>
						<Route
							path="/orgs"
							element={
								<Protected>
									<OrgsPage />
								</Protected>
							}
						/>
						<Route
							path="/profile"
							element={
								<Protected>
									<ProfilePage />
								</Protected>
							}
						/>
						{/*
						  A layout route. LessonsPage fetches one page and renders the
						  list; the :id child renders its detail out of that same
						  in-memory list through the Outlet context, so clicking a row
						  issues no request. Deep links fall back to GET
						  /api/lessons/:id, which is the one case memory cannot answer.
						*/}
						<Route
							path="/lessons"
							element={
								<Protected>
									<LessonsPage />
								</Protected>
							}
						>
							<Route path=":id" element={<LessonDetail />} />
						</Route>
						<Route
							path="/machines"
							element={
								<Protected>
									<MachinesPage />
								</Protected>
							}
						/>
						<Route
							path="/machines/:id"
							element={
								<Protected>
									<MachineDetailPage />
								</Protected>
							}
						/>
						<Route
							path="/activity"
							element={
								<Protected>
									<ActivityPage />
								</Protected>
							}
						/>
						<Route
							path="/sessions"
							element={
								<Protected>
									<SessionViewTabs />
									<SessionsPage />
								</Protected>
							}
						/>
						<Route
							path="/sessions/time"
							element={
								<Protected>
									<SessionViewTabs />
									<SessionsTimePage />
								</Protected>
							}
						/>
						<Route
							path="/sessions/starters"
							element={
								<Protected>
									<SessionViewTabs />
									<SessionsStartersPage />
								</Protected>
							}
						/>
						<Route
							path="/sessions/tools"
							element={
								<Protected>
									<SessionViewTabs />
									<SessionsToolsPage />
								</Protected>
							}
						/>
						<Route
							path="/sessions/context"
							element={
								<Protected>
									<SessionViewTabs />
									<SessionsContextPage />
								</Protected>
							}
						/>
						<Route
							path="/sessions/:machineId/:sessionId"
							element={
								<Protected>
									<SessionDetailPage />
								</Protected>
							}
						/>
						<Route
							path="/plugins"
							element={
								<Protected>
									<PluginViewTabs />
									<PluginsPage />
								</Protected>
							}
						/>
						<Route
							path="/plugins/:name"
							element={
								<Protected>
									<PluginDetailPage />
								</Protected>
							}
						/>
						<Route
							path="/gates"
							element={
								<Protected>
									<PluginViewTabs />
									<GatesPage />
								</Protected>
							}
						/>
						<Route
							path="/projects"
							element={
								<Protected>
									<ProjectViewTabs />
									<ProjectsPage />
								</Protected>
							}
						/>
						<Route
							path="/projects/:key"
							element={
								<Protected>
									<ProjectDetailPage />
								</Protected>
							}
						/>
						<Route
							path="/spend"
							element={
								<Protected>
									<ProjectViewTabs />
									<SpendPage />
								</Protected>
							}
						/>
						<Route path="*" element={<NotFoundPage />} />
					</Routes>
				</ErrorBoundary>
			</InertWhileRevealed>
			{/*
			  Outside the wrapper above, and portaled to document.body
			  besides. Both are required: a dialog inside the inert subtree
			  would be disabled by the very attribute meant to protect it.
			*/}
			<RevealHost />
		</RevealProvider>
	);
}
