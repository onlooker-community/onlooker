/**
 * Route handlers - individual endpoint implementations.
 * Each handler is a Workers request handler returning a Response.
 */

export {
	handleChangePassword,
	handleDeleteAccount,
	handleDeletionPreview,
	handleForgotPassword,
	handleGetProfile,
	handleResendVerification,
	handleResetPassword,
	handleUpdateProfile,
	handleVerifyEmail,
	handleVerifyResetToken,
} from "./account";
export { handleActivity } from "./activity";
export {
	handleBlockAuthor,
	handleOperatorRetract,
	handleUnblockAuthor,
} from "./admin-moderation";
export {
	handleLogin,
	handleLogout,
	handleMe,
	handleRefresh,
	handleSignup,
} from "./auth";

export { handleGetUserProfile } from "./data";
export { handleGetGates } from "./gates";
export {
	handlePushLessons,
	handleReadLessons,
	handleTransitionLesson,
} from "./lessons";
export {
	handleBrowseLessons,
	handleBrowserTransition,
	handleGetLesson,
} from "./lessons-browser";
export { handlePublicLesson } from "./lessons-public";
export {
	handleGetInventory,
	handlePutInventory,
} from "./machine-inventory";
export {
	handleCreateLessonTrigger,
	handleListLessonTriggers,
	handlePatchLessonTrigger,
} from "./machine-lesson-triggers";
export {
	handleDeleteMachineProjectLabels,
	handlePutMachineProjectLabels,
} from "./machine-project-labels";
export {
	handleCreateMachine,
	handleListMachines,
	handleRemoveMachine,
	handleRevokeMachine,
} from "./machines";
export {
	handleCreateOrg,
	handleDeleteOrg,
	handleListOrgs,
	handleRenameOrg,
	ORG_NAME_MAX_LENGTH,
} from "./orgs";
export {
	handleAcceptInvite,
	handleVerifyInvite,
} from "./orgs-invite-accept";
export {
	handleCreateInvite,
	handleListInvites,
	handleRevokeInvite,
} from "./orgs-invites";
export { handleRetractOrgLesson } from "./orgs-lessons";
export {
	handleListMembers,
	handleRemoveMember,
	handleSetMemberRole,
} from "./orgs-members";
export { handleGetPlugin, handleGetPlugins } from "./plugins";
export {
	handleGetProjectLabels,
	handlePutProjectLabel,
} from "./project-labels";
export { handleGetProjects, handleGetProjectTimeline } from "./projects";
export {
	handleDeleteGitContext,
	handleDeleteSessionContext,
	handleDeleteSessionOverhead,
	handleDeleteSessionQuality,
	handleDeleteSessionSubagents,
	handleDeleteSessionTiming,
	handleDeleteSessionTitles,
	handleDeleteSessionTools,
	handleDeleteSessionUsage,
	handleGetContext,
	handleGetSession,
	handleGetSessions,
	handleGetSpend,
	handleGetTools,
	handlePostBranchStatus,
	handlePostSessions,
} from "./sessions";
export { handleClientError } from "./telemetry";
