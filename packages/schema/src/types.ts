import type { EventType } from "./event-types.js";

export type RuntimeId =
	| "claude-code"
	| "cursor"
	| "copilot"
	| "gemini"
	| "custom";

export interface SessionStartPayload {
	working_directory: string;
	git_branch?: string;
	git_commit?: string;
	resume_of_session_id?: string;
	/** The runtime's kind of start: startup, resume or clear for Claude Code. */
	source?: string;
	/** The session that spawned this one. Absent when none was found. */
	parent_session_id?: string;
	/** False for a headless run, whether or not it has a parent session. */
	attended?: boolean;
}

export interface SessionEndPayload {
	duration_ms: number;
	turn_count: number;
	total_cost_usd?: number;
	total_tokens?: number;
	end_reason?: "user_exit" | "timeout" | "error" | "task_complete" | "unknown";
}

export interface SessionCompactPayload {
	tokens_before: number;
	tokens_after: number;
	compression_ratio?: number;
}

export interface SessionPromptPayload {
	turn_number: number;
	input_summary?: string;
	context_tokens?: number;
}

/**
 * A tool name as the friction events record it (ONL-381). MCP tools collapse
 * to `(mcp)` and anything else to `(other)`: a server's name can identify a
 * private system, so the raw name is never sent.
 */
export type BucketedTool =
	| "Bash"
	| "Read"
	| "Write"
	| "Edit"
	| "MultiEdit"
	| "NotebookEdit"
	| "WebFetch"
	| "WebSearch"
	| "Glob"
	| "Grep"
	| "Task"
	| "Agent"
	| "Skill"
	| "(mcp)"
	| "(other)";

export interface SessionInterruptedPayload {
	/** `tool`: one call was cut off. `turn`: the whole turn ended. */
	scope: "tool" | "turn";
	tool?: BucketedTool;
	source?: "user" | "session" | "system" | "other";
	/** No `permission_denied`: those interrupts become `permission.denied`. */
	reason?: "stop" | "rewind" | "other";
	via?: "terminal" | "client" | "other";
}

export interface PermissionPromptedPayload {
	tool: BucketedTool;
	permission_mode?:
		| "default"
		| "plan"
		| "acceptEdits"
		| "auto"
		| "dontAsk"
		| "bypassPermissions"
		| "(other)";
	/** Whether the dialog offered an always-allow rule; the rule isn't sent. */
	suggested_rule?: boolean;
}

/** How a permission request ended when it did not end in the tool running. */
export type PermissionOutcome = "auto_denied" | "user_rejected";

export interface PermissionDeniedPayload {
	tool: BucketedTool;
	outcome: PermissionOutcome;
	/**
	 * How the denial is known. `unanswered` is an inference: a dialog that
	 * never reached a PostToolUse before the next prompt or the session's end.
	 */
	evidence: "permission_denied_hook" | "interrupt_hook" | "unanswered";
}

export interface SkillInvokedPayload {
	skill_name: string;
	invocation_source: "slash_command" | "tool";
	command_args?: string;
	command_source?: string;
	expansion_type?: "slash_command" | "mcp_prompt";
	turn_number?: number;
}

export interface TaskStartPayload {
	task_summary?: string;
}

export interface TaskCompletePayload {
	success: true;
	duration_ms?: number;
	output_summary?: string;
}

export interface ToolFileReadPayload {
	path: string;
	read_mode: "full" | "partial";
	offset?: number;
	limit?: number;
	lines_read?: number;
	file_size_bytes?: number;
	file_bytes_on_disk?: number;
	file_lines_on_disk?: number;
	large_file_full_read?: boolean;
}

export interface ToolFileWritePayload {
	path: string;
	operation: "create" | "overwrite";
	bytes_written?: number;
	lines_written?: number;
}

export interface ToolFileEditPayload {
	path: string;
	lines_changed?: number;
}

/** What kind of command a shell line ran (ONL-378). */
export type ShellCommandKind =
	| "test"
	| "lint"
	| "typecheck"
	| "build"
	| "install"
	| "other";

export interface ToolShellExecPayload {
	command: string;
	exit_code?: number;
	duration_ms?: number;
	working_directory?: string;
	blocked?: boolean;
	/**
	 * The kinds the line ran, in order of first appearance; `other` only when
	 * nothing else matched. Absent from emitters older than the field.
	 * `exit_code` belongs to the whole line, so in a chain it cannot say which
	 * kind failed.
	 */
	kinds?: ShellCommandKind[];
}

export interface ToolWebFetchPayload {
	url: string;
	status_code?: number;
	response_bytes?: number;
	blocked?: boolean;
}

export interface ToolAgentSpawnPayload {
	subagent_id: string;
	agent_name?: string;
	task_summary?: string;
	blocked?: boolean;
}

export interface ToolAgentCompletePayload {
	subagent_id: string;
	success: boolean;
	agent_name?: string;
	duration_ms?: number;
	cost_usd?: number;
	output_summary?: string;
}

export type TribunalJudgeType =
	| "standard"
	| "security"
	| "maintainability"
	| "adversarial"
	| "domain"
	| "meta";

export type TribunalGatePolicy =
	| "strict"
	| "majority"
	| "unanimous"
	| "meta_override";

export type TribunalBiasType =
	| "position"
	| "verbosity"
	| "self_enhancement"
	| "sycophancy"
	| "refusal"
	| "length";

export type TribunalAggregationMethod =
	| "mean"
	| "median"
	| "min"
	| "weighted_mean";

export interface TribunalSessionStartPayload {
	task_id: string;
	judge_types?: TribunalJudgeType[];
	gate_policy?: TribunalGatePolicy;
	score_threshold?: number;
	max_iterations?: number;
	actor_model_id?: string;
	judge_model_ids?: string[];
	meta_model_id?: string;
}

export interface TribunalSessionCompletePayload {
	task_id: string;
	outcome: "accepted" | "rejected" | "exhausted_iterations" | "aborted";
	final_score?: number;
	iterations_used?: number;
	total_cost_usd?: number;
	total_duration_ms?: number;
}

/**
 * What the person did after a /tribunal run ended without acceptance. Emitted
 * once they answer, so a rejection with none went unanswered.
 */
export interface TribunalSessionResolvedPayload {
	task_id: string;
	outcome: "rejected" | "exhausted_iterations";
	/** `kept` is the override: work the jury rejected stays. */
	decision: "kept" | "discarded" | "retried";
	/** Discard only: files restored to HEAD, or deleted if the run created them. */
	files_restored?: number;
	/** Discard only: files dirty before the run that the actor changed again. */
	files_left?: number;
}

export interface TribunalIterationStartPayload {
	task_id: string;
	iteration_id: string;
	iteration_number: number;
	trigger?: "initial" | "gate_blocked" | "appeal";
}

export interface TribunalActorStartPayload {
	task_id: string;
	iteration_id: string;
	iteration_number?: number;
	actor_model_id?: string;
}

export interface TribunalActorCompletePayload {
	task_id: string;
	success: boolean;
	duration_ms?: number;
	skepticism_rounds?: number;
	iteration_id?: string;
	iteration_number?: number;
	artifact_kind?: "file" | "patch" | "message" | "command";
	actor_model_id?: string;
}

export interface TribunalJudgeStartPayload {
	task_id: string;
	iteration_id: string;
	judge_id: string;
	judge_type: TribunalJudgeType;
	judge_model_id?: string;
}

export interface TribunalVerdictPayload {
	task_id: string;
	score: number;
	passed: boolean;
	judge_type: TribunalJudgeType;
	feedback_summary?: string;
	file_path?: string;
	iteration_id?: string;
	judge_id?: string;
	judge_model_id?: string;
	criteria_evaluated?: string[];
	criterion_scores?: Record<string, number>;
	strengths_count?: number;
	weaknesses_count?: number;
	confidence?: number;
}

export interface TribunalMetaStartPayload {
	task_id: string;
	iteration_id: string;
	meta_model_id?: string;
	verdicts_reviewed?: number;
}

export interface TribunalMetaCompletePayload {
	task_id: string;
	verdict_quality: "sound" | "questionable" | "biased";
	bias_detected: boolean;
	override_recommendation?: "accept" | "reject" | "re-evaluate";
	iteration_id?: string;
	bias_types?: TribunalBiasType[];
	confidence?: number;
	meta_model_id?: string;
}

export interface TribunalJurorRef {
	judge_id: string;
	judge_type: TribunalJudgeType;
	model_id?: string;
}

export interface TribunalJuryEmpaneledPayload {
	task_id: string;
	iteration_id: string;
	judges: TribunalJurorRef[];
	panel_size?: number;
}

export interface TribunalJudgeScore {
	judge_id: string;
	score: number;
}

export interface TribunalConsensusReachedPayload {
	task_id: string;
	iteration_id: string;
	aggregated_score: number;
	passed: boolean;
	aggregation_method: TribunalAggregationMethod;
	judges: TribunalJudgeScore[];
}

export interface TribunalDissentingJudge {
	judge_id: string;
	score: number;
	passed: boolean;
}

export interface TribunalDissentRecordedPayload {
	task_id: string;
	iteration_id: string;
	disagreement_score: number;
	judges: TribunalDissentingJudge[];
	resolution?: "meta_override" | "majority" | "re-evaluate" | "escalate";
}

export interface TribunalGatePassedPayload {
	task_id: string;
	iteration_id: string;
	final_score: number;
	iteration_number?: number;
	judges_consulted?: number;
}

export interface TribunalGateBlockedPayload {
	task_id: string;
	iteration_id: string;
	reason:
		| "low_score"
		| "meta_override"
		| "bias_detected"
		| "dissent_unresolved"
		| "criterion_floor";
	final_score?: number;
	iteration_number?: number;
	will_retry?: boolean;
	retry_iteration_number?: number;
	failed_criterion?: string;
}

export interface TribunalGateSkippedPayload {
	reason:
		| "disabled"
		| "no_project_context"
		| "no_transcript"
		| "empty_transcript"
		| "no_file_changes"
		| "claude_unavailable"
		| "judge_timeout"
		| "judge_error"
		| "judge_no_response"
		| "judge_unparseable";
}

/**
 * The Stop gate could not reach a verdict. These reasons used to ride on
 * `tribunal.gate.skipped`, which a type-only consumer reads as the gate
 * choosing to do nothing (ONL-192). They remain accepted there, deprecated,
 * so events from older emitters still validate.
 */
export interface TribunalGateErroredPayload {
	reason:
		| "claude_unavailable"
		| "judge_timeout"
		| "judge_error"
		| "judge_no_response"
		| "judge_unparseable";
}

/**
 * The Stop-time nudge suggested /tribunal. It makes no model call; this is
 * the record that it spoke, and why.
 */
export interface TribunalNudgeShownPayload {
	trigger: "size" | "sensitive" | "grew";
	session_files: number;
	/** Worktree-relative, at most 20. */
	sensitive_files: string[];
}

/**
 * The Stop-time nudge stayed quiet, at most once per session per reason.
 * There is no `disabled`: that is read from config.
 */
export interface TribunalNudgeSkippedPayload {
	reason:
		| "gate_enabled"
		| "no_project_context"
		| "no_transcript"
		| "tribunal_ran"
		| "below_threshold"
		| "unchanged";
}

export interface WardenThreatDetectedPayload {
	source_type: "web_fetch" | "file_read";
	threat_type:
		| "prompt_injection"
		| "instruction_override"
		| "credential_exfiltration"
		| "command_injection"
		| "social_engineering";
	confidence: number;
	source_url?: string;
	source_path?: string;
	snippet?: string;
}

export interface WardenThreatClearedPayload {
	source_type: "web_fetch" | "file_read";
	cleared_by?: "timeout" | "user_override" | "subsequent_scan_clean";
}

export interface WardenGateBlockedPayload {
	blocked_operation: "tool.file.write" | "tool.file.edit" | "tool.shell.exec";
	threat_source_type: "web_fetch" | "file_read";
}

export type CustomsTool = "Bash" | "WebFetch";

export type CustomsSecretKind =
	| "aws_access_key_id"
	| "github_token"
	| "anthropic_key"
	| "openai_key"
	| "bearer_token";

// Kind and host only. A customs event about a possible leak must never carry
// the secret, the command, or the URL path.
export interface CustomsEgressFlaggedPayload {
	tool: CustomsTool;
	kinds: CustomsSecretKind[];
	// Empty when customs could not read a host, which is itself a reason to ask.
	hosts: string[];
	// "none" for a record-only kind (bearer_token by default): seen, not gated.
	decision: "ask" | "deny" | "none";
}

export interface CustomsEgressAllowedPayload {
	tool: CustomsTool;
	kinds: CustomsSecretKind[];
	hosts: string[];
}

export interface CustomsCheckFailedPayload {
	// Absent when the hook input itself could not be parsed.
	tool?: CustomsTool;
	stage: "input" | "detect" | "destination" | "config" | "destructive";
}

export type CustomsDestructiveAction = "force_push" | "reset_hard" | "rm_rf";

export type CustomsDestructiveReason =
	| "default_branch"
	| "protected_branch"
	| "unknown_target"
	| "dirty_tree"
	| "unpushed_commits"
	| "unexpanded"
	| "home_or_root"
	| "outside_project"
	| "project_root"
	| "git_dir";

// Action and reason only. A destructive-gate event must never carry the path,
// branch name or command text that triggered it.
export interface CustomsDestructiveFlaggedPayload {
	action: CustomsDestructiveAction;
	reason: CustomsDestructiveReason;
	decision: "ask" | "deny";
}

export interface CustomsDestructivePassedPayload {
	action: CustomsDestructiveAction;
}

export type CompassToolName = "Write" | "Edit" | "MultiEdit" | "Bash";

export type CompassPrimaryConcern =
	| "scope"
	| "target"
	| "context"
	| "destructive"
	| "none";

export type CompassSkipReason =
	| "skip_sentinel"
	| "skip_glob"
	| "dir_plus_stem_cooldown"
	| "turn_budget_exhausted"
	| "insufficient_context"
	| "reply_to_question_pattern"
	| "sampler_error"
	| "circuit_open"
	| "evaluator_budget_exhausted";

export interface CompassCheckPassedPayload {
	confidence: number;
	stddev: number;
	file_path: string;
	tool_name: CompassToolName;
	had_prior_turn?: boolean;
	sample_count?: number;
}

/**
 * Why a write was denied. `sampler_error` is the case that carries no
 * measurement; the other three are thresholds the gate actually distinguishes.
 */
export type CompassFailReason =
	| "low_confidence"
	| "high_stddev"
	| "low_confidence_and_high_stddev"
	| "sampler_error";

export interface CompassCheckFailedPayload {
	/**
	 * `null` when the evaluator failed and no measurement exists. Required, so
	 * the key is always present — `0` would assert a measured zero confidence,
	 * which is a different and stronger claim than "not measured".
	 * See ecosystem-449.52.
	 */
	confidence: number | null;
	/** `null` when the evaluator failed and no measurement exists. */
	stddev: number | null;
	file_path: string;
	reason?: CompassFailReason;
	tool_name?: CompassToolName;
	primary_concern?: CompassPrimaryConcern;
	had_prior_turn?: boolean;
	sample_count?: number;
}

export interface CompassCheckSkippedPayload {
	reason: CompassSkipReason;
	file_path?: string;
	tool_name?: CompassToolName;
}

export interface CompassCheckOverriddenPayload {
	file_path: string;
	user_acknowledgment: true;
	confidence?: number;
	stddev?: number;
}

/**
 * The evaluators produced no usable measurement. Used to be reported as
 * `compass.check.skipped` when the error policy allowed the call and as
 * `compass.check.failed` when it denied it (ONL-192).
 */
export interface CompassCheckErroredPayload {
	reason: "sampler_error";
	file_path: string;
	/** Whether the error policy denied the tool call: true is fail-closed. */
	blocked: boolean;
	tool_name?: CompassToolName;
}

export interface CompassCheckCanceledPayload {
	file_path: string;
	confidence?: number;
	stddev?: number;
}

export interface ScribeDistillCompletePayload {
	session_id: string;
	captures_processed: number;
	artifacts_produced: number;
}

export type ScribeDistillSkipReason =
	| "no_transcript"
	| "below_min_turns"
	| "no_new_turns"
	| "already_running";

export interface ScribeDistillSkippedPayload {
	reason: ScribeDistillSkipReason;
	/** Turns counted at the moment the decision was made. */
	turn_count?: number;
	/**
	 * Turn count recorded by the previous successful distillation. Present on
	 * no_new_turns, which is the only reason that consults it.
	 */
	last_distilled_turns?: number;
	/**
	 * The turn count this decision was compared against: min_turns for
	 * below_min_turns, last_distilled_turns + redistill_min_new_turns for
	 * no_new_turns. Carried so the event explains itself without the reader
	 * having to resolve the config that was live at the time.
	 */
	threshold?: number;
}

export type ScribeDistillErrorReason =
	| "extraction_failed"
	| "output_dir_unwritable"
	| "write_failed";

/**
 * A pass that set out to write an intent document and did not. A deliberate
 * decline is scribe.distill.skipped instead (ONL-120).
 */
export interface ScribeDistillErroredPayload {
	reason: ScribeDistillErrorReason;
}

export interface PromptRuleMatchedPayload {
	rule_id: string;
	match_type: "regex" | "vocabulary" | "semantic";
	trigger_source: "prompt" | "command" | "file_path";
	rule_name?: string;
}

export interface PromptRuleAppliedPayload {
	rule_id: string;
	rule_name?: string;
	guidance_chars?: number;
}

export type CartographerFindingType =
	| "contradiction"
	| "stale_ref"
	| "dead_rule"
	| "scope_collision"
	| "undocumented_entity";

export type CartographerTrigger =
	| "session_start_first_run"
	| "session_start_interval"
	| "post_tool_use"
	| "manual";

export interface CartographerAuditCompletePayload {
	audit_id: string;
	new_finding_count: number;
	total_finding_count: number;
	/** Findings this run retired. Absent when the run could not evaluate resolution. */
	resolved_finding_count?: number;
	duration_ms?: number;
	trigger?: CartographerTrigger;
}

export interface CartographerIssueFoundPayload {
	audit_id: string;
	/**
	 * Delivery is at-least-once: consumers must deduplicate on this value.
	 * A re-emitted finding carries the same hash.
	 */
	finding_hash: string;
	finding_type: CartographerFindingType;
	severity: "error" | "warning" | "info";
	/** One entry, or two when the finding relates a pair of files. */
	affected_files: string[];
	summary?: string;
}

/**
 * A finding a full audit stopped observing, and therefore retired.
 *
 * Emitted only by a run that looked everywhere. A targeted audit sees a single
 * file and a run with a failed phase sees an incomplete corpus, so neither can
 * treat a finding's absence as evidence its drift is gone.
 */
export interface CartographerIssueResolvedPayload {
	audit_id: string;
	/**
	 * The hash the cartographer.issue.found event carried, so a consumer can
	 * close the finding it opened. The envelope timestamp is the resolution
	 * time.
	 */
	finding_hash: string;
}

export type GovernorEstimationMethod = "tiktoken" | "char_ratio" | "tier_table";

export interface GovernorGateCheckedPayload {
	session_id: string;
	agent_id: string;
	agent_type: string;
	decision: "allow" | "block";
	estimated_tokens: number;
	tokens_available: number;
	estimation_method: GovernorEstimationMethod;
	safety_margin: number;
	reason?: "budget_exceeded" | "ceiling_exceeded" | "lock_timeout";
}

type GovernorCallActuals = {
	actual_tokens: number;
	tokens_returned_to_pool: number;
	estimation_error_pct?: number;
	cost_usd_actual?: number;
};

export type GovernorCallRecordedPayload = {
	session_id: string;
	agent_id: string;
	agent_type: string;
	estimated_tokens: number;
	cost_usd_estimated: number;
	duration_ms: number;
} & (
	| GovernorCallActuals
	| {
			actual_tokens?: never;
			tokens_returned_to_pool?: never;
			estimation_error_pct?: never;
			cost_usd_actual?: never;
	  }
);

export interface GovernorLedgerWriteFailedPayload {
	session_id: string;
	agent_id: string;
	error: string;
	retry_count: number;
	ledger_poisoned: boolean;
	unrecorded_tokens: number;
}

export interface GovernorChildAllocatedPayload {
	session_id: string;
	parent_agent_id: string;
	child_agent_id: string;
	child_agent_type: string;
	tokens_allocated: number;
	cost_usd_allocated: number;
	tokens_remaining_after_allocation: number;
	conservation_check_passed: boolean;
}

export interface GovernorChildReturnedPayload {
	session_id: string;
	parent_agent_id: string;
	child_agent_id: string;
	tokens_allocated: number;
	tokens_consumed: number;
	tokens_returned: number;
}

export interface GovernorLockStaleClearedPayload {
	lock_path: string;
	lock_age_seconds: number;
	pid_verified_dead: boolean;
}

export type GovernorDimension =
	| "cost_usd"
	| "tokens"
	| "api_calls"
	| "wall_clock_seconds";

export interface GovernorBudgetWarningPayload {
	budget_usd: number;
	spent_usd: number;
	threshold_pct: number;
	session_id: string;
	dimension: GovernorDimension;
	remaining_usd?: number;
	tokens_budget?: number;
	tokens_spent?: number;
	api_calls_budget?: number;
	api_calls_spent?: number;
}

export interface GovernorBudgetExceededPayload {
	budget_usd: number;
	spent_usd: number;
	blocked_operation: string;
	session_id: string;
	agent_id: string;
	dimension: GovernorDimension;
	estimated_call_cost: number;
	ceiling_type: "session" | "global" | "per_call";
}

export interface GovernorSessionCompletePayload {
	total_cost_usd: number;
	budget_usd: number;
	under_budget: boolean;
	session_id: string;
	total_tokens: number;
	total_api_calls: number;
	duration_ms: number;
	calls_blocked: number;
	calls_warned: number;
	ledger_poisoned: boolean;
	cost_by_plugin?: Record<string, number>;
	estimation_accuracy_pct?: number;
}

export interface BursarSessionRecordedPayload {
	project_key: string;
	session_id: string;
	governor_present: boolean;
	cost_usd?: number;
	tokens?: number;
	api_calls?: number;
	model?: string;
}

export interface BursarRollupSurfacedPayload {
	project_key: string;
	window: "rolling_7d" | "calendar_week";
	total_cost_usd: number;
	session_count: number;
	total_tokens: number;
	sessions_with_cost: number;
	window_start?: string;
}

export interface BursarRollupSkippedPayload {
	reason: "disabled" | "no_data" | "error";
	project_key?: string;
}

/**
 * A change attributed to the session that made it, or (ONL-26) one no session
 * can be shown to have made. An unknown record carries the observing session
 * in its own field and no `session_id`, so it never names the observer as the
 * author.
 */
export type LineageChangeRecordedPayload = LineageChangeRecordedBase &
	(
		| {
				session_id: string;
				authorship?: "session";
		  }
		| {
				session_id?: never;
				authorship: "unknown";
				/**
				 * `predates_call`: the file changed before the command whose
				 * hook observed it had started.
				 */
				authorship_reason: "predates_call";
				observed_by_session_id: string;
		  }
	);

export interface LineageChangeRecordedBase {
	project_key: string;
	file_path: string;
	tool: "Edit" | "Write" | "MultiEdit" | "Bash";
	operation: "create" | "overwrite" | "edit" | "multi_edit" | "shell_edit";
	change_id?: string;
	turn?: number;
	tool_use_id?: string;
	agent_type?: string;
	lines_added?: number;
	lines_removed?: number;
	bytes?: number;
	edit_count?: number;
	content_sha256?: string;
	provenance_kind?: "authored" | "tool_generated";
	content_scope?: "delta" | "cumulative";
}

export interface LineageQueryAnsweredPayload {
	project_key: string;
	file_path: string;
	matches: number;
	query?: string;
	line?: number;
	resolved_via?: "historian" | "transcript" | "none";
}

/** Which tip a survival measurement checked lines against. */
export type LineageSurvivalReference = "default_branch" | "head";

/**
 * What became of a change, once. `not_landed` belongs beside the survival
 * share, never inside it: it mixes scratch work, abandoned work and branches
 * open longer than the landing window.
 */
export type LineageSurvivalOutcome =
	| "measured"
	| "file_deleted"
	| "no_measurable_lines"
	| "not_landed"
	| "path_unresolved";

/**
 * How many of one change's added lines are still in the file at the tip of
 * the default branch, at least D days later (ONL-385). Counts, enums and an
 * id - never a path, a snippet or a line.
 *
 * lineage guarantees lines_surviving <= lines_measured; JSON Schema cannot
 * express it.
 */
export interface LineageSurvivalMeasuredPayload {
	project_key: string;
	/** ULID of the ledger record. Each change gets exactly one event. */
	change_id: string;
	tool: "Edit" | "Write" | "MultiEdit" | "Bash";
	scope: "exact" | "delta" | "cumulative" | "unknown";
	reference: LineageSurvivalReference;
	days_elapsed: number;
	outcome: LineageSurvivalOutcome;
	/** The ledger's count, from the full text before the snippet cap. */
	lines_added: number;
	lines_measured: number;
	lines_surviving: number;
	lines_excluded: {
		trivial: number;
		redacted: number;
		preexisting: number;
		repeated: number;
	};
	snippet_truncated: boolean;
}

export type LineageSurvivalStopReason =
	| "caught_up"
	| "budget"
	| "event_cap"
	| "no_ledger"
	| "no_reference"
	| "error";

/** One survival scan, emitted on every run including empty ones. */
export interface LineageSurvivalScannedPayload {
	project_key: string;
	reference: LineageSurvivalReference;
	days: number;
	records_considered: number;
	/** lineage.survival.measured events this run emitted. */
	measured: number;
	/** Changes waiting to land after this run. */
	held: number;
	/** Held changes that reached a final outcome this run. */
	released: number;
	skipped: {
		unknown_author: number;
		tool_generated: number;
		generated_file: number;
		backfill: number;
	};
	lines_added: number;
	lines_measured: number;
	backlog_remaining: number;
	budget_ms: number;
	elapsed_ms: number;
	stop_reason: LineageSurvivalStopReason;
}

/**
 * Why no suite ran, or why one that started scored nothing. Without this the
 * only signal is the *absence* of `echo.suite.started`, which cannot
 * distinguish "nothing was dirty" from "everything dirty was already scored"
 * from "the hook never fired". `content_unchanged` is the case the
 * ecosystem-449.40 content-hash filter created. See ecosystem-449.52.
 *
 * The first three are decided *before* a suite starts. The last two close one
 * that already did: `all_suppressed` when every file was already scored from
 * identical bytes by a concurrent session (the ecosystem-449.46 check), and
 * `no_scorable_files` when every judge call returned nothing usable. Before
 * ONL-101 both exited silently, leaving a started suite with no terminator.
 */
export type EchoSuiteSkipReason =
	| "no_changes"
	| "no_watched_changes"
	| "content_unchanged"
	| "all_suppressed"
	| "no_scorable_files";

export interface EchoSuiteSkippedPayload {
	reason: EchoSuiteSkipReason;
	/**
	 * The suite this terminates, when one had already started. Absent for the
	 * three pre-start reasons, which are emitted before a suite_id is minted.
	 */
	suite_id?: string;
	/** Watched files examined before the decision to skip. */
	considered_count?: number;
	changed_file?: string;
}

export interface EchoSuiteStartedPayload {
	suite_id: string;
	test_count: number;
	suite_name?: string;
	trigger?: "config_change" | "manual" | "file_change";
	changed_file?: string;
}

type EchoSuiteDrift = {
	baseline_score: number;
	score_after: number;
	drift: number;
	drift_threshold: number;
};

export type EchoSuiteCompletePayload = {
	suite_id: string;
	test_count: number;
	improved: number;
	degraded: number;
	neutral: number;
	merge_recommended?: boolean;
	duration_ms?: number;
} & (
	| EchoSuiteDrift
	| {
			baseline_score?: never;
			score_after?: never;
			drift?: never;
			drift_threshold?: never;
	  }
);

export interface EchoRegressionDetectedPayload {
	suite_id: string;
	test_id: string;
	score_before: number;
	score_after: number;
	test_name?: string;
	delta?: number;
	confidence?: number;
}

export interface EchoImprovementDetectedPayload {
	suite_id: string;
	test_id: string;
	score_before: number;
	score_after: number;
	test_name?: string;
	delta?: number;
	confidence?: number;
}

/**
 * Which classes of signal a weekly brief reasoned over.
 *
 * Buckets, not one value per plugin. A brief distinguishes a blocked gate from
 * a failed check from budget pressure; it does not need the value to say which
 * plugin did the blocking, because the synthesis prompt reads the event types
 * themselves. And a bucket survives a new plugin where a per-plugin value
 * cannot - one added to an existing bucket needs no schema release before
 * counsel can report it.
 *
 * - `gate_blocks`   compass, warden, tribunal
 * - `verification`  inspector, assayer, echo
 * - `memory`        librarian, curator, historian, scribe
 * - `cost`          governor, bursar
 * - `provenance`    lineage, cartographer
 * - `onlooker_events` the substrate's own: session, tool, skill, task, memory
 *
 * Replaces an earlier per-plugin set whose `sentinel_audit`,
 * `oracle_calibrations` and `meridian_reliance` named plugins that were never
 * built, and which left every real plugin but three falling through to
 * `onlooker_events`. No stored event carried any of the six retired values.
 */
export type CounselSource =
	| "onlooker_events"
	| "gate_blocks"
	| "verification"
	| "memory"
	| "cost"
	| "provenance";

export interface CounselBriefGeneratedPayload {
	period_start: string;
	period_end: string;
	recommendation_count: number;
	sources_consulted?: CounselSource[];
}

export type ArtifactPlugin = "scribe" | "archivist" | "librarian" | "counsel";

export interface ArtifactReadyPayload {
	plugin: ArtifactPlugin;
	artifact_kind: string;
	artifact_path: string;
	artifact_title: string;
}

/** A plugin's configured watch patterns match nothing in this repository.
 *
 * Distinct from "nothing changed this turn": this is a property of repo plus
 * config, so it is a misconfiguration signal rather than a per-turn no-op. */
export interface WatchUnmatchedPayload {
	plugin: "echo" | "cartographer";
	/** Dotted config path, e.g. "echo.watch_paths". */
	config_key: string;
	patterns: string[];
	candidates_scanned?: number;
	project_key?: string;
}

/**
 * The four classifications used by the typed auto-memory store. Shared between
 * the substrate-level memory.recalled event and librarian's classifier output.
 */
export type MemoryType = "user" | "feedback" | "project" | "reference";

export interface MemoryRecalledPayload {
	project_key: string;
	memory_file: string;
	memory_type: MemoryType;
	recall_position?: number;
}

/**
 * Alias kept for ergonomics: librarian.candidate.proposed events are
 * conceptually "classify this artifact into a MemoryType", so naming the
 * alias librarian-side reads better at the call site.
 */
export type LibrarianMemoryType = MemoryType;

export type LibrarianConflictState =
	| "none"
	| "duplicate"
	| "merge_candidate"
	| "conflict_candidate";

export interface LibrarianScanStartedPayload {
	trigger: "session_end" | "manual" | "bootstrap";
	last_scan_at?: string;
	artifact_count_in_window?: number;
}

export interface LibrarianScanCompletePayload {
	/**
	 * `budget_exceeded` means the scan abandoned classification to stay inside
	 * the SessionEnd budget. Retained artifacts are reconsidered on a later
	 * scan, so it is a deferral rather than a loss.
	 *
	 * `empty` means classification ran and proposed nothing, which is a
	 * different claim from `skipped`: a skipped scan never reached
	 * classification, so it was never a chance to write. The two were
	 * indistinguishable while the no-new-artifacts bail also reported `empty`.
	 */
	outcome: "ok" | "empty" | "skipped" | "budget_exceeded";
	/**
	 * `no_new_artifacts` means archivist produced nothing since the last
	 * watermark, so the scan ended before classification.
	 */
	skip_reason?:
		| "archivist_not_present"
		| "memory_path_unresolved"
		| "disabled"
		| "no_new_artifacts";
	candidates_proposed?: number;
	candidates_dropped?: number;
	/**
	 * Artifacts the lesson transform did not reach before its aggregate budget
	 * ran out. Distinct from `outcome`: the scan itself completed and only that
	 * stage truncated, so a nonzero value can accompany `ok` or `empty`.
	 */
	lessons_skipped?: number;
	duration_ms: number;
	artifact_count_in_window?: number;
}

export interface LibrarianCandidateProposedPayload {
	proposal_id: string;
	memory_type: LibrarianMemoryType;
	classifier_confidence: number;
	conflict_state: LibrarianConflictState;
	source_artifact_ids?: string[];
}

export interface LibrarianCandidateDroppedPayload {
	reason:
		| "duplicate"
		| "low_confidence"
		| "classified_null"
		| "filter_marker_missing"
		/** No markers were configured to match against — a fault, not a verdict. */
		| "filter_markers_unavailable"
		| "filter_repetition_missing"
		| "filter_drop_pattern"
		| "detail_too_short"
		/** The fault backlog outgrew the retry ceiling and was abandoned. */
		| "retry_cap_exceeded";
	source_artifact_id?: string;
}

/**
 * A classifier call that returned nothing, so no verdict exists for this
 * artifact. Recorded as `librarian.candidate.dropped` with `classified_null`
 * before ONL-192, which claimed a judgment nobody made.
 */
export interface LibrarianClassifierErroredPayload {
	reason: "no_response";
	source_artifact_id?: string;
}

export interface LibrarianProposalAcceptedPayload {
	proposal_id: string;
	final_filename: string;
	accepted_via: "manual" | "auto";
}

export interface LibrarianProposalRejectedPayload {
	proposal_id: string;
	reason?: string;
}

export interface LibrarianProposalMergedPayload {
	proposal_id: string;
	merged_into_filename: string;
}

export interface LibrarianProposalSupersededPayload {
	proposal_id: string;
	superseded_filename: string;
}

export interface LibrarianTombstoneCreatedPayload {
	body_hash: string;
	original_filename?: string;
}

/**
 * Emitted where `lessons/` is actually written, which is the promotion step and
 * not session end. Distinguishes "wrote a lesson" from "ran a scan": the three
 * `librarian.scan.*` types report on the scan, so without this a consumer can
 * never open a write axis for librarian.
 *
 * `outcome` is approved|rejected because that is the status vocabulary
 * `librarian_lesson_promote` branches on. `declined.jsonl` is the file a
 * rejected lesson lands in, not a status.
 */
export interface LibrarianLessonPromotedPayload {
	lesson_id: string;
	outcome: "approved" | "rejected";
	duration_ms: number;
	/**
	 * True when the lesson went to the veto-window hold instead of straight to
	 * `approved/`. Only a model-asserted approval is held.
	 */
	held?: boolean;
}

/**
 * The unattended stage asking a model to justify a parked lesson as
 * version-independent. A lesson that was not parked is never asked, so it
 * emits nothing. The refusal reason stays on the proposal; only whether one
 * was given rides here.
 */
export interface LibrarianLessonAssertedPayload {
	lesson_id: string;
	outcome: "asserted" | "refused" | "unavailable";
	reason_given?: boolean;
}

/**
 * The unattended stage checking its own version-independence justification
 * before the jury (ONL-311). A failure leaves the lesson pending and is never
 * a decline. The reason stays on the proposal; only whether one was given
 * rides here.
 *
 * @deprecated Retired before any emitter shipped it. The self-check was
 * measured as unable to separate vetoed lessons from approved ones, and it
 * did not ship (ONL-311). Nothing emits this event.
 */
export interface LibrarianLessonSelfCheckedPayload {
	lesson_id: string;
	outcome: "passed" | "failed" | "unavailable";
	reason_given?: boolean;
}

export type LibrarianUnjudgedReason =
	| "panel_mismatch"
	| "criterion_unscored"
	| "coverage_below_min";

/**
 * A jury verdict, attended or unattended. `unjudged` records no verdict and
 * leaves the lesson confirmed, so an unattended scan re-bills it. `juried` is
 * false for a private lesson, which passes without a panel.
 */
export interface LibrarianLessonJudgedPayload {
	lesson_id: string;
	outcome: "approved" | "rejected" | "unjudged";
	asserted_by: "model" | "human";
	juried: boolean;
	unjudged_reason?: LibrarianUnjudgedReason;
	aggregate_score?: number;
}

/** A held lesson swept out of its veto window into `approved/`. */
export interface LibrarianLessonShippedPayload {
	lesson_id: string;
	held_ms?: number;
}

/** A held lesson removed before its window elapsed. */
export interface LibrarianLessonVetoedPayload {
	lesson_id: string;
	reason_given: boolean;
}

/**
 * A person kept a lesson local (ONL-315): its claim and rationale went to the
 * typed memory store as an accepted proposal instead of being shared.
 */
export interface LibrarianLessonKeptLocalPayload {
	lesson_id: string;
	/** The proposal written from the lesson, accepted in the same step. */
	proposal_id: string;
	memory_type: "user" | "feedback" | "project" | "reference";
}

export type CueTool = "Edit" | "Write" | "MultiEdit" | "NotebookEdit" | "Bash";

/**
 * A lesson was shown to the agent because one of its triggers matched
 * (ONL-353). Ids only: a showing record must never carry the path or the
 * command that matched.
 */
export interface CueLessonShownPayload {
	/** ULID of the lesson shown. */
	lesson_id: string;
	/** ULID of the trigger whose match put the lesson in front of the agent. */
	trigger_id: string;
	/** The trigger's revision at the time, so the showing survives an edit. */
	trigger_revision: number;
	tool: CueTool;
}

/** Why a cue window closed. */
export type CueWindowCloseReason =
	| "call_limit"
	| "compacted"
	| "session_end"
	| "swept";

/**
 * The calls that followed a showing (ONL-383): the next `window_calls` Edit,
 * Write, MultiEdit, NotebookEdit and Bash calls, counted. Observations, not
 * the lesson's effect - a rematch is re-exposure, often the agent following
 * the lesson, and there is no unshown comparison group. Ids and counts only.
 *
 * cue guarantees rematch_failures <= rematches <= calls_observed and
 * rematch_failures <= failures <= calls_observed <= window_calls; JSON Schema
 * cannot express those.
 */
export interface CueWindowClosedPayload {
	/** ULID of the lesson whose showing opened the window. */
	lesson_id: string;
	/** ULID of the trigger whose match showed the lesson. */
	trigger_id: string;
	trigger_revision: number;
	/** The window's length in hooked calls, as configured when it opened. */
	window_calls: number;
	/** Hooked calls after the showing, at most window_calls. */
	calls_observed: number;
	/** Calls that matched any of the lesson's triggers again. */
	rematches: number;
	/** Rematches that ended in PostToolUseFailure. */
	rematch_failures: number;
	/** All failed hooked calls in the window: the base for rematch_failures. */
	failures: number;
	close_reason: CueWindowCloseReason;
}

/**
 * One unattended stage's totals. Emitted only when lesson_auto is enabled, so
 * its absence on a scan means the stage did not run.
 */
export interface LibrarianAutojuryCompletePayload {
	asserted: number;
	refused: number;
	unavailable: number;
	juried: number;
	deferred_by_cap: number;
	/** Absent from emitters older than ONL-311. */
	self_check_failed?: number;
	duration_ms: number;
}

export type CuratorScanMode = "cheap" | "llm" | "manual";

export interface CuratorScanStartedPayload {
	mode: CuratorScanMode;
}

export interface CuratorScanCompletePayload {
	mode: CuratorScanMode;
	outcome: "ok" | "skipped";
	skip_reason?:
		| "over_budget"
		| "llm_interval_not_elapsed"
		| "disabled"
		| "recent_session_skip";
	findings_new: number;
	findings_resolved: number;
	duration_ms: number;
	pairs_evaluated?: number;
}

/**
 * The scan could not run. Ends a scan in place of `curator.scan.complete`,
 * which reported this as `outcome: "skipped"` with no skip_reason before
 * ONL-192.
 */
export interface CuratorScanErroredPayload {
	mode: CuratorScanMode;
	/** curator could not work out where the memory store lives. */
	reason: "memory_path_unresolved";
}

export interface CuratorFindingDateDecayedPayload {
	finding_id: string;
	memory_file: string;
	matched_phrase: string;
	days_past: number;
}

export interface CuratorFindingPathBrokenPayload {
	finding_id: string;
	memory_file: string;
	broken_path: string;
}

export interface CuratorFindingSymbolMissingPayload {
	finding_id: string;
	memory_file: string;
	symbol: string;
}

export interface CuratorFindingUrlUncheckedPayload {
	finding_id: string;
	memory_file: string;
	url_host: string;
}

export interface CuratorFindingUnusedLowSignalPayload {
	finding_id: string;
	memory_file: string;
	window_days: number;
}

export interface CuratorFindingContradictionPayload {
	finding_id: string;
	memory_a: string;
	memory_b: string;
	rationale: string;
}

export interface CuratorFindingRedundantPairPayload {
	finding_id: string;
	memory_a: string;
	memory_b: string;
	rationale: string;
}

export interface CuratorFindingBrokenIndexPayload {
	finding_id: string;
	referenced_file: string;
}

export interface CuratorFindingOrphanedMemoryPayload {
	finding_id: string;
	memory_file: string;
}

export interface CuratorFindingAcknowledgedPayload {
	finding_id: string;
}

export interface CuratorFindingResolvedPayload {
	finding_id: string;
	action: "prune" | "edit" | "reclassify" | "defer";
}

export type HistorianEmbedderBackend = "ollama" | "fastembed" | "remote";

export interface HistorianIndexingStartedPayload {
	session_id: string;
	transcript_chars: number;
}

export interface HistorianIndexingCompletePayload {
	outcome: "ok" | "skipped";
	/**
	 * Why nothing was indexed.
	 *
	 * `transcript_path_absent` and `transcript_file_missing` split the older
	 * `transcript_unavailable`, which collapsed two causes with different
	 * fixes: a SessionEnd payload carrying no `transcript_path` at all, versus
	 * a path that was supplied with no file at it. ONL-121 could not tell them
	 * apart after the fact. `transcript_unavailable` is retained so historical
	 * events stay valid; new emissions use one of the specific two.
	 */
	skip_reason?:
		| "too_short"
		| "embedder_unavailable"
		| "disabled"
		| "transcript_unavailable"
		| "transcript_path_absent"
		| "transcript_file_missing";
	chunks_indexed?: number;
	chunks_dropped?: number;
	/** Chunks written with a vector. */
	chunks_embedded?: number;
	/**
	 * Chunks written without a vector. The retriever is embedding-only, so
	 * these are persisted and unreachable. ONL-123: this count was previously
	 * knowable only by reading the store, which is how an index that silently
	 * lost its largest chunks kept reporting `outcome: "ok"`.
	 */
	chunks_unembedded?: number;
	duration_ms: number;
}

export interface HistorianChunkSanitizedPayload {
	chunk_id: string;
	redaction_count: number;
}

export interface HistorianChunkDroppedPayload {
	reason: "skip_marker" | "never_index_path";
}

export interface HistorianEmbedderUnavailablePayload {
	backend: HistorianEmbedderBackend;
	error_summary?: string;
}

/**
 * An embedder that was reachable but failed on the actual embed calls.
 *
 * Distinct from `historian.embedder.unavailable`, which reports that the
 * *probe* failed so no embed was attempted at all. Before ONL-123 all nine
 * failure paths returned an empty string and emitted nothing, so a request
 * that timed out and one that was never made looked identical in the log.
 *
 * Aggregated per indexing run rather than per chunk: the SessionEnd hook runs
 * against a ~1500ms budget and per-chunk emission would spend it.
 */
export interface HistorianEmbedderFailedPayload {
	backend: HistorianEmbedderBackend;
	/** The most common failure reason across the run. */
	reason:
		| "no_curl"
		| "payload_build_failed"
		| "timeout"
		| "http_error"
		| "request_failed"
		| "empty_response"
		| "no_embedding_field"
		| "malformed_vector"
		| "oversized"
		| "backend_unsupported";
	attempted: number;
	failed: number;
	error_summary?: string;
}

export interface HistorianRetrievalStartedPayload {
	prompt_chars: number;
	/** Query length as fitted to max_input_chars, decided before the embed is attempted; present even if the embed never happens. Absent when the whole prompt fit. */
	embed_chars?: number;
}

export interface HistorianRetrievalCompletePayload {
	outcome: "surfaced" | "empty" | "skipped";
	skip_reason?:
		| "cooldown"
		| "budget"
		| "short_prompt"
		| "disabled"
		/** The probe failed, so no embed was attempted. */
		| "embedder_unavailable"
		/** The probe passed and the embed call itself failed. */
		| "embed_failed";
	top_similarity?: number;
	candidates_above_floor?: number;
	/** Unembedded chunks that matched by term overlap; counted apart from candidates_above_floor. */
	lexical_candidates?: number;
	/** The query could not be embedded, so the search ran on term overlap alone. */
	query_unembedded?: "embedder_unavailable" | "embed_failed";
	duration_ms?: number;
}

export interface HistorianRetrievalSurfacedPayload {
	chunk_id: string;
	similarity: number;
	age_days: number;
	source_session_id?: string;
	/** vector: cosine match. lexical: term-overlap fallback for a chunk with no embedding. Absent means vector. */
	match?: "vector" | "lexical";
}

export interface HistorianPruneCompletePayload {
	chunks_pruned: number;
	chunks_remaining: number;
}

export interface HistorianPurgeCompletePayload {
	scope: "session" | "date_range" | "all";
	chunks_purged: number;
}

export interface HistorianConfigWarningPayload {
	warning:
		| "remote_egress_not_allowed"
		| "model_mismatch"
		| "embedder_path_changed";
	detail?: string;
}

export type AssayerClaimType =
	| "tests_pass"
	| "build_succeeds"
	| "lint_clean"
	| "types_check"
	| "command_succeeds"
	| "generic";

export interface AssayerAuditStartedPayload {
	audit_id: string;
	claim_count: number;
	trigger?: "stop" | "manual";
	command_count?: number;
}

export interface AssayerClaimContradictedPayload {
	audit_id: string;
	claim: string;
	evidence_command: string;
	claim_type?: AssayerClaimType;
	result_excerpt?: string;
	exit_code?: number;
	confidence?: number;
}

export interface AssayerClaimUnverifiedPayload {
	audit_id: string;
	claim: string;
	claim_type?: AssayerClaimType;
	reason?: "no_matching_command" | "ambiguous" | "no_evidence";
}

export interface AssayerAuditCompletePayload {
	audit_id: string;
	claim_count: number;
	corroborated: number;
	contradicted: number;
	unverified: number;
	verdict?: "clean" | "contradictions_found" | "nothing_to_verify";
	duration_ms?: number;
}

// Bash included because inspector watches shell-shaped edits too: a file
// changed by a heredoc, sed -i or a short script produces no edit tool call
// (ONL-28). Keep in step with the enum in schemas/payload/plugins-ops.json.
export type InspectorToolName = "Write" | "Edit" | "MultiEdit" | "Bash";

export type InspectorCheckKind = "lint" | "typecheck";

export type InspectorSkipReason =
	| "disabled"
	| "excluded_path"
	| "no_extension_match"
	| "not_in_repo"
	| "tool_missing"
	| "timeout"
	| "total_budget_exhausted";

/** Exit 127 (not on PATH) and exit 124 (outlived its per-check limit). */
export type InspectorErrorReason = "tool_missing" | "timeout";

export interface InspectorCheckPassedPayload {
	file_path: string;
	tool_name: InspectorToolName;
	check_name: string;
	check_kind: InspectorCheckKind;
	file_path_relative?: string;
	argv?: string[];
	duration_ms?: number;
	project_key?: string;
}

export interface InspectorCheckFailedPayload {
	file_path: string;
	tool_name: InspectorToolName;
	check_name: string;
	check_kind: InspectorCheckKind;
	exit_code: number;
	file_path_relative?: string;
	argv?: string[];
	duration_ms?: number;
	issue_count?: number | null;
	output_excerpt?: string;
	output_truncated?: boolean;
	project_key?: string;
}

export interface InspectorCheckSkippedPayload {
	file_path: string;
	tool_name: InspectorToolName;
	reason: InspectorSkipReason;
	file_path_relative?: string;
	check_name?: string;
	check_kind?: InspectorCheckKind;
	duration_ms?: number;
	project_key?: string;
}

/**
 * A configured check could not run. Reported as `inspector.check.skipped`
 * before ONL-192, which reads as inspector deciding not to check.
 */
export interface InspectorCheckErroredPayload {
	file_path: string;
	tool_name: InspectorToolName;
	check_name: string;
	check_kind: InspectorCheckKind;
	reason: InspectorErrorReason;
	file_path_relative?: string;
	duration_ms?: number;
	project_key?: string;
}

export interface InspectorRunCompletedPayload {
	file_path: string;
	tool_name: InspectorToolName;
	checks_run: number;
	checks_passed: number;
	checks_failed: number;
	checks_skipped: number;
	/** One per inspector.check.errored. Absent from emitters before ONL-192. */
	checks_errored?: number;
	file_path_relative?: string;
	duration_ms?: number;
	project_key?: string;
}
export interface OnlookerCurrencyCheckedPayload {
	/**
	 * `failed` means the probe could not reach a marketplace origin. The cached
	 * answer is left untouched rather than restamped, so a failed probe never
	 * makes a stale answer look fresh.
	 */
	probe_outcome: "ok" | "failed";
	marketplaces_checked?: number;
	findings_count?: number;
	duration_ms?: number;
}

export interface OnlookerCurrencyFinding {
	reason:
		| "clone_behind"
		| "stale_install"
		| "not_installed"
		| "installed_elsewhere";
	/** The marketplace name for `clone_behind`, otherwise the plugin key. */
	subject: string;
	effective?: string;
	available?: string;
}

export interface OnlookerCurrencyStalePayload {
	findings_count: number;
	/**
	 * Age of the cached answer this event reports. Required, because a currency
	 * claim without its age is precisely how a stale answer gets read as a
	 * current one.
	 */
	answer_age_seconds: number;
	findings?: OnlookerCurrencyFinding[];
}

export interface OnlookerCurrencySkippedPayload {
	/**
	 * Named rather than collapsed to a single skip: "nothing to report" and
	 * "could not check" are opposite conditions that are otherwise
	 * indistinguishable in the log.
	 */
	skip_reason:
		| "cache_fresh"
		| "disabled"
		| "no_manifest"
		| "no_git_context"
		| "budget_exceeded"
		| "probe_failed"
		/**
		 * The cached answer expired and a DETACHED probe is already running,
		 * so this session has no answer yet. Distinct from probe_failed: the
		 * probe has not failed, it has not finished. This is the surfacer's
		 * most common path, and without a value for it the transition emits
		 * nothing at all. See ecosystem-449.60.
		 */
		| "refresh_deferred";
	answer_age_seconds?: number;
}

/**
 * What a plugin's nested `claude -p` call was for. One flat list across
 * plugins; the emitting plugin is the envelope's `plugin`.
 */
export type OnlookerLlmPurpose =
	| "transcript_extract"
	| "claim_extract"
	| "contradiction_scan"
	| "stale_ref_scan"
	| "scope_collision_scan"
	| "intent_eval"
	| "brief_synthesis"
	| "memory_classify"
	| "lesson_transform"
	| "lesson_judge"
	| "intent_document"
	| "stop_judge"
	| "injection_eval"
	| "judge_spread_measure"
	| "pairwise_measure";

/**
 * One nested `claude -p` call. Counts and fixed values only: never the
 * prompt, the response or an error message. A token count is null, not 0,
 * when it is unknown (a call that timed out or was skipped), because 0
 * would read as free.
 */
interface OnlookerLlmCallPayload {
	purpose: OnlookerLlmPurpose;
	/** A model id, `mixed` when a call used more than one, or `unknown`. */
	model: string;
	input: number | null;
	cache_write_5m: number | null;
	cache_write_1h: number | null;
	cache_read: number | null;
	output: number | null;
	turns: number | null;
	/** Wall time of the call, which is what the hook waited for. */
	duration_ms: number;
}

export interface OnlookerLlmCompletedPayload extends OnlookerLlmCallPayload {
	outcome: "ok";
}

export interface OnlookerLlmFailedPayload extends OnlookerLlmCallPayload {
	outcome: "failed" | "timed_out";
}

export interface OnlookerLlmSkippedPayload extends OnlookerLlmCallPayload {
	outcome: "skipped";
}

/** The kinds of pushback attendant's fixed patterns detect (ONL-381). */
export type PushbackKind = "negation" | "stop" | "revert";

export interface AttendantPushbackDetectedPayload {
	kinds: PushbackKind[];
	/** IDs of the rules that matched. Never the prompt text. */
	patterns: (
		| "stop.leading"
		| "negation.leading"
		| "negation.not_that"
		| "negation.dont"
		| "negation.wrong"
		| "revert.undo"
		| "revert.restore"
	)[];
	turn_number: number;
	leading?: boolean;
}

export interface PayloadMap {
	"session.start": SessionStartPayload;
	"session.end": SessionEndPayload;
	"session.compact": SessionCompactPayload;
	"session.prompt": SessionPromptPayload;
	"session.interrupted": SessionInterruptedPayload;
	"permission.prompted": PermissionPromptedPayload;
	"permission.denied": PermissionDeniedPayload;
	"skill.invoked": SkillInvokedPayload;
	"task.start": TaskStartPayload;
	"task.complete": TaskCompletePayload;
	"tool.file.read": ToolFileReadPayload;
	"tool.file.write": ToolFileWritePayload;
	"tool.file.edit": ToolFileEditPayload;
	"tool.shell.exec": ToolShellExecPayload;
	"tool.web.fetch": ToolWebFetchPayload;
	"tool.agent.spawn": ToolAgentSpawnPayload;
	"tool.agent.complete": ToolAgentCompletePayload;
	"tribunal.session.start": TribunalSessionStartPayload;
	"tribunal.session.complete": TribunalSessionCompletePayload;
	"tribunal.session.resolved": TribunalSessionResolvedPayload;
	"tribunal.iteration.start": TribunalIterationStartPayload;
	"tribunal.actor.start": TribunalActorStartPayload;
	"tribunal.actor.complete": TribunalActorCompletePayload;
	"tribunal.judge.start": TribunalJudgeStartPayload;
	"tribunal.verdict": TribunalVerdictPayload;
	"tribunal.meta.start": TribunalMetaStartPayload;
	"tribunal.meta.complete": TribunalMetaCompletePayload;
	"tribunal.jury.empaneled": TribunalJuryEmpaneledPayload;
	"tribunal.consensus.reached": TribunalConsensusReachedPayload;
	"tribunal.dissent.recorded": TribunalDissentRecordedPayload;
	"tribunal.gate.passed": TribunalGatePassedPayload;
	"tribunal.gate.blocked": TribunalGateBlockedPayload;
	"tribunal.gate.skipped": TribunalGateSkippedPayload;
	"tribunal.gate.errored": TribunalGateErroredPayload;
	"tribunal.nudge.shown": TribunalNudgeShownPayload;
	"tribunal.nudge.skipped": TribunalNudgeSkippedPayload;
	"warden.threat.detected": WardenThreatDetectedPayload;
	"warden.threat.cleared": WardenThreatClearedPayload;
	"warden.gate.blocked": WardenGateBlockedPayload;
	"customs.egress.flagged": CustomsEgressFlaggedPayload;
	"customs.egress.allowed": CustomsEgressAllowedPayload;
	"customs.check.failed": CustomsCheckFailedPayload;
	"customs.destructive.flagged": CustomsDestructiveFlaggedPayload;
	"customs.destructive.passed": CustomsDestructivePassedPayload;
	"cue.lesson.shown": CueLessonShownPayload;
	"cue.window.closed": CueWindowClosedPayload;
	"scribe.distill.complete": ScribeDistillCompletePayload;
	"scribe.distill.skipped": ScribeDistillSkippedPayload;
	"scribe.distill.errored": ScribeDistillErroredPayload;
	"prompt_rule.matched": PromptRuleMatchedPayload;
	"prompt_rule.applied": PromptRuleAppliedPayload;
	"governor.gate.checked": GovernorGateCheckedPayload;
	"governor.call.recorded": GovernorCallRecordedPayload;
	"governor.ledger.write_failed": GovernorLedgerWriteFailedPayload;
	"governor.child.allocated": GovernorChildAllocatedPayload;
	"governor.child.returned": GovernorChildReturnedPayload;
	"governor.budget.warning": GovernorBudgetWarningPayload;
	"governor.budget.exceeded": GovernorBudgetExceededPayload;
	"governor.lock.stale_cleared": GovernorLockStaleClearedPayload;
	"governor.session.complete": GovernorSessionCompletePayload;
	"bursar.session.recorded": BursarSessionRecordedPayload;
	"bursar.rollup.surfaced": BursarRollupSurfacedPayload;
	"bursar.rollup.skipped": BursarRollupSkippedPayload;
	"lineage.change.recorded": LineageChangeRecordedPayload;
	"lineage.query.answered": LineageQueryAnsweredPayload;
	"lineage.survival.measured": LineageSurvivalMeasuredPayload;
	"lineage.survival.scanned": LineageSurvivalScannedPayload;
	"echo.suite.started": EchoSuiteStartedPayload;
	"echo.suite.complete": EchoSuiteCompletePayload;
	"echo.suite.skipped": EchoSuiteSkippedPayload;
	"echo.regression.detected": EchoRegressionDetectedPayload;
	"echo.improvement.detected": EchoImprovementDetectedPayload;
	"cartographer.audit.complete": CartographerAuditCompletePayload;
	"cartographer.issue.found": CartographerIssueFoundPayload;
	"cartographer.issue.resolved": CartographerIssueResolvedPayload;
	"counsel.brief.generated": CounselBriefGeneratedPayload;
	"onlooker.artifact.ready": ArtifactReadyPayload;
	"onlooker.watch.unmatched": WatchUnmatchedPayload;
	"memory.recalled": MemoryRecalledPayload;
	"librarian.scan.started": LibrarianScanStartedPayload;
	"librarian.scan.complete": LibrarianScanCompletePayload;
	"librarian.candidate.proposed": LibrarianCandidateProposedPayload;
	"librarian.candidate.dropped": LibrarianCandidateDroppedPayload;
	"librarian.classifier.errored": LibrarianClassifierErroredPayload;
	"librarian.proposal.accepted": LibrarianProposalAcceptedPayload;
	"librarian.proposal.rejected": LibrarianProposalRejectedPayload;
	"librarian.proposal.merged": LibrarianProposalMergedPayload;
	"librarian.proposal.superseded": LibrarianProposalSupersededPayload;
	"librarian.lesson.asserted": LibrarianLessonAssertedPayload;
	"librarian.lesson.self_checked": LibrarianLessonSelfCheckedPayload;
	"librarian.lesson.judged": LibrarianLessonJudgedPayload;
	"librarian.lesson.promoted": LibrarianLessonPromotedPayload;
	"librarian.lesson.shipped": LibrarianLessonShippedPayload;
	"librarian.lesson.vetoed": LibrarianLessonVetoedPayload;
	"librarian.lesson.kept_local": LibrarianLessonKeptLocalPayload;
	"librarian.autojury.complete": LibrarianAutojuryCompletePayload;
	"librarian.tombstone.created": LibrarianTombstoneCreatedPayload;
	"curator.scan.started": CuratorScanStartedPayload;
	"curator.scan.complete": CuratorScanCompletePayload;
	"curator.scan.errored": CuratorScanErroredPayload;
	"curator.finding.date_decayed": CuratorFindingDateDecayedPayload;
	"curator.finding.path_broken": CuratorFindingPathBrokenPayload;
	"curator.finding.symbol_missing": CuratorFindingSymbolMissingPayload;
	"curator.finding.url_unchecked": CuratorFindingUrlUncheckedPayload;
	"curator.finding.unused_low_signal": CuratorFindingUnusedLowSignalPayload;
	"curator.finding.contradiction": CuratorFindingContradictionPayload;
	"curator.finding.redundant_pair": CuratorFindingRedundantPairPayload;
	"curator.finding.broken_index": CuratorFindingBrokenIndexPayload;
	"curator.finding.orphaned_memory": CuratorFindingOrphanedMemoryPayload;
	"curator.finding.acknowledged": CuratorFindingAcknowledgedPayload;
	"curator.finding.resolved": CuratorFindingResolvedPayload;
	"historian.indexing.started": HistorianIndexingStartedPayload;
	"historian.indexing.complete": HistorianIndexingCompletePayload;
	"historian.chunk.sanitized": HistorianChunkSanitizedPayload;
	"historian.chunk.dropped": HistorianChunkDroppedPayload;
	"historian.embedder.unavailable": HistorianEmbedderUnavailablePayload;
	"historian.embedder.failed": HistorianEmbedderFailedPayload;
	"historian.retrieval.started": HistorianRetrievalStartedPayload;
	"historian.retrieval.complete": HistorianRetrievalCompletePayload;
	"historian.retrieval.surfaced": HistorianRetrievalSurfacedPayload;
	"historian.prune.complete": HistorianPruneCompletePayload;
	"historian.purge.complete": HistorianPurgeCompletePayload;
	"historian.config.warning": HistorianConfigWarningPayload;
	"assayer.audit.started": AssayerAuditStartedPayload;
	"assayer.claim.contradicted": AssayerClaimContradictedPayload;
	"assayer.claim.unverified": AssayerClaimUnverifiedPayload;
	"assayer.audit.complete": AssayerAuditCompletePayload;
	"compass.check.passed": CompassCheckPassedPayload;
	"compass.check.failed": CompassCheckFailedPayload;
	"compass.check.skipped": CompassCheckSkippedPayload;
	"compass.check.errored": CompassCheckErroredPayload;
	"compass.check.overridden": CompassCheckOverriddenPayload;
	"compass.check.canceled": CompassCheckCanceledPayload;
	"inspector.check.passed": InspectorCheckPassedPayload;
	"inspector.check.failed": InspectorCheckFailedPayload;
	"inspector.check.skipped": InspectorCheckSkippedPayload;
	"inspector.check.errored": InspectorCheckErroredPayload;
	"inspector.run.completed": InspectorRunCompletedPayload;
	"onlooker.currency.checked": OnlookerCurrencyCheckedPayload;
	"onlooker.currency.stale": OnlookerCurrencyStalePayload;
	"onlooker.currency.skipped": OnlookerCurrencySkippedPayload;
	"onlooker.llm.completed": OnlookerLlmCompletedPayload;
	"onlooker.llm.failed": OnlookerLlmFailedPayload;
	"onlooker.llm.skipped": OnlookerLlmSkippedPayload;
	"attendant.pushback.detected": AttendantPushbackDetectedPayload;
}

export type PayloadFor<T extends EventType> = T extends keyof PayloadMap
	? PayloadMap[T]
	: Record<string, unknown>;

/**
 * Compile-time exhaustiveness check: PayloadMap must declare an entry for
 * every EventType.
 *
 * If a new EventType is added in event-types.ts without a corresponding
 * PayloadMap entry above, `_PayloadMapMissingEntries` resolves to a union of
 * the missing event_type strings, which fails the `extends never` constraint
 * on `_AssertNoMissingPayloadEntries` below. TypeScript reports:
 *
 *     Type '"some.missing.event"' does not satisfy the constraint 'never'.
 *
 * pointing at the `_PayloadMapExhaustivenessCheck` line.
 *
 * Without this guard, `PayloadFor` would silently fall back to
 * `Record<string, unknown>` for any forgotten EventType, weakening payload
 * typing without warning.
 */
type _PayloadMapMissingEntries = Exclude<EventType, keyof PayloadMap>;
type _AssertNoMissingPayloadEntries<_M extends never> = never;
type _PayloadMapExhaustivenessCheck =
	_AssertNoMissingPayloadEntries<_PayloadMapMissingEntries>;

export interface OnlookerEvent<T extends EventType = EventType> {
	id: string;
	schema_version: "1.0";
	runtime: RuntimeId;
	adapter_id?: string;
	plugin: string;
	machine_id: string;
	timestamp: string;
	session_id: string;
	sequence: number;
	event_type: T;
	payload: PayloadFor<T>;
	cost_usd?: number;
	token_count?: number;
	redacted?: boolean;
	/**
	 * Project identifier: first 12 hex chars of SHA256("remote:<origin-url>"),
	 * falling back to SHA256("root:<repo-root>"). A hash, never a path. Absent
	 * when unresolvable - not a git repository, or a pre-2.28.0 emitter.
	 */
	project?: string;
	/**
	 * Which derivation produced `project`. "remote" is portable across machines;
	 * "root" is machine-local, so one remote-less repository checked out on two
	 * machines yields two different keys.
	 */
	project_basis?: "remote" | "root";
	/**
	 * Version of the plugin that emitted the event, from its own
	 * `.claude-plugin/plugin.json`. Absent when the emitter could not read
	 * one, or predates the field.
	 */
	plugin_version?: string;
}
