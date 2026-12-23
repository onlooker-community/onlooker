import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";

import {
	ALL_EVENT_TYPES,
	ASSAYER_AUDIT_COMPLETE,
	ASSAYER_AUDIT_STARTED,
	ASSAYER_CLAIM_CONTRADICTED,
	ASSAYER_CLAIM_UNVERIFIED,
	ATTENDANT_PUSHBACK_DETECTED,
	BURSAR_ROLLUP_SKIPPED,
	BURSAR_ROLLUP_SURFACED,
	BURSAR_SESSION_RECORDED,
	CARTOGRAPHER_AUDIT_COMPLETE,
	CARTOGRAPHER_ISSUE_FOUND,
	CARTOGRAPHER_ISSUE_RESOLVED,
	COMPASS_CHECK_ERRORED,
	COMPASS_CHECK_FAILED,
	COUNSEL_BRIEF_GENERATED,
	CUE_LESSON_SHOWN,
	CUE_WINDOW_CLOSED,
	CURATOR_FINDING_CONTRADICTION,
	CURATOR_FINDING_DATE_DECAYED,
	CURATOR_FINDING_PATH_BROKEN,
	CURATOR_FINDING_RESOLVED,
	CURATOR_SCAN_COMPLETE,
	CURATOR_SCAN_ERRORED,
	CURATOR_SCAN_STARTED,
	CUSTOMS_CHECK_FAILED,
	CUSTOMS_DESTRUCTIVE_FLAGGED,
	CUSTOMS_DESTRUCTIVE_PASSED,
	CUSTOMS_EGRESS_ALLOWED,
	CUSTOMS_EGRESS_FLAGGED,
	ECHO_SUITE_SKIPPED,
	type EventType,
	GOVERNOR_BUDGET_EXCEEDED,
	GOVERNOR_BUDGET_WARNING,
	GOVERNOR_CALL_RECORDED,
	GOVERNOR_CHILD_ALLOCATED,
	GOVERNOR_CHILD_RETURNED,
	GOVERNOR_GATE_CHECKED,
	GOVERNOR_LEDGER_WRITE_FAILED,
	GOVERNOR_LOCK_STALE_CLEARED,
	GOVERNOR_SESSION_COMPLETE,
	HISTORIAN_CHUNK_SANITIZED,
	HISTORIAN_EMBEDDER_FAILED,
	HISTORIAN_EMBEDDER_UNAVAILABLE,
	HISTORIAN_INDEXING_COMPLETE,
	HISTORIAN_INDEXING_STARTED,
	HISTORIAN_RETRIEVAL_COMPLETE,
	HISTORIAN_RETRIEVAL_STARTED,
	HISTORIAN_RETRIEVAL_SURFACED,
	INSPECTOR_CHECK_ERRORED,
	INSPECTOR_CHECK_FAILED,
	INSPECTOR_CHECK_PASSED,
	INSPECTOR_CHECK_SKIPPED,
	INSPECTOR_RUN_COMPLETED,
	isEventType,
	LIBRARIAN_AUTOJURY_COMPLETE,
	LIBRARIAN_CANDIDATE_DROPPED,
	LIBRARIAN_CANDIDATE_PROPOSED,
	LIBRARIAN_CLASSIFIER_ERRORED,
	LIBRARIAN_LESSON_ASSERTED,
	LIBRARIAN_LESSON_JUDGED,
	LIBRARIAN_LESSON_KEPT_LOCAL,
	LIBRARIAN_LESSON_PROMOTED,
	LIBRARIAN_LESSON_SELF_CHECKED,
	LIBRARIAN_LESSON_SHIPPED,
	LIBRARIAN_LESSON_VETOED,
	LIBRARIAN_PROPOSAL_ACCEPTED,
	LIBRARIAN_SCAN_COMPLETE,
	LIBRARIAN_SCAN_STARTED,
	LINEAGE_CHANGE_RECORDED,
	LINEAGE_QUERY_ANSWERED,
	LINEAGE_SURVIVAL_MEASURED,
	LINEAGE_SURVIVAL_SCANNED,
	MEMORY_RECALLED,
	ONLOOKER_CURRENCY_CHECKED,
	ONLOOKER_CURRENCY_SKIPPED,
	ONLOOKER_CURRENCY_STALE,
	ONLOOKER_LLM_COMPLETED,
	ONLOOKER_LLM_FAILED,
	ONLOOKER_LLM_SKIPPED,
	ONLOOKER_WATCH_UNMATCHED,
	PERMISSION_DENIED,
	PERMISSION_PROMPTED,
	SCRIBE_DISTILL_ERRORED,
	SCRIBE_DISTILL_SKIPPED,
	SESSION_INTERRUPTED,
	SESSION_START,
	TOOL_SHELL_EXEC,
	TRIBUNAL_ACTOR_COMPLETE,
	TRIBUNAL_ACTOR_START,
	TRIBUNAL_CONSENSUS_REACHED,
	TRIBUNAL_DISSENT_RECORDED,
	TRIBUNAL_GATE_BLOCKED,
	TRIBUNAL_GATE_ERRORED,
	TRIBUNAL_GATE_PASSED,
	TRIBUNAL_GATE_SKIPPED,
	TRIBUNAL_ITERATION_START,
	TRIBUNAL_JUDGE_START,
	TRIBUNAL_JURY_EMPANELED,
	TRIBUNAL_META_COMPLETE,
	TRIBUNAL_META_START,
	TRIBUNAL_NUDGE_SHOWN,
	TRIBUNAL_NUDGE_SKIPPED,
	TRIBUNAL_SESSION_COMPLETE,
	TRIBUNAL_SESSION_RESOLVED,
	TRIBUNAL_SESSION_START,
	TRIBUNAL_VERDICT,
	WARDEN_GATE_BLOCKED,
} from "./event-types.js";
import type {
	CartographerAuditCompletePayload,
	CartographerFindingType,
	CartographerIssueFoundPayload,
	CartographerIssueResolvedPayload,
	CartographerTrigger,
	OnlookerEvent,
} from "./types.js";
import {
	_resetSequence,
	createEvent,
	isEventOfType,
	validate,
	validateOrThrow,
} from "./validate.js";

const MACHINE_ID = "11111111-2222-3333-4444-555555555555";
const SESSION_ID = "session-abc";

function baseValid(): OnlookerEvent<typeof SESSION_START> {
	return {
		id: randomUUID(),
		schema_version: "1.0",
		runtime: "claude-code",
		plugin: "core",
		machine_id: MACHINE_ID,
		timestamp: new Date().toISOString(),
		session_id: SESSION_ID,
		sequence: 0,
		event_type: SESSION_START,
		payload: { working_directory: "/tmp" },
		redacted: false,
	};
}

describe("validate", () => {
	beforeEach(() => {
		_resetSequence();
	});

	it("accepts a valid event", () => {
		const result = validate(baseValid());
		expect(result.valid).toBe(true);
	});

	it("accepts a session.start that says what kind of start it was", () => {
		const event = baseValid();
		event.payload = {
			working_directory: "/tmp",
			source: "startup",
			parent_session_id: "77b3175b-c0a4-48bd-ad21-63857788a318",
			attended: false,
		};
		expect(validate(event).valid).toBe(true);
	});

	it("passes through a session.start source Claude Code adds later", () => {
		const event = baseValid();
		event.payload = { working_directory: "/tmp", source: "fork" };
		expect(validate(event).valid).toBe(true);
	});

	it("rejects a session.start whose attended is not a boolean", () => {
		const event = baseValid() as unknown as {
			payload: Record<string, unknown>;
		};
		event.payload = { working_directory: "/tmp", attended: "1" };
		const result = validate(event);
		expect(result.valid).toBe(false);
		if (!result.valid) {
			expect(result.errors.some((e) => e.path.includes("attended"))).toBe(true);
		}
	});

	it("rejects a null parent_session_id, which must be absent instead", () => {
		const event = baseValid() as unknown as {
			payload: Record<string, unknown>;
		};
		event.payload = { working_directory: "/tmp", parent_session_id: null };
		const result = validate(event);
		expect(result.valid).toBe(false);
		if (!result.valid) {
			expect(
				result.errors.some((e) => e.path.includes("parent_session_id")),
			).toBe(true);
		}
	});

	it("rejects missing required fields", () => {
		const event = baseValid() as unknown as Record<string, unknown>;
		delete event.session_id;
		const result = validate(event);
		expect(result.valid).toBe(false);
		if (!result.valid) {
			expect(result.errors.some((e) => e.path.includes("session_id"))).toBe(
				true,
			);
		}
	});

	it("rejects unknown event_type", () => {
		const event = { ...baseValid(), event_type: "not.a.real.event" };
		const result = validate(event);
		expect(result.valid).toBe(false);
		if (!result.valid) {
			expect(result.errors.some((e) => e.path.includes("event_type"))).toBe(
				true,
			);
		}
	});

	// Retired in 4.0.0 (ONL-193): nothing ever emitted them.
	it.each([
		"task.fail",
		"sentinel.blocked",
		"sentinel.allowed",
		"sentinel.reviewed",
		"oracle.calibration.requested",
		"oracle.calibration.complete",
		"archivist.extract.complete",
		"archivist.compact.started",
		"archivist.compact.complete",
		"archivist.inject.started",
		"archivist.inject.complete",
		"relay.handoff.captured",
		"relay.handoff.injected",
		"scribe.capture.complete",
		"onlooker.session.summary",
		"meridian.hint.generated",
		"meridian.hint.delivered",
		"meridian.outcome.recorded",
		"meridian.reliance.measured",
		"meridian.lesson.curated",
		"meridian.playbook.updated",
	])("rejects the retired event_type %s", (type) => {
		expect(isEventType(type)).toBe(false);
		const result = validate({ ...baseValid(), event_type: type });
		expect(result.valid).toBe(false);
		if (!result.valid) {
			expect(result.errors.some((e) => e.path.includes("event_type"))).toBe(
				true,
			);
		}
	});

	it("rejects wrong schema_version", () => {
		const event = { ...baseValid(), schema_version: "2.0" };
		const result = validate(event);
		expect(result.valid).toBe(false);
		if (!result.valid) {
			expect(result.errors.some((e) => e.path.includes("schema_version"))).toBe(
				true,
			);
		}
	});

	it("rejects malformed timestamp", () => {
		const event = { ...baseValid(), timestamp: "yesterday at noon" };
		const result = validate(event);
		expect(result.valid).toBe(false);
		if (!result.valid) {
			expect(result.errors.some((e) => e.path.includes("timestamp"))).toBe(
				true,
			);
		}
	});

	it("rejects non-UUID machine_id", () => {
		const event = { ...baseValid(), machine_id: "not-a-uuid" };
		const result = validate(event);
		expect(result.valid).toBe(false);
		if (!result.valid) {
			expect(result.errors.some((e) => e.path.includes("machine_id"))).toBe(
				true,
			);
		}
	});

	it("rejects negative sequence", () => {
		const event = { ...baseValid(), sequence: -1 };
		const result = validate(event);
		expect(result.valid).toBe(false);
		if (!result.valid) {
			expect(result.errors.some((e) => e.path.includes("sequence"))).toBe(true);
		}
	});

	it("rejects unknown runtime", () => {
		const event = { ...baseValid(), runtime: "emacs" };
		const result = validate(event);
		expect(result.valid).toBe(false);
		if (!result.valid) {
			expect(result.errors.some((e) => e.path.includes("runtime"))).toBe(true);
		}
	});

	it("accepts optional fields", () => {
		const event = {
			...baseValid(),
			adapter_id: "claude-code-v1",
			cost_usd: 0.42,
			token_count: 1024,
		};
		const result = validate(event);
		expect(result.valid).toBe(true);
	});

	// ONL-331. The version of the plugin that sent the event, read from its
	// own plugin.json by the emitter. Optional: every event from an emitter
	// older than this field has none.
	it("accepts a plugin_version", () => {
		const result = validate({
			...baseValid(),
			plugin_version: "0.10.2+build.7",
		});
		expect(result.valid).toBe(true);
	});

	it("accepts a plugin_version of exactly 64 characters", () => {
		const result = validate({ ...baseValid(), plugin_version: "1".repeat(64) });
		expect(result.valid).toBe(true);
	});

	it.each([
		["empty", ""],
		["65 characters", "1".repeat(65)],
		["holding a space", "1.0 beta"],
		["holding a slash", "1.0/2"],
		["a number", 1],
	])("rejects a plugin_version that is %s", (_label, plugin_version) => {
		const result = validate({ ...baseValid(), plugin_version });
		expect(result.valid).toBe(false);
	});
});

describe("validateOrThrow", () => {
	beforeEach(() => {
		_resetSequence();
	});

	it("returns event for valid input", () => {
		const event = baseValid();
		const result = validateOrThrow(event);
		expect(result.id).toBe(event.id);
	});

	it("throws for invalid input with field path in message", () => {
		const event = baseValid() as unknown as Record<string, unknown>;
		delete event.session_id;
		expect(() => validateOrThrow(event)).toThrow(/session_id/);
	});
});

describe("createEvent", () => {
	beforeEach(() => {
		_resetSequence();
	});

	it("produces a valid event", () => {
		const event = createEvent({
			runtime: "claude-code",
			plugin: "warden",
			machine_id: MACHINE_ID,
			session_id: SESSION_ID,
			event_type: WARDEN_GATE_BLOCKED,
			payload: {
				blocked_operation: "tool.shell.exec",
				threat_source_type: "web_fetch",
			},
		});
		const result = validate(event);
		expect(result.valid).toBe(true);
	});

	it("increments sequence monotonically across calls", () => {
		const a = createEvent({
			runtime: "claude-code",
			plugin: "core",
			machine_id: MACHINE_ID,
			session_id: SESSION_ID,
			event_type: SESSION_START,
			payload: { working_directory: "/tmp" },
		});
		const b = createEvent({
			runtime: "claude-code",
			plugin: "core",
			machine_id: MACHINE_ID,
			session_id: SESSION_ID,
			event_type: SESSION_START,
			payload: { working_directory: "/tmp" },
		});
		const c = createEvent({
			runtime: "claude-code",
			plugin: "core",
			machine_id: MACHINE_ID,
			session_id: SESSION_ID,
			event_type: SESSION_START,
			payload: { working_directory: "/tmp" },
		});
		expect(b.sequence).toBe(a.sequence + 1);
		expect(c.sequence).toBe(b.sequence + 1);
	});

	it("generates unique IDs", () => {
		const ids = new Set<string>();
		for (let i = 0; i < 100; i++) {
			const event = createEvent({
				runtime: "claude-code",
				plugin: "core",
				machine_id: MACHINE_ID,
				session_id: SESSION_ID,
				event_type: SESSION_START,
				payload: { working_directory: "/tmp" },
			});
			ids.add(event.id);
		}
		expect(ids.size).toBe(100);
	});

	it("sets schema_version 1.0", () => {
		const event = createEvent({
			runtime: "claude-code",
			plugin: "core",
			machine_id: MACHINE_ID,
			session_id: SESSION_ID,
			event_type: SESSION_START,
			payload: { working_directory: "/tmp" },
		});
		expect(event.schema_version).toBe("1.0");
	});

	it("works for warden and tribunal events", () => {
		const warden = createEvent({
			runtime: "claude-code",
			plugin: "warden",
			machine_id: MACHINE_ID,
			session_id: SESSION_ID,
			event_type: WARDEN_GATE_BLOCKED,
			payload: {
				blocked_operation: "tool.file.write",
				threat_source_type: "file_read",
			},
		});
		expect(validate(warden).valid).toBe(true);

		const tribunal = createEvent({
			runtime: "claude-code",
			plugin: "tribunal",
			machine_id: MACHINE_ID,
			session_id: SESSION_ID,
			event_type: TRIBUNAL_VERDICT,
			payload: {
				task_id: "task-1",
				score: 0.92,
				passed: true,
				judge_type: "standard",
			},
		});
		expect(validate(tribunal).valid).toBe(true);
	});
});

describe("tribunal full-loop events", () => {
	beforeEach(() => {
		_resetSequence();
	});

	const TASK_ID = "task-trib-1";
	const ITERATION_ID = "iter-aaaa-0001";

	function tribunal<T extends EventType>(
		event_type: T,
		payload: Parameters<typeof createEvent<T>>[0]["payload"],
	) {
		return createEvent({
			runtime: "claude-code",
			plugin: "tribunal",
			machine_id: MACHINE_ID,
			session_id: SESSION_ID,
			event_type,
			payload,
		});
	}

	it("validates a complete tribunal loop end-to-end", () => {
		const events = [
			tribunal(TRIBUNAL_SESSION_START, {
				task_id: TASK_ID,
				judge_types: ["standard", "security", "adversarial"],
				gate_policy: "majority",
				score_threshold: 0.8,
				max_iterations: 3,
				actor_model_id: "claude-opus-4-7",
				judge_model_ids: ["claude-sonnet-4-6", "claude-sonnet-4-6"],
				meta_model_id: "claude-opus-4-7",
			}),
			tribunal(TRIBUNAL_ITERATION_START, {
				task_id: TASK_ID,
				iteration_id: ITERATION_ID,
				iteration_number: 0,
				trigger: "initial",
			}),
			tribunal(TRIBUNAL_ACTOR_START, {
				task_id: TASK_ID,
				iteration_id: ITERATION_ID,
				iteration_number: 0,
				actor_model_id: "claude-opus-4-7",
			}),
			tribunal(TRIBUNAL_ACTOR_COMPLETE, {
				task_id: TASK_ID,
				success: true,
				duration_ms: 4200,
				iteration_id: ITERATION_ID,
				iteration_number: 0,
				artifact_kind: "patch",
				actor_model_id: "claude-opus-4-7",
			}),
			tribunal(TRIBUNAL_JURY_EMPANELED, {
				task_id: TASK_ID,
				iteration_id: ITERATION_ID,
				panel_size: 2,
				judges: [
					{
						judge_id: "j-1",
						judge_type: "security",
						model_id: "claude-sonnet-4-6",
					},
					{
						judge_id: "j-2",
						judge_type: "adversarial",
						model_id: "claude-sonnet-4-6",
					},
				],
			}),
			tribunal(TRIBUNAL_JUDGE_START, {
				task_id: TASK_ID,
				iteration_id: ITERATION_ID,
				judge_id: "j-1",
				judge_type: "security",
				judge_model_id: "claude-sonnet-4-6",
			}),
			tribunal(TRIBUNAL_VERDICT, {
				task_id: TASK_ID,
				score: 0.85,
				passed: true,
				judge_type: "security",
				iteration_id: ITERATION_ID,
				judge_id: "j-1",
				judge_model_id: "claude-sonnet-4-6",
				criteria_evaluated: ["input_validation", "secrets_handling"],
				strengths_count: 3,
				weaknesses_count: 1,
				confidence: 0.9,
			}),
			tribunal(TRIBUNAL_CONSENSUS_REACHED, {
				task_id: TASK_ID,
				iteration_id: ITERATION_ID,
				aggregated_score: 0.83,
				passed: true,
				aggregation_method: "mean",
				judges: [
					{ judge_id: "j-1", score: 0.85 },
					{ judge_id: "j-2", score: 0.81 },
				],
			}),
			tribunal(TRIBUNAL_META_START, {
				task_id: TASK_ID,
				iteration_id: ITERATION_ID,
				meta_model_id: "claude-opus-4-7",
				verdicts_reviewed: 2,
			}),
			tribunal(TRIBUNAL_META_COMPLETE, {
				task_id: TASK_ID,
				verdict_quality: "sound",
				bias_detected: false,
				override_recommendation: "accept",
				iteration_id: ITERATION_ID,
				bias_types: [],
				confidence: 0.88,
				meta_model_id: "claude-opus-4-7",
			}),
			tribunal(TRIBUNAL_GATE_PASSED, {
				task_id: TASK_ID,
				iteration_id: ITERATION_ID,
				final_score: 0.83,
				iteration_number: 0,
				judges_consulted: 2,
			}),
			tribunal(TRIBUNAL_SESSION_COMPLETE, {
				task_id: TASK_ID,
				outcome: "accepted",
				final_score: 0.83,
				iterations_used: 1,
				total_cost_usd: 0.42,
				total_duration_ms: 12345,
			}),
		];

		for (const event of events) {
			const result = validate(event);
			if (!result.valid) {
				throw new Error(
					`expected ${event.event_type} to validate, got: ${result.errors
						.map((e) => `${e.path}: ${e.message}`)
						.join("; ")}`,
				);
			}
		}
	});

	it("validates dissent + gate.blocked + bias_detected paths", () => {
		const dissent = tribunal(TRIBUNAL_DISSENT_RECORDED, {
			task_id: TASK_ID,
			iteration_id: ITERATION_ID,
			disagreement_score: 0.6,
			judges: [
				{ judge_id: "j-1", score: 0.9, passed: true },
				{ judge_id: "j-2", score: 0.3, passed: false },
			],
			resolution: "meta_override",
		});
		expect(validate(dissent).valid).toBe(true);

		const blocked = tribunal(TRIBUNAL_GATE_BLOCKED, {
			task_id: TASK_ID,
			iteration_id: ITERATION_ID,
			reason: "dissent_unresolved",
			final_score: 0.5,
			iteration_number: 1,
			will_retry: true,
			retry_iteration_number: 2,
		});
		expect(validate(blocked).valid).toBe(true);

		const biased = tribunal(TRIBUNAL_META_COMPLETE, {
			task_id: TASK_ID,
			verdict_quality: "biased",
			bias_detected: true,
			bias_types: ["self_enhancement", "verbosity"],
			override_recommendation: "re-evaluate",
			iteration_id: ITERATION_ID,
			confidence: 0.71,
		});
		expect(validate(biased).valid).toBe(true);
	});

	it("accepts a verdict carrying per-criterion scores", () => {
		const result = validate(
			tribunal(TRIBUNAL_VERDICT, {
				task_id: TASK_ID,
				score: 0.85,
				passed: true,
				judge_type: "standard",
				criterion_scores: { correctness: 0.9, safety: 0.8 },
			}),
		);
		expect(result.valid).toBe(true);
	});

	it("accepts a verdict with no criterion_scores at all", () => {
		// Every producer today omits it. Making the field required would
		// invalidate all three shipped plugins on the version bump.
		const result = validate(
			tribunal(TRIBUNAL_VERDICT, {
				task_id: TASK_ID,
				score: 0.85,
				passed: true,
				judge_type: "standard",
			}),
		);
		expect(result.valid).toBe(true);
	});

	it("accepts an arbitrary criterion name", () => {
		// The point of the map: criterion names come from user-extensible
		// rubrics, so they cannot be enumerated in the schema. These four are
		// librarian's lesson-promotion rubric, none of which tribunal's own
		// default rubric uses.
		const result = validate(
			tribunal(TRIBUNAL_VERDICT, {
				task_id: TASK_ID,
				score: 0.85,
				passed: true,
				judge_type: "standard",
				criterion_scores: {
					grounding: 0.9,
					scope_accuracy: 0.8,
					generality: 0.7,
					disclosure: 0.95,
				},
			}),
		);
		expect(result.valid).toBe(true);
	});

	it("rejects a criterion score above 1", () => {
		const result = validate(
			tribunal(TRIBUNAL_VERDICT, {
				task_id: TASK_ID,
				score: 0.85,
				passed: true,
				judge_type: "standard",
				criterion_scores: { correctness: 1.5 },
			}),
		);
		expect(result.valid).toBe(false);
		if (!result.valid) {
			expect(
				result.errors.some((e) => e.path.includes("criterion_scores")),
			).toBe(true);
		}
	});

	it("rejects a criterion score below 0", () => {
		const result = validate(
			tribunal(TRIBUNAL_VERDICT, {
				task_id: TASK_ID,
				score: 0.85,
				passed: true,
				judge_type: "standard",
				criterion_scores: { correctness: -0.1 },
			}),
		);
		expect(result.valid).toBe(false);
	});

	it("rejects a non-number criterion score", () => {
		// The `tribunal()` helper is generic over EventType, so casting its
		// *argument* collapses T to the union of every payload type and fails
		// typecheck. Cast the built event instead, matching the idiom used
		// elsewhere in this file for injecting an invalid value.
		const event = tribunal(TRIBUNAL_VERDICT, {
			task_id: TASK_ID,
			score: 0.85,
			passed: true,
			judge_type: "standard",
			criterion_scores: { correctness: 0.9 },
		}) as unknown as Record<string, unknown>;
		(event.payload as Record<string, unknown>).criterion_scores = {
			correctness: "high",
		};
		const result = validate(event);
		expect(result.valid).toBe(false);
	});

	it("allows criteria_evaluated and criterion_scores to disagree", () => {
		// Deliberate: a judge may evaluate a criterion it cannot score.
		// Cross-field consistency belongs at ingest, not in a JSON Schema —
		// the same reasoning that keeps `agreed <= judges` out of ZConsensus
		// in the lesson contract.
		const result = validate(
			tribunal(TRIBUNAL_VERDICT, {
				task_id: TASK_ID,
				score: 0.85,
				passed: true,
				judge_type: "standard",
				criteria_evaluated: ["correctness", "safety", "clarity"],
				criterion_scores: { correctness: 0.9 },
			}),
		);
		expect(result.valid).toBe(true);
	});

	it("accepts a gate.skipped with only a reason", () => {
		// The pre-dispatch shape. A skipped gate never minted a task or an
		// iteration, so unlike gate.passed/blocked neither is required.
		const result = validate(
			tribunal(TRIBUNAL_GATE_SKIPPED, { reason: "disabled" }),
		);
		expect(result.valid).toBe(true);
	});

	it("rejects a gate.skipped carrying an iteration_id", () => {
		// There is no emit site that could populate one. tribunal-stop-gate.sh
		// mints TASK_ID, ITERATION_ID and JUDGE_ID at :204-206, which is AFTER
		// every bail that reaches this event -- including the post-dispatch
		// ones, since the judge runs before the iteration is minted. An
		// optional field nothing can fill is the dead-config shape ONL-32 and
		// ecosystem-449.65 were filed for, so the schema refuses it outright.
		const result = validate(
			tribunal(TRIBUNAL_GATE_SKIPPED, {
				reason: "judge_timeout",
				iteration_id: ITERATION_ID,
			} as unknown as Parameters<
				typeof createEvent<typeof TRIBUNAL_GATE_SKIPPED>
			>[0]["payload"]),
		);
		expect(result.valid).toBe(false);
	});

	// Each of the three below needs an explicit cast to reach the validator at
	// all: TribunalGateSkippedPayload rejects them at compile time too, which is
	// the hand-written types in src/types.ts agreeing with the JSON schema. The
	// cast is what lets the runtime guard be tested independently of that.
	it("rejects a gate.skipped with no reason", () => {
		// The reason IS the event. Without it this says only "something was
		// skipped", which is the ambiguity ONL-172 exists to close.
		const result = validate(
			tribunal(
				TRIBUNAL_GATE_SKIPPED,
				{} as unknown as Parameters<
					typeof createEvent<typeof TRIBUNAL_GATE_SKIPPED>
				>[0]["payload"],
			),
		);
		expect(result.valid).toBe(false);
	});

	it("rejects a gate.skipped with an unregistered reason", () => {
		const result = validate(
			tribunal(TRIBUNAL_GATE_SKIPPED, {
				reason: "because_i_said_so",
			} as unknown as Parameters<
				typeof createEvent<typeof TRIBUNAL_GATE_SKIPPED>
			>[0]["payload"]),
		);
		expect(result.valid).toBe(false);
	});

	it("rejects a gate.skipped carrying task_id, which it never has", () => {
		// gate.passed and gate.blocked both REQUIRE task_id. This one never
		// minted a task, so carrying one would mean the gate had started work
		// it then skipped -- a contradiction additionalProperties:false keeps
		// out of the store.
		const result = validate(
			tribunal(TRIBUNAL_GATE_SKIPPED, {
				reason: "disabled",
				task_id: TASK_ID,
			} as unknown as Parameters<
				typeof createEvent<typeof TRIBUNAL_GATE_SKIPPED>
			>[0]["payload"]),
		);
		expect(result.valid).toBe(false);
	});

	it("accepts a gate.blocked with reason criterion_floor and a failed_criterion", () => {
		const result = validate(
			tribunal(TRIBUNAL_GATE_BLOCKED, {
				task_id: TASK_ID,
				iteration_id: ITERATION_ID,
				reason: "criterion_floor",
				failed_criterion: "safety",
			}),
		);
		expect(result.valid).toBe(true);
	});

	it("accepts a gate.blocked with reason criterion_floor and no failed_criterion", () => {
		const result = validate(
			tribunal(TRIBUNAL_GATE_BLOCKED, {
				task_id: TASK_ID,
				iteration_id: ITERATION_ID,
				reason: "criterion_floor",
			}),
		);
		expect(result.valid).toBe(true);
	});

	it("rejects an unknown gate.blocked reason", () => {
		const result = validate(
			tribunal(TRIBUNAL_GATE_BLOCKED, {
				task_id: TASK_ID,
				iteration_id: ITERATION_ID,
				reason: "not_a_real_reason",
			} as never),
		);
		expect(result.valid).toBe(false);
		if (!result.valid) {
			expect(result.errors.some((e) => e.path.includes("reason"))).toBe(true);
		}
	});

	it("validates all four pre-existing gate.blocked reasons", () => {
		for (const reason of [
			"low_score",
			"meta_override",
			"bias_detected",
			"dissent_unresolved",
		] as const) {
			const result = validate(
				tribunal(TRIBUNAL_GATE_BLOCKED, {
					task_id: TASK_ID,
					iteration_id: ITERATION_ID,
					reason,
				}),
			);
			expect(result.valid).toBe(true);
		}
	});
});

// The Stop-time nudge toward /tribunal. It makes no model call; these record
// that it spoke, or why it stayed quiet, so an idle nudge is distinguishable
// from a broken one (ONL-172).
describe("tribunal.nudge.shown", () => {
	beforeEach(() => {
		_resetSequence();
	});

	function shown(payload: unknown) {
		return createEvent({
			runtime: "claude-code",
			plugin: "tribunal",
			machine_id: MACHINE_ID,
			session_id: "session-nudge-1",
			event_type: TRIBUNAL_NUDGE_SHOWN,
			payload: payload as never,
		});
	}

	it("validates each trigger", () => {
		for (const trigger of ["size", "sensitive", "grew"] as const) {
			expect(
				validate(
					shown({
						trigger,
						session_files: 9,
						sensitive_files: [".github/workflows/ci.yml"],
					}),
				).valid,
			).toBe(true);
		}
	});

	it("rejects an unknown trigger", () => {
		expect(
			validate(
				shown({ trigger: "vibes", session_files: 9, sensitive_files: [] }),
			).valid,
		).toBe(false);
	});

	it("rejects more than 20 sensitive files", () => {
		const files = Array.from({ length: 21 }, (_, i) => `auth/${i}.ts`);
		expect(
			validate(
				shown({
					trigger: "sensitive",
					session_files: 21,
					sensitive_files: files,
				}),
			).valid,
		).toBe(false);
	});

	it("rejects a negative file count", () => {
		expect(
			validate(
				shown({ trigger: "size", session_files: -1, sensitive_files: [] }),
			).valid,
		).toBe(false);
	});

	it("rejects an unregistered property", () => {
		expect(
			validate(
				shown({
					trigger: "size",
					session_files: 9,
					sensitive_files: [],
					message: "x",
				}),
			).valid,
		).toBe(false);
	});
});

describe("tribunal.nudge.skipped", () => {
	beforeEach(() => {
		_resetSequence();
	});

	function skipped(payload: unknown) {
		return createEvent({
			runtime: "claude-code",
			plugin: "tribunal",
			machine_id: MACHINE_ID,
			session_id: "session-nudge-1",
			event_type: TRIBUNAL_NUDGE_SKIPPED,
			payload: payload as never,
		});
	}

	it("validates each reason", () => {
		const reasons = [
			"gate_enabled",
			"no_project_context",
			"no_transcript",
			"tribunal_ran",
			"below_threshold",
			"unchanged",
		] as const;
		for (const reason of reasons) {
			expect(validate(skipped({ reason })).valid).toBe(true);
		}
	});

	// Turning the nudge off is a config fact, read from config. Emitting it
	// would cost every opted-out Stop a node exec forever.
	it("rejects disabled", () => {
		expect(validate(skipped({ reason: "disabled" })).valid).toBe(false);
	});

	it("rejects a skip with no reason", () => {
		expect(validate(skipped({})).valid).toBe(false);
	});
});

// What the person did after a /tribunal run the jury did not accept. A
// rejection with no resolved event is one nobody answered (ONL-308).
describe("tribunal.session.resolved", () => {
	beforeEach(() => {
		_resetSequence();
	});

	function resolved(payload: unknown) {
		return createEvent({
			runtime: "claude-code",
			plugin: "tribunal",
			machine_id: MACHINE_ID,
			session_id: "session-resolved-1",
			event_type: TRIBUNAL_SESSION_RESOLVED,
			payload: payload as never,
		});
	}

	it("validates each decision for each outcome it resolves", () => {
		for (const outcome of ["rejected", "exhausted_iterations"] as const) {
			for (const decision of ["kept", "discarded", "retried"] as const) {
				expect(
					validate(resolved({ task_id: "t", outcome, decision })).valid,
				).toBe(true);
			}
		}
	});

	it("validates a discard's file counts", () => {
		expect(
			validate(
				resolved({
					task_id: "t",
					outcome: "rejected",
					decision: "discarded",
					files_restored: 3,
					files_left: 1,
				}),
			).valid,
		).toBe(true);
	});

	it("rejects a missing decision", () => {
		expect(
			validate(resolved({ task_id: "t", outcome: "rejected" })).valid,
		).toBe(false);
	});

	it("rejects an unknown decision", () => {
		expect(
			validate(
				resolved({ task_id: "t", outcome: "rejected", decision: "ignored" }),
			).valid,
		).toBe(false);
	});

	// Only a run the jury did not accept is asked about.
	it.each(["accepted", "aborted"])("rejects the %s outcome", (outcome) => {
		expect(
			validate(resolved({ task_id: "t", outcome, decision: "kept" })).valid,
		).toBe(false);
	});

	it("rejects a negative count", () => {
		expect(
			validate(
				resolved({
					task_id: "t",
					outcome: "rejected",
					decision: "discarded",
					files_restored: -1,
				}),
			).valid,
		).toBe(false);
	});

	// Counts, never paths: the event says nothing about the person's code.
	it("rejects an unregistered property", () => {
		expect(
			validate(
				resolved({
					task_id: "t",
					outcome: "rejected",
					decision: "discarded",
					file_paths: ["src/a.ts"],
				}),
			).valid,
		).toBe(false);
	});
});

describe("governor lifecycle events", () => {
	beforeEach(() => {
		_resetSequence();
	});

	const SID = "session-gov-1";
	const PARENT = "agent-orchestrator";
	const CHILD = "agent-actor-1";

	function gov<T extends EventType>(
		event_type: T,
		payload: Parameters<typeof createEvent<T>>[0]["payload"],
	) {
		return createEvent({
			runtime: "claude-code",
			plugin: "governor",
			machine_id: MACHINE_ID,
			session_id: SID,
			event_type,
			payload,
		});
	}

	it("validates a full enforcement lifecycle end-to-end", () => {
		const events = [
			gov(GOVERNOR_LOCK_STALE_CLEARED, {
				lock_path: "/tmp/governor.lock",
				lock_age_seconds: 45.2,
				pid_verified_dead: true,
			}),
			gov(GOVERNOR_GATE_CHECKED, {
				session_id: SID,
				agent_id: PARENT,
				agent_type: "actor",
				decision: "allow",
				estimated_tokens: 8000,
				tokens_available: 50000,
				estimation_method: "tiktoken",
				safety_margin: 1.3,
			}),
			gov(GOVERNOR_CHILD_ALLOCATED, {
				session_id: SID,
				parent_agent_id: PARENT,
				child_agent_id: CHILD,
				child_agent_type: "judge",
				tokens_allocated: 10000,
				cost_usd_allocated: 0.05,
				tokens_remaining_after_allocation: 40000,
				conservation_check_passed: true,
			}),
			gov(GOVERNOR_CALL_RECORDED, {
				session_id: SID,
				agent_id: CHILD,
				agent_type: "judge",
				estimated_tokens: 8000,
				actual_tokens: 7200,
				estimation_error_pct: -10,
				cost_usd_estimated: 0.04,
				cost_usd_actual: 0.036,
				duration_ms: 1800,
				tokens_returned_to_pool: 800,
			}),
			gov(GOVERNOR_CHILD_RETURNED, {
				session_id: SID,
				parent_agent_id: PARENT,
				child_agent_id: CHILD,
				tokens_allocated: 10000,
				tokens_consumed: 7200,
				tokens_returned: 2800,
			}),
			gov(GOVERNOR_BUDGET_WARNING, {
				session_id: SID,
				budget_usd: 1.0,
				spent_usd: 0.8,
				threshold_pct: 80,
				dimension: "cost_usd",
				remaining_usd: 0.2,
			}),
			gov(GOVERNOR_BUDGET_EXCEEDED, {
				session_id: SID,
				agent_id: PARENT,
				budget_usd: 1.0,
				spent_usd: 1.02,
				blocked_operation: "tool.agent.spawn",
				dimension: "cost_usd",
				estimated_call_cost: 0.05,
				ceiling_type: "session",
			}),
			gov(GOVERNOR_SESSION_COMPLETE, {
				session_id: SID,
				total_cost_usd: 1.02,
				budget_usd: 1.0,
				under_budget: false,
				total_tokens: 42000,
				total_api_calls: 12,
				duration_ms: 34000,
				calls_blocked: 1,
				calls_warned: 2,
				ledger_poisoned: false,
				estimation_accuracy_pct: 94.5,
			}),
		];

		for (const event of events) {
			const result = validate(event);
			if (!result.valid) {
				throw new Error(
					`expected ${event.event_type} to validate, got: ${result.errors
						.map((e) => `${e.path}: ${e.message}`)
						.join("; ")}`,
				);
			}
		}
	});

	it("validates governor.ledger.write_failed poisoned path", () => {
		const event = gov(GOVERNOR_LEDGER_WRITE_FAILED, {
			session_id: SID,
			agent_id: CHILD,
			error: "SQLITE_BUSY: database is locked",
			retry_count: 3,
			ledger_poisoned: true,
			unrecorded_tokens: 7200,
		});
		expect(validate(event).valid).toBe(true);
	});

	it("validates gate.checked block decision", () => {
		const event = gov(GOVERNOR_GATE_CHECKED, {
			session_id: SID,
			agent_id: PARENT,
			agent_type: "actor",
			decision: "block",
			reason: "budget_exceeded",
			estimated_tokens: 15000,
			tokens_available: 5000,
			estimation_method: "char_ratio",
			safety_margin: 1.3,
		});
		expect(validate(event).valid).toBe(true);
	});

	it("validates governor.call.recorded estimates-only (no actuals)", () => {
		const event = gov(GOVERNOR_CALL_RECORDED, {
			session_id: SID,
			agent_id: CHILD,
			agent_type: "judge",
			estimated_tokens: 8000,
			cost_usd_estimated: 0.04,
			duration_ms: 1800,
		});
		expect(validate(event).valid).toBe(true);
	});

	it("validates governor.call.recorded with negative tokens_returned_to_pool (underestimate)", () => {
		const event = gov(GOVERNOR_CALL_RECORDED, {
			session_id: SID,
			agent_id: CHILD,
			agent_type: "judge",
			estimated_tokens: 8000,
			actual_tokens: 9500,
			estimation_error_pct: 18.75,
			cost_usd_estimated: 0.04,
			cost_usd_actual: 0.0475,
			duration_ms: 2100,
			tokens_returned_to_pool: -1500,
		});
		expect(validate(event).valid).toBe(true);
	});
});

describe("bursar rollup events", () => {
	beforeEach(() => {
		_resetSequence();
	});

	const PROJECT_KEY = "a1b2c3d4e5f6";
	const SID = "session-bursar-1";

	function bursar<T extends EventType>(
		event_type: T,
		payload: Parameters<typeof createEvent<T>>[0]["payload"],
	) {
		return createEvent({
			runtime: "claude-code",
			plugin: "bursar",
			machine_id: MACHINE_ID,
			session_id: SID,
			event_type,
			payload,
		});
	}

	it("validates a session-record + rollup-surface round-trip", () => {
		const events = [
			bursar(BURSAR_SESSION_RECORDED, {
				project_key: PROJECT_KEY,
				session_id: SID,
				governor_present: true,
				cost_usd: 0.42,
				tokens: 42000,
				api_calls: 12,
				model: "claude-opus-4-8",
			}),
			bursar(BURSAR_ROLLUP_SURFACED, {
				project_key: PROJECT_KEY,
				window: "rolling_7d",
				total_cost_usd: 3.17,
				session_count: 8,
				total_tokens: 310000,
				sessions_with_cost: 7,
				window_start: "2026-06-05T00:00:00Z",
			}),
		];

		for (const event of events) {
			const result = validate(event);
			if (!result.valid) {
				throw new Error(
					`expected ${event.event_type} to validate, got: ${result.errors
						.map((e) => `${e.path}: ${e.message}`)
						.join("; ")}`,
				);
			}
		}
	});

	it("validates bursar.session.recorded with governor absent (no cost)", () => {
		const event = bursar(BURSAR_SESSION_RECORDED, {
			project_key: PROJECT_KEY,
			session_id: SID,
			governor_present: false,
		});
		expect(validate(event).valid).toBe(true);
	});

	it("validates bursar.rollup.surfaced for calendar_week", () => {
		const event = bursar(BURSAR_ROLLUP_SURFACED, {
			project_key: PROJECT_KEY,
			window: "calendar_week",
			total_cost_usd: 0,
			session_count: 0,
			total_tokens: 0,
			sessions_with_cost: 0,
		});
		expect(validate(event).valid).toBe(true);
	});

	it("validates bursar.rollup.skipped reasons", () => {
		for (const reason of ["disabled", "no_data", "error"] as const) {
			const event = bursar(BURSAR_ROLLUP_SKIPPED, { reason });
			expect(validate(event).valid).toBe(true);
		}
	});

	it("rejects bursar.session.recorded missing governor_present", () => {
		const event = bursar(BURSAR_SESSION_RECORDED, {
			project_key: PROJECT_KEY,
			session_id: SID,
		} as never);
		expect(validate(event).valid).toBe(false);
	});
});

describe("lineage provenance events", () => {
	beforeEach(() => {
		_resetSequence();
	});

	const PROJECT_KEY = "a1b2c3d4e5f6";
	const SID = "session-lineage-1";

	function lineage<T extends EventType>(
		event_type: T,
		payload: Parameters<typeof createEvent<T>>[0]["payload"],
	) {
		return createEvent({
			runtime: "claude-code",
			plugin: "lineage",
			machine_id: MACHINE_ID,
			session_id: SID,
			event_type,
			payload,
		});
	}

	it("validates a change-record + query-answered round-trip", () => {
		const events = [
			lineage(LINEAGE_CHANGE_RECORDED, {
				project_key: PROJECT_KEY,
				session_id: SID,
				file_path: "src/main.ts",
				tool: "Edit",
				operation: "edit",
				change_id: "01J0000000000000000000LNG1",
				turn: 4,
				tool_use_id: "toolu_edit_001",
				agent_type: "main",
				lines_added: 3,
				lines_removed: 1,
				bytes: 142,
				content_sha256:
					"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
			}),
			lineage(LINEAGE_QUERY_ANSWERED, {
				project_key: PROJECT_KEY,
				file_path: "src/main.ts",
				matches: 2,
				query: "src/main.ts:42",
				line: 42,
				resolved_via: "historian",
			}),
		];

		for (const event of events) {
			const result = validate(event);
			if (!result.valid) {
				throw new Error(
					`expected ${event.event_type} to validate, got: ${result.errors
						.map((e) => `${e.path}: ${e.message}`)
						.join("; ")}`,
				);
			}
		}
	});

	it("validates a minimal Write change record", () => {
		const event = lineage(LINEAGE_CHANGE_RECORDED, {
			project_key: PROJECT_KEY,
			session_id: SID,
			file_path: "README.md",
			tool: "Write",
			operation: "create",
		});
		expect(validate(event).valid).toBe(true);
	});

	it("validates a query answered with no matches", () => {
		const event = lineage(LINEAGE_QUERY_ANSWERED, {
			project_key: PROJECT_KEY,
			file_path: "src/gone.ts",
			matches: 0,
			resolved_via: "none",
		});
		expect(validate(event).valid).toBe(true);
	});

	it("rejects an unknown tool enum on lineage.change.recorded", () => {
		const event = lineage(LINEAGE_CHANGE_RECORDED, {
			project_key: PROJECT_KEY,
			session_id: SID,
			file_path: "src/main.ts",
			tool: "NotebookEdit",
			operation: "edit",
		} as never);
		expect(validate(event).valid).toBe(false);
	});

	it("validates a shell-detected change record", () => {
		const event = lineage(LINEAGE_CHANGE_RECORDED, {
			project_key: PROJECT_KEY,
			session_id: SID,
			file_path: "docs/plan.md",
			tool: "Bash",
			operation: "shell_edit",
			provenance_kind: "authored",
			content_scope: "cumulative",
		});
		expect(validate(event).valid).toBe(true);
	});

	// ONL-26. A change no session can be shown to have made is recorded as
	// unknown rather than under whichever session happened to observe it, so
	// the observer travels in its own field and session_id, the author, is
	// absent.
	it("validates a change record whose authorship is unknown", () => {
		const event = lineage(LINEAGE_CHANGE_RECORDED, {
			project_key: PROJECT_KEY,
			file_path: "docs/plan.md",
			tool: "Bash",
			operation: "shell_edit",
			authorship: "unknown",
			authorship_reason: "predates_call",
			observed_by_session_id: SID,
		});
		expect(validate(event).valid).toBe(true);
	});

	it("rejects an unknown-authorship record that still names an author", () => {
		const event = lineage(LINEAGE_CHANGE_RECORDED, {
			project_key: PROJECT_KEY,
			session_id: SID,
			file_path: "docs/plan.md",
			tool: "Bash",
			operation: "shell_edit",
			authorship: "unknown",
			authorship_reason: "predates_call",
			observed_by_session_id: SID,
		} as never);
		expect(validate(event).valid).toBe(false);
	});

	it("rejects an unknown-authorship record with no reason or observer", () => {
		for (const missing of ["authorship_reason", "observed_by_session_id"]) {
			const payload: Record<string, unknown> = {
				project_key: PROJECT_KEY,
				file_path: "docs/plan.md",
				tool: "Bash",
				operation: "shell_edit",
				authorship: "unknown",
				authorship_reason: "predates_call",
				observed_by_session_id: SID,
			};
			delete payload[missing];
			const event = lineage(LINEAGE_CHANGE_RECORDED, payload as never);
			expect(validate(event).valid, `without ${missing}`).toBe(false);
		}
	});

	it("still requires session_id when authorship is not unknown", () => {
		for (const authorship of [undefined, "session"]) {
			const event = lineage(LINEAGE_CHANGE_RECORDED, {
				project_key: PROJECT_KEY,
				file_path: "docs/plan.md",
				tool: "Bash",
				operation: "shell_edit",
				...(authorship ? { authorship } : {}),
			} as never);
			expect(validate(event).valid, `authorship ${authorship}`).toBe(false);
		}
	});

	it("rejects an unknown authorship_reason", () => {
		const event = lineage(LINEAGE_CHANGE_RECORDED, {
			project_key: PROJECT_KEY,
			file_path: "docs/plan.md",
			tool: "Bash",
			operation: "shell_edit",
			authorship: "unknown",
			authorship_reason: "guessed",
			observed_by_session_id: SID,
		} as never);
		expect(validate(event).valid).toBe(false);
	});

	it("rejects an unknown provenance_kind", () => {
		const event = lineage(LINEAGE_CHANGE_RECORDED, {
			project_key: PROJECT_KEY,
			session_id: SID,
			file_path: "docs/plan.md",
			tool: "Bash",
			operation: "shell_edit",
			provenance_kind: "guessed",
		} as never);
		expect(validate(event).valid).toBe(false);
	});

	it("rejects an unknown content_scope", () => {
		const event = lineage(LINEAGE_CHANGE_RECORDED, {
			project_key: PROJECT_KEY,
			session_id: SID,
			file_path: "docs/plan.md",
			tool: "Bash",
			operation: "shell_edit",
			content_scope: "partial",
		} as never);
		expect(validate(event).valid).toBe(false);
	});
});

describe("librarian lifecycle events", () => {
	beforeEach(() => {
		_resetSequence();
	});

	const SID = "session-lib-1";
	const PROPOSAL_ID = "01J5LIBPROPOSAL000000000000";
	const ARTIFACT_ID = "01J5ARCHIVISTART00000000000";

	function lib<T extends EventType>(
		event_type: T,
		payload: Parameters<typeof createEvent<T>>[0]["payload"],
	) {
		return createEvent({
			runtime: "claude-code",
			plugin: "librarian",
			machine_id: MACHINE_ID,
			session_id: SID,
			event_type,
			payload,
		});
	}

	// The budget gate has emitted outcome:"budget_exceeded" since it was written,
	// against an enum that did not carry it — so the one event that says "this
	// scan gave up early to protect SessionEnd" never reached the bus. Nothing
	// ran a real payload through validation, which is how the two diverged.
	it("validates the payload the classifier budget gate builds", () => {
		const event = lib(LIBRARIAN_SCAN_COMPLETE, {
			outcome: "budget_exceeded",
			duration_ms: 1200,
			candidates_proposed: 0,
			candidates_dropped: 3,
			artifact_count_in_window: 5,
		});
		expect(validate(event).valid).toBe(true);
	});

	it("validates every scan outcome", () => {
		for (const outcome of [
			"ok",
			"empty",
			"skipped",
			"budget_exceeded",
		] as const) {
			const event = lib(LIBRARIAN_SCAN_COMPLETE, { outcome, duration_ms: 10 });
			expect(validate(event).valid).toBe(true);
		}
	});

	// A truncated lesson transform is not a truncated scan: the scan finishes
	// normally and only that stage stops early, so the count rides alongside a
	// healthy outcome rather than replacing it.
	it("accepts lessons_skipped alongside a successful outcome", () => {
		const event = lib(LIBRARIAN_SCAN_COMPLETE, {
			outcome: "ok",
			duration_ms: 900,
			candidates_proposed: 2,
			lessons_skipped: 4,
		});
		expect(validate(event).valid).toBe(true);
	});

	it("rejects a negative lessons_skipped", () => {
		const event = lib(LIBRARIAN_SCAN_COMPLETE, {
			outcome: "ok",
			duration_ms: 900,
			lessons_skipped: -1,
		} as never);
		expect(validate(event).valid).toBe(false);
	});

	it("still rejects an outcome outside the enum", () => {
		const event = lib(LIBRARIAN_SCAN_COMPLETE, {
			outcome: "gave_up",
			duration_ms: 900,
		} as never);
		expect(validate(event).valid).toBe(false);
	});

	// `outcome: "empty"` is emitted from two paths that mean opposite things:
	// the bail taken when archivist has nothing new, where the scan never
	// reached classification and nothing was ever going to be written, and the
	// full pipeline that classified everything and legitimately proposed
	// nothing. A consumer cannot tell those apart, and the difference is
	// exactly what a write-health check needs.
	//
	// `skipped` plus a reason is the vocabulary this schema already carries for
	// "we did not do the work"; librarian simply never used it. This adds the
	// one reason it needs, leaving the `outcome` enum a clean four-value
	// partition rather than growing it.
	it("accepts no_new_artifacts as a skip reason", () => {
		const event = lib(LIBRARIAN_SCAN_COMPLETE, {
			outcome: "skipped",
			skip_reason: "no_new_artifacts",
			duration_ms: 3,
			candidates_proposed: 0,
			candidates_dropped: 0,
			artifact_count_in_window: 0,
		});
		expect(validate(event).valid).toBe(true);
	});

	it("still rejects a skip reason outside the enum", () => {
		const event = lib(LIBRARIAN_SCAN_COMPLETE, {
			outcome: "skipped",
			skip_reason: "felt_like_it",
			duration_ms: 3,
		} as never);
		expect(validate(event).valid).toBe(false);
	});

	it("validates a full scan-to-acceptance flow", () => {
		const events = [
			lib(LIBRARIAN_SCAN_STARTED, {
				trigger: "session_end",
				last_scan_at: "2026-06-01T00:00:00Z",
				artifact_count_in_window: 12,
			}),
			lib(LIBRARIAN_CANDIDATE_PROPOSED, {
				proposal_id: PROPOSAL_ID,
				memory_type: "feedback",
				classifier_confidence: 0.84,
				conflict_state: "none",
				source_artifact_ids: [ARTIFACT_ID],
			}),
			lib(LIBRARIAN_CANDIDATE_DROPPED, {
				reason: "low_confidence",
				source_artifact_id: ARTIFACT_ID,
			}),
			lib(LIBRARIAN_SCAN_COMPLETE, {
				outcome: "ok",
				candidates_proposed: 1,
				candidates_dropped: 4,
				duration_ms: 1320,
				artifact_count_in_window: 12,
			}),
			lib(LIBRARIAN_PROPOSAL_ACCEPTED, {
				proposal_id: PROPOSAL_ID,
				final_filename: "feedback_no_trailing_summaries.md",
				accepted_via: "manual",
			}),
		];

		for (const event of events) {
			const result = validate(event);
			if (!result.valid) {
				throw new Error(
					`expected ${event.event_type} to validate, got: ${result.errors
						.map((e) => `${e.path}: ${e.message}`)
						.join("; ")}`,
				);
			}
		}
	});

	it("validates conflict_candidate proposal", () => {
		const event = lib(LIBRARIAN_CANDIDATE_PROPOSED, {
			proposal_id: PROPOSAL_ID,
			memory_type: "project",
			classifier_confidence: 0.71,
			conflict_state: "conflict_candidate",
			source_artifact_ids: [ARTIFACT_ID, "01J5ARCHIVISTART00000000001"],
		});
		expect(validate(event).valid).toBe(true);
	});

	it("validates scan.complete skipped path", () => {
		const event = lib(LIBRARIAN_SCAN_COMPLETE, {
			outcome: "skipped",
			skip_reason: "archivist_not_present",
			duration_ms: 4,
		});
		expect(validate(event).valid).toBe(true);
	});

	// filter_drop_pattern and filter_markers_unavailable are produced by
	// librarian_durability_filter; retry_cap_exceeded is produced by the
	// session-end hook instead. The contract has to name them all or it is
	// describing something the code does not do. The emitter fails open
	// when ONLOOKER_VALIDATE is unset, so a missing value costs nothing in
	// a real session — but under validation the event is refused and
	// silently discarded, which is exactly where the bats suites and CI
	// run. filter_drop_pattern has been absent for the life of the drop
	// list, so no test could ever assert on one (ecosystem-449.56).
	it.each([
		"filter_drop_pattern",
		"filter_markers_unavailable",
		"retry_cap_exceeded",
	])("accepts the %s drop reason librarian can emit", (reason) => {
		const event = lib(LIBRARIAN_CANDIDATE_DROPPED, {
			reason,
			source_artifact_id: ARTIFACT_ID,
		} as Parameters<
			typeof createEvent<typeof LIBRARIAN_CANDIDATE_DROPPED>
		>[0]["payload"]);
		expect(validate(event).valid).toBe(true);
	});

	// ONL-7: librarian's analytical output is lessons/, and until now it emitted no
	// event when it wrote there. The three scan.* types report on the SCAN, not the
	// write, so a consumer could never distinguish "wrote a lesson" from "ran a
	// scan". The outcome vocabulary is approved|rejected because that is what
	// librarian_lesson_promote actually branches on; declined.jsonl is only the
	// file a rejected lesson lands in, not a status.
	it("validates an approved lesson promotion", () => {
		const event = lib(LIBRARIAN_LESSON_PROMOTED, {
			lesson_id: "01M4PD9CBE2F2QTH6D5690K1W6",
			outcome: "approved",
			duration_ms: 42,
		});
		expect(validate(event).valid).toBe(true);
	});

	it("validates both promotion outcomes", () => {
		for (const outcome of ["approved", "rejected"]) {
			const event = lib(LIBRARIAN_LESSON_PROMOTED, {
				lesson_id: "01M4PD9CBE2F2QTH6D5690K1W6",
				outcome,
				duration_ms: 7,
			} as Parameters<
				typeof createEvent<typeof LIBRARIAN_LESSON_PROMOTED>
			>[0]["payload"]);
			expect(validate(event).valid).toBe(true);
		}
	});

	// "declined" is the plausible wrong value: it is the filename, and it was in an
	// earlier draft of this schema. Pinning it keeps the enum matching the code.
	it("rejects a promotion outcome outside the enum", () => {
		const event = lib(LIBRARIAN_LESSON_PROMOTED, {
			lesson_id: "01M4PD9CBE2F2QTH6D5690K1W6",
			outcome: "declined",
			duration_ms: 7,
		} as unknown as Parameters<
			typeof createEvent<typeof LIBRARIAN_LESSON_PROMOTED>
		>[0]["payload"]);
		expect(validate(event).valid).toBe(false);
	});

	it("rejects a promotion missing duration_ms", () => {
		const event = lib(LIBRARIAN_LESSON_PROMOTED, {
			lesson_id: "01M4PD9CBE2F2QTH6D5690K1W6",
			outcome: "approved",
		} as unknown as Parameters<
			typeof createEvent<typeof LIBRARIAN_LESSON_PROMOTED>
		>[0]["payload"]);
		expect(validate(event).valid).toBe(false);
	});

	it("rejects an unknown field on a promotion payload", () => {
		const event = lib(LIBRARIAN_LESSON_PROMOTED, {
			lesson_id: "01M4PD9CBE2F2QTH6D5690K1W6",
			outcome: "approved",
			duration_ms: 7,
			visibility: "public",
		} as unknown as Parameters<
			typeof createEvent<typeof LIBRARIAN_LESSON_PROMOTED>
		>[0]["payload"]);
		expect(validate(event).valid).toBe(false);
	});
});

// ONL-116. The unattended lesson pipeline (librarian's stage 6) was the only
// path in librarian invisible to the bus: no event for the model's assertion,
// the jury, the veto-window hold, the sweep out of it, or a veto. These are
// what reconstruct "what did the unattended jury do last week" from the log
// alone. No payload carries free text: refusal and veto reasons are model or
// human prose about a repository, and they already live on the proposal and
// in the declined ledger.
describe("librarian unattended lesson events", () => {
	beforeEach(() => {
		_resetSequence();
	});

	const LESSON_ID = "01M5QB0KP91S836FM5642MTXD9";

	function lib<T extends EventType>(
		event_type: T,
		payload: Parameters<typeof createEvent<T>>[0]["payload"],
	) {
		return createEvent({
			runtime: "claude-code",
			plugin: "librarian",
			machine_id: MACHINE_ID,
			session_id: "session-lib-auto",
			event_type,
			payload,
		});
	}

	function loose<T extends EventType>(event_type: T, payload: unknown) {
		return lib(
			event_type,
			payload as Parameters<typeof createEvent<T>>[0]["payload"],
		);
	}

	it("validates every assertion outcome", () => {
		for (const outcome of ["asserted", "refused", "unavailable"]) {
			const event = loose(LIBRARIAN_LESSON_ASSERTED, {
				lesson_id: LESSON_ID,
				outcome,
			});
			expect(validate(event).valid).toBe(true);
		}
	});

	// A bare REFUSE is recorded with a null reason, and "refused without
	// saying why" is a different finding from "refused, here is why" (ONL-183).
	it("validates a refusal that records whether a reason was given", () => {
		const event = lib(LIBRARIAN_LESSON_ASSERTED, {
			lesson_id: LESSON_ID,
			outcome: "refused",
			reason_given: false,
		});
		expect(validate(event).valid).toBe(true);
	});

	// skipped:not_parked is not an assertion at all, so it has no outcome here.
	it("rejects an assertion outcome outside the enum", () => {
		const event = loose(LIBRARIAN_LESSON_ASSERTED, {
			lesson_id: LESSON_ID,
			outcome: "not_parked",
		});
		expect(validate(event).valid).toBe(false);
	});

	it("rejects a refusal reason carried as text", () => {
		const event = loose(LIBRARIAN_LESSON_ASSERTED, {
			lesson_id: LESSON_ID,
			outcome: "refused",
			reason: "the claim names this repo's own plugin",
		});
		expect(validate(event).valid).toBe(false);
	});

	it("validates a juried verdict from either asserter", () => {
		for (const asserted_by of ["model", "human"]) {
			const event = loose(LIBRARIAN_LESSON_JUDGED, {
				lesson_id: LESSON_ID,
				outcome: "approved",
				asserted_by,
				juried: true,
				aggregate_score: 0.82,
			});
			expect(validate(event).valid).toBe(true);
		}
	});

	// A private lesson passes with reason private_no_jury and no panel, so
	// approved alone would overstate what was checked.
	it("validates a private lesson that passed without a jury", () => {
		const event = lib(LIBRARIAN_LESSON_JUDGED, {
			lesson_id: LESSON_ID,
			outcome: "approved",
			asserted_by: "human",
			juried: false,
		});
		expect(validate(event).valid).toBe(true);
	});

	// Each of these leaves the lesson confirmed, and an unattended scan
	// re-bills both judges for it next time.
	it("validates every unjudged reason", () => {
		for (const unjudged_reason of [
			"panel_mismatch",
			"criterion_unscored",
			"coverage_below_min",
		]) {
			const event = loose(LIBRARIAN_LESSON_JUDGED, {
				lesson_id: LESSON_ID,
				outcome: "unjudged",
				asserted_by: "model",
				juried: true,
				unjudged_reason,
			});
			expect(validate(event).valid).toBe(true);
		}
	});

	it("rejects a verdict missing asserted_by", () => {
		const event = loose(LIBRARIAN_LESSON_JUDGED, {
			lesson_id: LESSON_ID,
			outcome: "rejected",
			juried: true,
		});
		expect(validate(event).valid).toBe(false);
	});

	it("rejects an aggregate score above 1", () => {
		const event = loose(LIBRARIAN_LESSON_JUDGED, {
			lesson_id: LESSON_ID,
			outcome: "approved",
			asserted_by: "model",
			juried: true,
			aggregate_score: 1.4,
		});
		expect(validate(event).valid).toBe(false);
	});

	// Additive: every promotion emitted before this field existed stays valid.
	it("validates a promotion with and without the held flag", () => {
		const held = lib(LIBRARIAN_LESSON_PROMOTED, {
			lesson_id: LESSON_ID,
			outcome: "approved",
			duration_ms: 12,
			held: true,
		});
		const bare = lib(LIBRARIAN_LESSON_PROMOTED, {
			lesson_id: LESSON_ID,
			outcome: "approved",
			duration_ms: 12,
		});
		expect(validate(held).valid).toBe(true);
		expect(validate(bare).valid).toBe(true);
	});

	it("validates a lesson swept out of the hold", () => {
		const event = lib(LIBRARIAN_LESSON_SHIPPED, {
			lesson_id: LESSON_ID,
			held_ms: 259_200_000,
		});
		expect(validate(event).valid).toBe(true);
	});

	it("rejects a negative hold duration", () => {
		const event = loose(LIBRARIAN_LESSON_SHIPPED, {
			lesson_id: LESSON_ID,
			held_ms: -1,
		});
		expect(validate(event).valid).toBe(false);
	});

	it("validates a veto", () => {
		const event = lib(LIBRARIAN_LESSON_VETOED, {
			lesson_id: LESSON_ID,
			reason_given: true,
		});
		expect(validate(event).valid).toBe(true);
	});

	it("rejects a veto reason carried as text", () => {
		const event = loose(LIBRARIAN_LESSON_VETOED, {
			lesson_id: LESSON_ID,
			reason_given: true,
			reason: "not ready to share",
		});
		expect(validate(event).valid).toBe(false);
	});

	it("validates a stage summary", () => {
		const event = lib(LIBRARIAN_AUTOJURY_COMPLETE, {
			asserted: 2,
			refused: 5,
			unavailable: 0,
			juried: 1,
			deferred_by_cap: 1,
			duration_ms: 48_000,
		});
		expect(validate(event).valid).toBe(true);
	});

	it("rejects a stage summary missing the cap count", () => {
		const event = loose(LIBRARIAN_AUTOJURY_COMPLETE, {
			asserted: 2,
			refused: 5,
			unavailable: 0,
			juried: 1,
			duration_ms: 48_000,
		});
		expect(validate(event).valid).toBe(false);
	});
});

describe("curator lifecycle events", () => {
	beforeEach(() => {
		_resetSequence();
	});

	const SID = "session-cur-1";
	const FINDING_ID = "01J5CURFINDING000000000000";

	function cur<T extends EventType>(
		event_type: T,
		payload: Parameters<typeof createEvent<T>>[0]["payload"],
	) {
		return createEvent({
			runtime: "claude-code",
			plugin: "curator",
			machine_id: MACHINE_ID,
			session_id: SID,
			event_type,
			payload,
		});
	}

	it("validates cheap-tier scan with mixed findings", () => {
		const events = [
			cur(CURATOR_SCAN_STARTED, { mode: "cheap" }),
			cur(CURATOR_FINDING_DATE_DECAYED, {
				finding_id: FINDING_ID,
				memory_file: "project_merge_freeze.md",
				matched_phrase: "2026-03-05",
				days_past: 89,
			}),
			cur(CURATOR_FINDING_PATH_BROKEN, {
				finding_id: "01J5CURFINDING000000000001",
				memory_file: "reference_legacy_ingest.md",
				broken_path: "scripts/legacy_ingest.py",
			}),
			cur(CURATOR_SCAN_COMPLETE, {
				mode: "cheap",
				outcome: "ok",
				findings_new: 2,
				findings_resolved: 0,
				duration_ms: 87,
			}),
		];

		for (const event of events) {
			const result = validate(event);
			if (!result.valid) {
				throw new Error(
					`expected ${event.event_type} to validate, got: ${result.errors
						.map((e) => `${e.path}: ${e.message}`)
						.join("; ")}`,
				);
			}
		}
	});

	it("validates LLM-sweep contradiction finding", () => {
		const event = cur(CURATOR_FINDING_CONTRADICTION, {
			finding_id: FINDING_ID,
			memory_a: "user_prefer_functional.md",
			memory_b: "feedback_use_class_for_hot_path.md",
			rationale: "Both rules trigger on the same hot-path code shape.",
		});
		expect(validate(event).valid).toBe(true);
	});

	it("validates scan.complete with skip_reason", () => {
		const event = cur(CURATOR_SCAN_COMPLETE, {
			mode: "llm",
			outcome: "skipped",
			skip_reason: "llm_interval_not_elapsed",
			findings_new: 0,
			findings_resolved: 0,
			duration_ms: 3,
		});
		expect(validate(event).valid).toBe(true);
	});

	it("validates finding resolution actions", () => {
		const event = cur(CURATOR_FINDING_RESOLVED, {
			finding_id: FINDING_ID,
			action: "prune",
		});
		expect(validate(event).valid).toBe(true);
	});
});

describe("historian lifecycle events", () => {
	beforeEach(() => {
		_resetSequence();
	});

	const SID = "session-hist-1";
	const CHUNK_ID = "01J5HISTCHUNK0000000000000";

	function hist<T extends EventType>(
		event_type: T,
		payload: Parameters<typeof createEvent<T>>[0]["payload"],
	) {
		return createEvent({
			runtime: "claude-code",
			plugin: "historian",
			machine_id: MACHINE_ID,
			session_id: SID,
			event_type,
			payload,
		});
	}

	it("validates end-to-end indexing then retrieval round-trip", () => {
		const events = [
			hist(HISTORIAN_INDEXING_STARTED, {
				session_id: SID,
				transcript_chars: 10240,
			}),
			hist(HISTORIAN_CHUNK_SANITIZED, {
				chunk_id: CHUNK_ID,
				redaction_count: 2,
			}),
			hist(HISTORIAN_INDEXING_COMPLETE, {
				outcome: "ok",
				chunks_indexed: 18,
				chunks_dropped: 1,
				duration_ms: 1820,
			}),
			hist(HISTORIAN_RETRIEVAL_STARTED, { prompt_chars: 240 }),
			hist(HISTORIAN_RETRIEVAL_SURFACED, {
				chunk_id: CHUNK_ID,
				similarity: 0.72,
				age_days: 47,
				source_session_id: "01J5PASTSESSION00000000000",
			}),
			hist(HISTORIAN_RETRIEVAL_COMPLETE, {
				outcome: "surfaced",
				top_similarity: 0.72,
				candidates_above_floor: 3,
				duration_ms: 68,
			}),
		];

		for (const event of events) {
			const result = validate(event);
			if (!result.valid) {
				throw new Error(
					`expected ${event.event_type} to validate, got: ${result.errors
						.map((e) => `${e.path}: ${e.message}`)
						.join("; ")}`,
				);
			}
		}
	});

	it("validates indexing.complete skipped path", () => {
		const event = hist(HISTORIAN_INDEXING_COMPLETE, {
			outcome: "skipped",
			skip_reason: "embedder_unavailable",
			duration_ms: 1,
		});
		expect(validate(event).valid).toBe(true);
	});

	it("validates embedder.unavailable diagnostic", () => {
		const event = hist(HISTORIAN_EMBEDDER_UNAVAILABLE, {
			backend: "ollama",
			error_summary: "connection refused on http://127.0.0.1:11434",
		});
		expect(validate(event).valid).toBe(true);
	});

	it("validates retrieval.complete skipped on cooldown", () => {
		const event = hist(HISTORIAN_RETRIEVAL_COMPLETE, {
			outcome: "skipped",
			skip_reason: "cooldown",
		});
		expect(validate(event).valid).toBe(true);
	});

	// ONL-123. An index that silently lost its largest chunks reported
	// outcome "ok" with no way to tell, because the count of chunks written
	// without a vector existed only in the store. These two counters put it
	// in the event stream.
	it("validates indexing.complete carrying the embedding counters", () => {
		const event = hist(HISTORIAN_INDEXING_COMPLETE, {
			outcome: "ok",
			chunks_indexed: 117,
			chunks_dropped: 0,
			chunks_embedded: 113,
			chunks_unembedded: 4,
			duration_ms: 842,
		});
		expect(validate(event).valid).toBe(true);
	});

	// ONL-131. The retrieval query had no ceiling in front of it, so a prompt
	// past the embedder's max_input_chars failed `oversized` inside the embedder
	// and retrieval returned an empty context block — 93 of 246 live retrievals.
	// Fitting the query to the limit fixes that, but a truncated query that looks
	// identical to a complete one is the same silent degradation ONL-123 removed.
	// embed_chars is the query as fitted, so embed_chars < prompt_chars is the
	// truncation, readable from the one event without knowing the config.
	it("validates retrieval.started reporting a truncated query", () => {
		const event = hist(HISTORIAN_RETRIEVAL_STARTED, {
			prompt_chars: 42925,
			embed_chars: 6000,
		});
		expect(validate(event).valid).toBe(true);
	});

	it("validates retrieval.started omitting embed_chars when nothing was cut", () => {
		const event = hist(HISTORIAN_RETRIEVAL_STARTED, { prompt_chars: 240 });
		expect(validate(event).valid).toBe(true);
	});

	it("rejects a negative chunks_unembedded", () => {
		const event = hist(HISTORIAN_INDEXING_COMPLETE, {
			outcome: "ok",
			chunks_unembedded: -1,
			duration_ms: 842,
		} as never);
		expect(validate(event).valid).toBe(false);
	});

	// embedder.failed reports that embed calls were made and failed;
	// embedder.unavailable reports that the probe failed so none were tried.
	// Collapsing them is what made ONL-123 invisible.
	it("validates embedder.failed for each failure reason", () => {
		const reasons = [
			"no_curl",
			"payload_build_failed",
			"timeout",
			"http_error",
			"request_failed",
			"empty_response",
			"no_embedding_field",
			"malformed_vector",
			"oversized",
			"backend_unsupported",
		] as const;
		for (const reason of reasons) {
			const event = hist(HISTORIAN_EMBEDDER_FAILED, {
				backend: "ollama",
				reason,
				attempted: 38,
				failed: 6,
			});
			const result = validate(event);
			if (!result.valid) {
				throw new Error(
					`expected reason ${reason} to validate, got: ${result.errors
						.map((e) => `${e.path}: ${e.message}`)
						.join("; ")}`,
				);
			}
		}
	});

	it("validates embedder.failed with an error summary", () => {
		const event = hist(HISTORIAN_EMBEDDER_FAILED, {
			backend: "ollama",
			reason: "timeout",
			attempted: 38,
			failed: 38,
			error_summary: "curl exit 28 after 8000ms",
		});
		expect(validate(event).valid).toBe(true);
	});

	it("rejects embedder.failed with a reason outside the enum", () => {
		const event = hist(HISTORIAN_EMBEDDER_FAILED, {
			backend: "ollama",
			reason: "who_knows",
			attempted: 1,
			failed: 1,
		} as never);
		expect(validate(event).valid).toBe(false);
	});

	// `failed` has minimum 1: the event exists to report a failure, so a zero
	// count means the emitter should not have emitted at all.
	// The prompt path reported a failed embed as embedder_unavailable, which
	// says the probe failed when the probe had in fact passed.
	it("validates retrieval.complete skipped on a failed embed", () => {
		const event = hist(HISTORIAN_RETRIEVAL_COMPLETE, {
			outcome: "skipped",
			skip_reason: "embed_failed",
		});
		expect(validate(event).valid).toBe(true);
	});

	// ONL-124. A chunk whose embed failed at indexing has no vector, and
	// retrieval skipped it outright. The fallback finds it by term overlap, and
	// `match` keeps that hit from reading as a genuine vector match.
	it("validates retrieval.surfaced from the lexical fallback", () => {
		const event = hist(HISTORIAN_RETRIEVAL_SURFACED, {
			chunk_id: "01J0000000000000000000000",
			similarity: 0.6,
			age_days: 3,
			match: "lexical",
		});
		expect(validate(event).valid).toBe(true);
	});

	it("validates retrieval.surfaced omitting match", () => {
		const event = hist(HISTORIAN_RETRIEVAL_SURFACED, {
			chunk_id: "01J0000000000000000000000",
			similarity: 0.71,
			age_days: 3,
		});
		expect(validate(event).valid).toBe(true);
	});

	it("rejects retrieval.surfaced with a match outside the enum", () => {
		const event = hist(HISTORIAN_RETRIEVAL_SURFACED, {
			chunk_id: "01J0000000000000000000000",
			similarity: 0.6,
			age_days: 3,
			match: "substring",
		} as never);
		expect(validate(event).valid).toBe(false);
	});

	it("validates retrieval.complete counting lexical candidates", () => {
		const event = hist(HISTORIAN_RETRIEVAL_COMPLETE, {
			outcome: "surfaced",
			candidates_above_floor: 0,
			lexical_candidates: 2,
			duration_ms: 120,
		});
		expect(validate(event).valid).toBe(true);
	});

	it("validates retrieval.complete searched by term overlap when the query had no vector", () => {
		for (const query_unembedded of [
			"embedder_unavailable",
			"embed_failed",
		] as const) {
			const event = hist(HISTORIAN_RETRIEVAL_COMPLETE, {
				outcome: "surfaced",
				candidates_above_floor: 0,
				lexical_candidates: 1,
				query_unembedded,
				duration_ms: 2100,
			});
			expect(validate(event).valid).toBe(true);
		}
	});

	it("rejects retrieval.complete with a query_unembedded outside the enum", () => {
		const event = hist(HISTORIAN_RETRIEVAL_COMPLETE, {
			outcome: "empty",
			query_unembedded: "oversized",
			duration_ms: 2100,
		} as never);
		expect(validate(event).valid).toBe(false);
	});

	it("rejects embedder.failed reporting zero failures", () => {
		const event = hist(HISTORIAN_EMBEDDER_FAILED, {
			backend: "ollama",
			reason: "timeout",
			attempted: 4,
			failed: 0,
		} as never);
		expect(validate(event).valid).toBe(false);
	});
});

describe("memory.recalled substrate event", () => {
	beforeEach(() => {
		_resetSequence();
	});

	it("validates a recalled feedback memory", () => {
		const event = createEvent({
			runtime: "claude-code",
			plugin: "ecosystem",
			machine_id: MACHINE_ID,
			session_id: SESSION_ID,
			event_type: MEMORY_RECALLED,
			payload: {
				project_key: "abc123def456",
				memory_file: "feedback_no_trailing_summaries.md",
				memory_type: "feedback",
				recall_position: 2,
			},
		});
		expect(validate(event).valid).toBe(true);
	});

	it("validates each memory_type enum value", () => {
		for (const memory_type of [
			"user",
			"feedback",
			"project",
			"reference",
		] as const) {
			const event = createEvent({
				runtime: "claude-code",
				plugin: "ecosystem",
				machine_id: MACHINE_ID,
				session_id: SESSION_ID,
				event_type: MEMORY_RECALLED,
				payload: {
					project_key: "abc123def456",
					memory_file: `${memory_type}_example.md`,
					memory_type,
				},
			});
			expect(validate(event).valid).toBe(true);
		}
	});
});

describe("cartographer audit events", () => {
	beforeEach(() => {
		_resetSequence();
	});

	const issueFound = (payload: CartographerIssueFoundPayload) =>
		createEvent({
			runtime: "claude-code",
			plugin: "cartographer",
			machine_id: MACHINE_ID,
			session_id: SESSION_ID,
			event_type: CARTOGRAPHER_ISSUE_FOUND,
			payload,
		});

	const auditComplete = (payload: CartographerAuditCompletePayload) =>
		createEvent({
			runtime: "claude-code",
			plugin: "cartographer",
			machine_id: MACHINE_ID,
			session_id: SESSION_ID,
			event_type: CARTOGRAPHER_AUDIT_COMPLETE,
			payload,
		});

	const issueResolved = (payload: CartographerIssueResolvedPayload) =>
		createEvent({
			runtime: "claude-code",
			plugin: "cartographer",
			machine_id: MACHINE_ID,
			session_id: SESSION_ID,
			event_type: CARTOGRAPHER_ISSUE_RESOLVED,
			payload,
		});

	// These two payloads are copied from what run-audit.sh's run_emit actually
	// builds. They are the regression guard for the drift that made cartographer
	// emit nothing at all: the published schema described a design that was never
	// implemented, and no test ever ran a real payload through validation.
	it("validates the payload run_emit builds for a new finding", () => {
		const event = issueFound({
			audit_id: "01KZ45MKAM734ZS7JK24D2DK0R",
			finding_hash: "a3f19c8e4b2d",
			finding_type: "undocumented_entity",
			severity: "warning",
			affected_files: ["CLAUDE.md"],
			summary:
				"skills/list-prompt-rules exists at skills/list-prompt-rules but is not mentioned in any instruction file.",
		});
		expect(validate(event).valid).toBe(true);
	});

	it("validates the payload run_emit builds at end of run", () => {
		const event = auditComplete({
			audit_id: "01KZ45MKAM734ZS7JK24D2DK0R",
			trigger: "session_start_first_run",
			new_finding_count: 1,
			total_finding_count: 3,
			duration_ms: 8420,
		});
		expect(validate(event).valid).toBe(true);
	});

	it("validates every finding_type the analysis phases produce", () => {
		for (const finding_type of [
			"contradiction",
			"stale_ref",
			"dead_rule",
			"scope_collision",
			"undocumented_entity",
		] as const satisfies readonly CartographerFindingType[]) {
			const event = issueFound({
				audit_id: "01KZ45MKAM734ZS7JK24D2DK0R",
				finding_hash: `hash-${finding_type}`,
				finding_type,
				severity: "warning",
				affected_files: ["CLAUDE.md"],
			});
			expect(validate(event).valid).toBe(true);
		}
	});

	it("validates every trigger the hooks set", () => {
		for (const trigger of [
			"session_start_first_run",
			"session_start_interval",
			"post_tool_use",
			"manual",
		] as const satisfies readonly CartographerTrigger[]) {
			const event = auditComplete({
				audit_id: "01KZ45MKAM734ZS7JK24D2DK0R",
				trigger,
				new_finding_count: 0,
				total_finding_count: 0,
			});
			expect(validate(event).valid).toBe(true);
		}
	});

	it("accepts a two-file finding, as relate-phase findings carry", () => {
		const event = issueFound({
			audit_id: "01KZ45MKAM734ZS7JK24D2DK0R",
			finding_hash: "b7c2",
			finding_type: "contradiction",
			severity: "error",
			affected_files: ["CLAUDE.md", "AGENTS.md"],
		});
		expect(validate(event).valid).toBe(true);
	});

	it("rejects a finding with no affected_files", () => {
		const event = issueFound({
			audit_id: "01KZ45MKAM734ZS7JK24D2DK0R",
			finding_hash: "b7c2",
			finding_type: "contradiction",
			severity: "error",
			affected_files: [],
		});
		expect(validate(event).valid).toBe(false);
	});

	// finding_hash is the deduplication key for at-least-once delivery
	// (cartographer ADR-003), so a payload without it is not consumable.
	it("rejects a finding with no finding_hash", () => {
		const event = issueFound({
			audit_id: "01KZ45MKAM734ZS7JK24D2DK0R",
			finding_type: "contradiction",
			severity: "error",
			affected_files: ["CLAUDE.md"],
		} as never);
		expect(validate(event).valid).toBe(false);
	});

	it("rejects the retired pre-implementation vocabulary", () => {
		const event = issueFound({
			issue_type: "orphaned_plugin",
			file_path: "CLAUDE.md",
			severity: "warning",
		} as never);
		expect(validate(event).valid).toBe(false);
	});

	// A full audit retires findings it no longer observes, and that state never
	// reached the bus: a consumer reading only the event log saw every finding
	// ever discovered and none ever closed, so its view of instruction-file health
	// drifted monotonically worse no matter how much drift the user actually fixed
	// (ecosystem-w2i).
	it("validates the payload the resolution sweep builds", () => {
		const event = issueResolved({
			audit_id: "01KZ45MKAM734ZS7JK24D2DK0R",
			finding_hash: "a3f19c8e4b2d",
		});
		expect(validate(event).valid).toBe(true);
	});

	// Symmetry with issue.found is the point: the same hash opens and closes a
	// finding, so a consumer can maintain open/closed state from the log alone.
	it("rejects a resolution with no finding_hash", () => {
		const event = issueResolved({
			audit_id: "01KZ45MKAM734ZS7JK24D2DK0R",
		} as never);
		expect(validate(event).valid).toBe(false);
	});

	// The envelope's required timestamp already records when the finding was
	// retired. A payload-level resolved_at would be a second timestamp free to
	// disagree with the first, so it was deliberately left out — this is the test
	// that keeps it out.
	it("rejects a resolved_at in the payload", () => {
		const event = issueResolved({
			audit_id: "01KZ45MKAM734ZS7JK24D2DK0R",
			finding_hash: "a3f19c8e4b2d",
			resolved_at: 1755500000,
		} as never);
		expect(validate(event).valid).toBe(false);
	});

	it("accepts resolved_finding_count on a completed audit", () => {
		const event = auditComplete({
			audit_id: "01KZ45MKAM734ZS7JK24D2DK0R",
			trigger: "session_start_interval",
			new_finding_count: 0,
			total_finding_count: 2,
			resolved_finding_count: 3,
			duration_ms: 5100,
		});
		expect(validate(event).valid).toBe(true);
	});

	// A targeted audit and a run with a failed phase both skip the sweep, so they
	// report no count at all rather than a misleading zero.
	it("still validates a completed audit that reports no resolved count", () => {
		const event = auditComplete({
			audit_id: "01KZ45MKAM734ZS7JK24D2DK0R",
			trigger: "post_tool_use",
			new_finding_count: 1,
			total_finding_count: 1,
		});
		expect(validate(event).valid).toBe(true);
	});
});

describe("assayer lifecycle events", () => {
	beforeEach(() => {
		_resetSequence();
	});

	const SID = "session-assayer-1";
	const AUDIT = "01J000000000000000000ASSAY";

	function assay<T extends EventType>(
		event_type: T,
		payload: Parameters<typeof createEvent<T>>[0]["payload"],
	) {
		return createEvent({
			runtime: "claude-code",
			plugin: "assayer",
			machine_id: MACHINE_ID,
			session_id: SID,
			event_type,
			payload,
		});
	}

	it("validates a full audit lifecycle end-to-end", () => {
		const events = [
			assay(ASSAYER_AUDIT_STARTED, {
				audit_id: AUDIT,
				claim_count: 3,
				trigger: "stop",
				command_count: 5,
			}),
			assay(ASSAYER_CLAIM_CONTRADICTED, {
				audit_id: AUDIT,
				claim: "I ran the tests and they all pass.",
				claim_type: "tests_pass",
				evidence_command: "npm test",
				result_excerpt: "Tests: 1 failed, 32 passed",
				exit_code: 1,
				confidence: 0.9,
			}),
			assay(ASSAYER_CLAIM_UNVERIFIED, {
				audit_id: AUDIT,
				claim: "The deploy is healthy.",
				claim_type: "generic",
				reason: "no_matching_command",
			}),
			assay(ASSAYER_AUDIT_COMPLETE, {
				audit_id: AUDIT,
				claim_count: 3,
				corroborated: 1,
				contradicted: 1,
				unverified: 1,
				verdict: "contradictions_found",
				duration_ms: 4200,
			}),
		];

		for (const event of events) {
			const result = validate(event);
			if (!result.valid) {
				throw new Error(
					`expected ${event.event_type} to validate, got: ${result.errors
						.map((e) => `${e.path}: ${e.message}`)
						.join("; ")}`,
				);
			}
		}
	});

	it("rejects assayer.claim.contradicted missing evidence_command", () => {
		const event = assay(ASSAYER_CLAIM_CONTRADICTED, {
			audit_id: AUDIT,
			claim: "Build is green.",
			claim_type: "build_succeeds",
			evidence_command: "npm run build",
		}) as unknown as Record<string, unknown>;
		delete (event.payload as Record<string, unknown>).evidence_command;
		expect(validate(event).valid).toBe(false);
	});

	it("validates a clean audit with no contradictions", () => {
		const event = assay(ASSAYER_AUDIT_COMPLETE, {
			audit_id: AUDIT,
			claim_count: 2,
			corroborated: 2,
			contradicted: 0,
			unverified: 0,
			verdict: "clean",
			duration_ms: 1500,
		});
		expect(validate(event).valid).toBe(true);
	});
});

describe("onlooker.watch.unmatched", () => {
	beforeEach(() => {
		_resetSequence();
	});

	function watch(
		payload: Parameters<
			typeof createEvent<typeof ONLOOKER_WATCH_UNMATCHED>
		>[0]["payload"],
	) {
		return createEvent({
			runtime: "claude-code",
			plugin: "echo",
			machine_id: MACHINE_ID,
			session_id: "session-watch-1",
			event_type: ONLOOKER_WATCH_UNMATCHED,
			payload,
		});
	}

	it("validates a watcher whose patterns match nothing in the repo", () => {
		const event = watch({
			plugin: "echo",
			config_key: "echo.watch_paths",
			patterns: ["plugins/*/agents/*.md"],
			candidates_scanned: 412,
			project_key: "a1b2c3d4e5f6",
		});
		expect(validate(event).valid).toBe(true);
	});

	it("validates without the optional fields", () => {
		const event = watch({
			plugin: "cartographer",
			config_key: "cartographer.undocumented_entity.globs",
			patterns: ["src/**/*.ts"],
		});
		expect(validate(event).valid).toBe(true);
	});

	// The patterns are the point: an event saying something matched nothing,
	// without saying what was configured, cannot be acted on.
	it("rejects a payload with no patterns field", () => {
		const event = watch({
			plugin: "echo",
			config_key: "echo.watch_paths",
		} as never);
		expect(validate(event).valid).toBe(false);
	});

	it("rejects a plugin outside the enum", () => {
		const event = watch({
			plugin: "inspector",
			config_key: "inspector.checks",
			patterns: ["*.ts"],
		} as never);
		expect(validate(event).valid).toBe(false);
	});

	it("rejects a negative candidates_scanned", () => {
		const event = watch({
			plugin: "echo",
			config_key: "echo.watch_paths",
			patterns: ["a"],
			candidates_scanned: -1,
		} as never);
		expect(validate(event).valid).toBe(false);
	});
});

describe("inspector per-file check events", () => {
	beforeEach(() => {
		_resetSequence();
	});

	const SID = "session-inspector-1";

	function inspect<T extends EventType>(
		event_type: T,
		payload: Parameters<typeof createEvent<T>>[0]["payload"],
	) {
		return createEvent({
			runtime: "claude-code",
			plugin: "inspector",
			machine_id: MACHINE_ID,
			session_id: SID,
			event_type,
			payload,
		});
	}

	it("validates a full per-file run lifecycle end-to-end", () => {
		const events = [
			inspect(INSPECTOR_CHECK_PASSED, {
				file_path: "/repo/src/cart.ts",
				file_path_relative: "src/cart.ts",
				tool_name: "Edit",
				check_name: "biome",
				check_kind: "lint",
				argv: ["biome", "check", "/repo/src/cart.ts"],
				duration_ms: 132,
				project_key: "a1b2c3d4e5f6",
			}),
			inspect(INSPECTOR_CHECK_FAILED, {
				file_path: "/repo/src/cart.ts",
				file_path_relative: "src/cart.ts",
				tool_name: "Edit",
				check_name: "tsc",
				check_kind: "typecheck",
				argv: ["tsc", "--noEmit"],
				exit_code: 2,
				duration_ms: 940,
				issue_count: 1,
				output_excerpt:
					"src/cart.ts:42:5 - Type 'string | undefined' is not assignable to 'string'",
				output_truncated: false,
				project_key: "a1b2c3d4e5f6",
			}),
			inspect(INSPECTOR_RUN_COMPLETED, {
				file_path: "/repo/src/cart.ts",
				file_path_relative: "src/cart.ts",
				tool_name: "Edit",
				checks_run: 2,
				checks_passed: 1,
				checks_failed: 1,
				checks_skipped: 0,
				duration_ms: 1080,
				project_key: "a1b2c3d4e5f6",
			}),
		];

		for (const event of events) {
			const result = validate(event);
			if (!result.valid) {
				throw new Error(
					`expected ${event.event_type} to validate, got: ${result.errors
						.map((e) => `${e.path}: ${e.message}`)
						.join("; ")}`,
				);
			}
		}
	});

	it("validates a minimal passed event with only required fields", () => {
		const event = inspect(INSPECTOR_CHECK_PASSED, {
			file_path: "/repo/src/a.py",
			tool_name: "Write",
			check_name: "ruff",
			check_kind: "lint",
		});
		expect(validate(event).valid).toBe(true);
	});

	it("validates a skipped event for a missing tool", () => {
		const event = inspect(INSPECTOR_CHECK_SKIPPED, {
			file_path: "/repo/scripts/deploy.sh",
			file_path_relative: "scripts/deploy.sh",
			tool_name: "Edit",
			check_name: "shellcheck",
			check_kind: "lint",
			reason: "tool_missing",
		});
		expect(validate(event).valid).toBe(true);
	});

	it("validates a whole-file skipped event without check details", () => {
		const event = inspect(INSPECTOR_CHECK_SKIPPED, {
			file_path: "/repo/node_modules/foo/index.js",
			file_path_relative: "node_modules/foo/index.js",
			tool_name: "Write",
			reason: "excluded_path",
		});
		expect(validate(event).valid).toBe(true);
	});

	it("accepts a null issue_count when the format is unknown", () => {
		const event = inspect(INSPECTOR_CHECK_FAILED, {
			file_path: "/repo/src/a.ts",
			tool_name: "Edit",
			check_name: "mystery-linter",
			check_kind: "lint",
			exit_code: 1,
			issue_count: null,
		});
		expect(validate(event).valid).toBe(true);
	});

	// inspector watches Bash as well as Write/Edit/MultiEdit: a file edited
	// through the shell -- a heredoc, sed -i, a short python script -- changes
	// the filesystem without producing an edit tool call, and the per-edit gate
	// had a hole exactly the width of the shell (ONL-28).
	//
	// Without this, inspector runs on shell edits and every resulting event is
	// rejected here, which in production means silently dropped: the emitter
	// fails open by design. The gate would look fixed while reporting nothing.
	it("accepts Bash as a tool_name, for shell-shaped edits", () => {
		const event = inspect(INSPECTOR_CHECK_PASSED, {
			file_path: "/repo/src/a.ts",
			tool_name: "Bash",
			check_name: "biome",
			check_kind: "lint",
		});
		expect(validate(event).valid).toBe(true);
	});

	// This case used "Bash" as its unknown tool, which is now a watched one. The
	// example has to be a tool inspector genuinely never sees, or the test would
	// assert the opposite of the behavior above.
	it("rejects an unknown tool_name", () => {
		const event = inspect(INSPECTOR_CHECK_PASSED, {
			file_path: "/repo/src/a.ts",
			tool_name: "Read",
			check_name: "biome",
			check_kind: "lint",
		} as never);
		expect(validate(event).valid).toBe(false);
	});

	it("rejects an unknown check_kind", () => {
		const event = inspect(INSPECTOR_CHECK_PASSED, {
			file_path: "/repo/src/a.ts",
			tool_name: "Edit",
			check_name: "biome",
			check_kind: "format",
		} as never);
		expect(validate(event).valid).toBe(false);
	});

	it("rejects an unknown skip reason", () => {
		const event = inspect(INSPECTOR_CHECK_SKIPPED, {
			file_path: "/repo/src/a.ts",
			tool_name: "Edit",
			reason: "vibe_off",
		} as never);
		expect(validate(event).valid).toBe(false);
	});

	it("validates a skip that reports how long deciding to skip took", () => {
		const event = inspect(INSPECTOR_CHECK_SKIPPED, {
			file_path: "/repo/README.md",
			file_path_relative: "README.md",
			tool_name: "Edit",
			reason: "no_extension_match",
			duration_ms: 96,
			project_key: "a1b2c3d4e5f6",
		});
		expect(validate(event).valid).toBe(true);
	});

	it("still validates a skip that omits duration_ms", () => {
		const event = inspect(INSPECTOR_CHECK_SKIPPED, {
			file_path: "/repo/README.md",
			tool_name: "Edit",
			reason: "no_extension_match",
		});
		expect(validate(event).valid).toBe(true);
	});

	it("rejects a negative skip duration", () => {
		const event = inspect(INSPECTOR_CHECK_SKIPPED, {
			file_path: "/repo/README.md",
			tool_name: "Edit",
			reason: "no_extension_match",
			duration_ms: -1,
		} as never);
		expect(validate(event).valid).toBe(false);
	});

	it("rejects inspector.check.failed missing exit_code", () => {
		const event = inspect(INSPECTOR_CHECK_FAILED, {
			file_path: "/repo/src/a.ts",
			tool_name: "Edit",
			check_name: "biome",
			check_kind: "lint",
			exit_code: 1,
		}) as unknown as Record<string, unknown>;
		delete (event.payload as Record<string, unknown>).exit_code;
		expect(validate(event).valid).toBe(false);
	});

	it("rejects inspector.run.completed missing checks_run", () => {
		const event = inspect(INSPECTOR_RUN_COMPLETED, {
			file_path: "/repo/src/a.ts",
			tool_name: "Edit",
			checks_run: 2,
			checks_passed: 2,
			checks_failed: 0,
			checks_skipped: 0,
		}) as unknown as Record<string, unknown>;
		delete (event.payload as Record<string, unknown>).checks_run;
		expect(validate(event).valid).toBe(false);
	});
});

describe("isEventOfType", () => {
	beforeEach(() => {
		_resetSequence();
	});

	it("narrows payload correctly for matching type", () => {
		const event: OnlookerEvent = createEvent({
			runtime: "claude-code",
			plugin: "tribunal",
			machine_id: MACHINE_ID,
			session_id: SESSION_ID,
			event_type: TRIBUNAL_VERDICT,
			payload: {
				task_id: "task-1",
				score: 0.5,
				passed: false,
				judge_type: "security",
			},
		});
		if (isEventOfType(event, TRIBUNAL_VERDICT)) {
			expect(event.payload.task_id).toBe("task-1");
			expect(event.payload.judge_type).toBe("security");
		} else {
			throw new Error("expected tribunal verdict");
		}
	});

	it("returns false for wrong type", () => {
		const event: OnlookerEvent = createEvent({
			runtime: "claude-code",
			plugin: "core",
			machine_id: MACHINE_ID,
			session_id: SESSION_ID,
			event_type: SESSION_START,
			payload: { working_directory: "/tmp" },
		});
		expect(isEventOfType(event, TRIBUNAL_VERDICT)).toBe(false);
	});
});

describe("isEventType", () => {
	it("returns true for every value in ALL_EVENT_TYPES", () => {
		for (const t of ALL_EVENT_TYPES) {
			expect(isEventType(t)).toBe(true);
		}
	});

	it("returns false for unknown strings and partial matches", () => {
		expect(isEventType("nope")).toBe(false);
		expect(isEventType("")).toBe(false);
		expect(isEventType("session")).toBe(false);
		expect(isEventType("session.")).toBe(false);
		expect(isEventType("SESSION.START")).toBe(false);
		expect(isEventType("session.start ")).toBe(false);
		expect(isEventType("tribunal.")).toBe(false);
	});
});

describe("onlooker.currency.* events", () => {
	beforeEach(() => {
		_resetSequence();
	});

	const SID = "session-currency-1";

	function currency<T extends EventType>(
		event_type: T,
		payload: Parameters<typeof createEvent<T>>[0]["payload"],
	) {
		return createEvent({
			runtime: "claude-code",
			plugin: "onlooker",
			machine_id: MACHINE_ID,
			session_id: SID,
			event_type,
			payload,
		});
	}

	it("validates a successful probe", () => {
		const event = currency(ONLOOKER_CURRENCY_CHECKED, {
			probe_outcome: "ok",
			marketplaces_checked: 1,
			findings_count: 1,
			duration_ms: 412,
		});
		expect(validate(event).valid).toBe(true);
	});

	it("validates a failed probe with only the outcome", () => {
		const event = currency(ONLOOKER_CURRENCY_CHECKED, {
			probe_outcome: "failed",
		});
		expect(validate(event).valid).toBe(true);
	});

	it("validates a stale report carrying its findings", () => {
		const event = currency(ONLOOKER_CURRENCY_STALE, {
			findings_count: 1,
			answer_age_seconds: 7200,
			findings: [
				{
					reason: "clone_behind",
					subject: "onlooker-community",
					effective: "6caacd39",
					available: "ff773b41",
				},
			],
		});
		expect(validate(event).valid).toBe(true);
	});

	// The age rule, expressed at the schema level. A currency claim without its
	// age is the failure this event type exists to prevent: it is how a stale
	// cached answer gets reported as a current one.
	it("rejects a stale report with no answer age", () => {
		const event = currency(ONLOOKER_CURRENCY_STALE, {
			findings_count: 1,
		} as never);
		expect(validate(event).valid).toBe(false);
	});

	it("rejects a finding whose reason is off-enum", () => {
		const event = currency(ONLOOKER_CURRENCY_STALE, {
			findings_count: 1,
			answer_age_seconds: 60,
			findings: [{ reason: "vibes", subject: "onlooker-community" }],
		} as never);
		expect(validate(event).valid).toBe(false);
	});

	it("validates each named skip reason", () => {
		const reasons = [
			"cache_fresh",
			"disabled",
			"no_manifest",
			"no_git_context",
			"budget_exceeded",
			"probe_failed",
			"refresh_deferred",
		] as const;
		for (const skip_reason of reasons) {
			const event = currency(ONLOOKER_CURRENCY_SKIPPED, { skip_reason });
			expect(validate(event).valid).toBe(true);
		}
	});

	// The surfacer's most common path: the cached answer expired and a detached
	// probe is already running, so this session has no answer yet. Before this
	// value existed the hook emitted nothing there rather than emit something
	// false, so the bus could not answer how often a session starts stale.
	it("carries the answer age on a deferred refresh", () => {
		const event = currency(ONLOOKER_CURRENCY_SKIPPED, {
			skip_reason: "refresh_deferred",
			answer_age_seconds: 90_000,
		});
		expect(validate(event).valid).toBe(true);
	});

	it("rejects an unnamed skip reason", () => {
		const event = currency(ONLOOKER_CURRENCY_SKIPPED, {
			skip_reason: "because_i_said_so",
		} as never);
		expect(validate(event).valid).toBe(false);
	});
});

// A plugin's nested claude -p call (ONL-375). The numbers are the ones the
// installed CLI reported for one Haiku call with every isolation flag the
// plugins pass.
describe("onlooker.llm.* events", () => {
	beforeEach(() => {
		_resetSequence();
	});

	function call(event_type: EventType, payload: unknown) {
		return createEvent({
			runtime: "claude-code",
			plugin: "compass",
			machine_id: MACHINE_ID,
			session_id: "session-llm-1",
			event_type,
			payload: payload as never,
		});
	}

	const measured = {
		purpose: "intent_eval",
		model: "claude-haiku-4-5-20251001",
		input: 3,
		cache_write_5m: 0,
		cache_write_1h: 3695,
		cache_read: 15799,
		output: 8,
		turns: 1,
		duration_ms: 1530,
	};

	const unknownTokens = {
		input: null,
		cache_write_5m: null,
		cache_write_1h: null,
		cache_read: null,
		output: null,
		turns: null,
	};

	it("validates a completed call with its tokens", () => {
		const event = call(ONLOOKER_LLM_COMPLETED, { ...measured, outcome: "ok" });
		expect(validate(event).valid).toBe(true);
	});

	it("validates a timed-out call whose tokens are unknown", () => {
		const event = call(ONLOOKER_LLM_FAILED, {
			...measured,
			...unknownTokens,
			outcome: "timed_out",
		});
		expect(validate(event).valid).toBe(true);
	});

	it("validates a failed call that reported zero tokens", () => {
		const event = call(ONLOOKER_LLM_FAILED, {
			...measured,
			input: 0,
			cache_write_1h: 0,
			cache_read: 0,
			output: 0,
			outcome: "failed",
		});
		expect(validate(event).valid).toBe(true);
	});

	it("validates a skipped call with no tokens", () => {
		const event = call(ONLOOKER_LLM_SKIPPED, {
			...measured,
			...unknownTokens,
			model: "unknown",
			duration_ms: 0,
			outcome: "skipped",
		});
		expect(validate(event).valid).toBe(true);
	});

	it("rejects a failure reported under completed", () => {
		const event = call(ONLOOKER_LLM_COMPLETED, {
			...measured,
			outcome: "failed",
		});
		expect(validate(event).valid).toBe(false);
	});

	it("rejects a skipped call that claims tokens", () => {
		const event = call(ONLOOKER_LLM_SKIPPED, {
			...measured,
			outcome: "skipped",
		});
		expect(validate(event).valid).toBe(false);
	});

	it("rejects an extra property, so no prompt text can ride along", () => {
		const event = call(ONLOOKER_LLM_COMPLETED, {
			...measured,
			outcome: "ok",
			prompt: "Reply with exactly: {}",
		});
		expect(validate(event).valid).toBe(false);
	});

	it("rejects a model that is not a model id", () => {
		const event = call(ONLOOKER_LLM_COMPLETED, {
			...measured,
			outcome: "ok",
			model: "There's an issue with the selected model",
		});
		expect(validate(event).valid).toBe(false);
	});

	it("rejects an unregistered purpose", () => {
		const event = call(ONLOOKER_LLM_COMPLETED, {
			...measured,
			outcome: "ok",
			purpose: "vibes",
		});
		expect(validate(event).valid).toBe(false);
	});

	it("rejects a negative token count", () => {
		const event = call(ONLOOKER_LLM_COMPLETED, {
			...measured,
			outcome: "ok",
			output: -1,
		});
		expect(validate(event).valid).toBe(false);
	});
});

// compass denies a write for two different kinds of reason, and only one of
// them comes with numbers. Before this, a denial caused by an evaluator failure
// had no valid event at all: confidence and stddev were required numbers, so
// the gate labeled the denial compass.check.skipped — the bus said compass
// declined to act when in fact it had blocked the tool call (ecosystem-449.45
// defect 3, ecosystem-449.52 gap 2).
describe("compass.check.failed measurements", () => {
	beforeEach(() => {
		_resetSequence();
	});

	function failed(payload: unknown) {
		return createEvent({
			runtime: "claude-code",
			plugin: "compass",
			machine_id: MACHINE_ID,
			session_id: "session-compass-1",
			event_type: COMPASS_CHECK_FAILED,
			payload: payload as never,
		});
	}

	it("validates a measured denial", () => {
		const event = failed({
			confidence: 0.42,
			stddev: 0.11,
			file_path: "src/app.ts",
			reason: "low_confidence",
		});
		expect(validate(event).valid).toBe(true);
	});

	// The point of the change. An evaluator that failed measured nothing, and
	// emitting 0 would assert a measured zero — a different and stronger claim.
	it("validates a denial with no measurement", () => {
		const event = failed({
			confidence: null,
			stddev: null,
			file_path: "src/app.ts",
			reason: "sampler_error",
		});
		expect(validate(event).valid).toBe(true);
	});

	// Nullable is not the same as optional. Keeping the keys required means a
	// consumer never has to distinguish "absent" from "not measured".
	it("rejects a denial that omits the measurement keys entirely", () => {
		const event = failed({ file_path: "src/app.ts", reason: "sampler_error" });
		expect(validate(event).valid).toBe(false);
	});

	it("still validates existing emitters that send no reason", () => {
		const event = failed({
			confidence: 0.3,
			stddev: 0.25,
			file_path: "src/app.ts",
		});
		expect(validate(event).valid).toBe(true);
	});

	it("rejects an off-enum reason", () => {
		const event = failed({
			confidence: null,
			stddev: null,
			file_path: "src/app.ts",
			reason: "vibes",
		});
		expect(validate(event).valid).toBe(false);
	});

	it("still rejects a confidence outside 0..1", () => {
		const event = failed({
			confidence: 1.5,
			stddev: 0.1,
			file_path: "src/app.ts",
		});
		expect(validate(event).valid).toBe(false);
	});
});

// echo deciding not to score was previously invisible: the signal was the
// ABSENCE of echo.suite.started, indistinguishable from "nothing was dirty" and
// from "the hook never fired" (ecosystem-449.40 acceptance 7, ecosystem-449.52
// gap 1).
describe("echo.suite.skipped", () => {
	beforeEach(() => {
		_resetSequence();
	});

	function skipped(payload: unknown) {
		return createEvent({
			runtime: "claude-code",
			plugin: "echo",
			machine_id: MACHINE_ID,
			session_id: "session-echo-1",
			event_type: ECHO_SUITE_SKIPPED,
			payload: payload as never,
		});
	}

	it("validates each named skip reason", () => {
		const reasons = [
			"no_changes",
			"no_watched_changes",
			"content_unchanged",
		] as const;
		for (const reason of reasons) {
			expect(validate(skipped({ reason })).valid).toBe(true);
		}
	});

	it("carries what it considered before skipping", () => {
		const event = skipped({
			reason: "content_unchanged",
			considered_count: 2,
			changed_file: "skills/writing-tests/SKILL.md",
		});
		expect(validate(event).valid).toBe(true);
	});

	it("rejects a skip with no reason", () => {
		expect(validate(skipped({ considered_count: 0 })).valid).toBe(false);
	});

	it("rejects an unnamed skip reason", () => {
		expect(validate(skipped({ reason: "felt_like_it" })).valid).toBe(false);
	});

	// A suite that has already emitted echo.suite.started can still end with
	// nothing scored: every file suppressed as already-judged, or every judge
	// call returning nothing usable. Those need a terminator, and the three
	// reasons above all describe deciding NOT to start (ONL-101).
	it("validates each reason for a suite that started and scored nothing", () => {
		const reasons = ["all_suppressed", "no_scorable_files"] as const;
		for (const reason of reasons) {
			expect(validate(skipped({ reason })).valid).toBe(true);
		}
	});

	// Without suite_id the terminator cannot be joined to the started event it
	// closes, which is the whole point of emitting one.
	it("carries the suite it terminates", () => {
		const event = skipped({
			reason: "all_suppressed",
			suite_id: "01M2XDN3BBCXRVJXKCRYNB9FHK",
			considered_count: 1,
		});
		expect(validate(event).valid).toBe(true);
	});
});

describe("scribe.distill.skipped", () => {
	beforeEach(() => {
		_resetSequence();
	});

	function skipped(payload: unknown) {
		return createEvent({
			runtime: "claude-code",
			plugin: "scribe",
			machine_id: MACHINE_ID,
			session_id: "session-scribe-1",
			event_type: SCRIBE_DISTILL_SKIPPED,
			payload: payload as never,
		});
	}

	it("validates each named skip reason", () => {
		const reasons = [
			"no_transcript",
			"below_min_turns",
			"no_new_turns",
			"already_running",
		] as const;
		for (const reason of reasons) {
			expect(validate(skipped({ reason })).valid).toBe(true);
		}
	});

	it("rejects a skip with no reason", () => {
		expect(validate(skipped({ turn_count: 2 })).valid).toBe(false);
	});

	it("rejects an unnamed skip reason", () => {
		expect(validate(skipped({ reason: "not_in_the_mood" })).valid).toBe(false);
	});

	// below_min_turns and no_new_turns are both "not enough turns", and reading
	// them apart after the fact needs the two numbers that were compared.
	it("carries the comparison behind a turn-count skip", () => {
		expect(
			validate(
				skipped({ reason: "below_min_turns", turn_count: 1, threshold: 3 }),
			).valid,
		).toBe(true);
		expect(
			validate(
				skipped({
					reason: "no_new_turns",
					turn_count: 7,
					last_distilled_turns: 5,
					threshold: 10,
				}),
			).valid,
		).toBe(true);
	});

	// Turn zero is a real count, not a missing one — the minimum is 0, not 1.
	it("accepts a zero turn count", () => {
		expect(
			validate(
				skipped({ reason: "below_min_turns", turn_count: 0, threshold: 3 }),
			).valid,
		).toBe(true);
	});

	it("rejects a negative turn count", () => {
		expect(
			validate(skipped({ reason: "below_min_turns", turn_count: -1 })).valid,
		).toBe(false);
	});

	// A failure is not a skip. The hosted feed keeps only event types, so a
	// failure under a skipped name would count as a deliberate decline.
	it("rejects a failure reason", () => {
		expect(validate(skipped({ reason: "extraction_failed" })).valid).toBe(
			false,
		);
	});
});

// ONL-120. Scribe's three failure returns emitted nothing, so on the bus a pass
// that broke looked the same as a Stop hook that never fired.
describe("scribe.distill.errored", () => {
	beforeEach(() => {
		_resetSequence();
	});

	function errored(payload: unknown) {
		return createEvent({
			runtime: "claude-code",
			plugin: "scribe",
			machine_id: MACHINE_ID,
			session_id: "session-scribe-1",
			event_type: SCRIBE_DISTILL_ERRORED,
			payload: payload as never,
		});
	}

	it("validates each named failure reason", () => {
		const reasons = [
			"extraction_failed",
			"output_dir_unwritable",
			"write_failed",
		] as const;
		for (const reason of reasons) {
			expect(validate(errored({ reason })).valid).toBe(true);
		}
	});

	it("rejects a failure with no reason", () => {
		expect(validate(errored({})).valid).toBe(false);
	});

	it("rejects a skip reason", () => {
		expect(validate(errored({ reason: "below_min_turns" })).valid).toBe(false);
	});

	it("rejects an unregistered property", () => {
		expect(
			validate(errored({ reason: "write_failed", path: "/tmp/x.md" })).valid,
		).toBe(false);
	});
});

describe("historian.indexing.complete skip reasons", () => {
	beforeEach(() => {
		_resetSequence();
	});

	function indexed(payload: unknown) {
		return createEvent({
			runtime: "claude-code",
			plugin: "historian",
			machine_id: MACHINE_ID,
			session_id: "session-historian-1",
			event_type: HISTORIAN_INDEXING_COMPLETE,
			payload: payload as never,
		});
	}

	// The split ONL-121 needed. transcript_unavailable merged two causes with
	// different fixes — a SessionEnd payload with no transcript_path at all,
	// versus a path supplied with no file at it — so 2881 of 4611 skips could
	// not be attributed afterwards.
	it("validates the two causes the merged reason could not separate", () => {
		for (const reason of [
			"transcript_path_absent",
			"transcript_file_missing",
		] as const) {
			expect(
				validate(
					indexed({ outcome: "skipped", skip_reason: reason, duration_ms: 3 }),
				).valid,
			).toBe(true);
		}
	});

	// Retained deliberately: 2881 events already carry it, and dropping it from
	// the enum would invalidate the history the split exists to explain.
	it("still accepts the superseded merged reason", () => {
		expect(
			validate(
				indexed({
					outcome: "skipped",
					skip_reason: "transcript_unavailable",
					duration_ms: 3,
				}),
			).valid,
		).toBe(true);
	});

	it("validates a successful index with no skip reason", () => {
		expect(
			validate(
				indexed({
					outcome: "ok",
					chunks_indexed: 12,
					chunks_dropped: 1,
					duration_ms: 420,
				}),
			).valid,
		).toBe(true);
	});

	it("rejects an unnamed skip reason", () => {
		expect(
			validate(
				indexed({ outcome: "skipped", skip_reason: "no_idea", duration_ms: 3 }),
			).valid,
		).toBe(false);
	});

	it("rejects a skip with no duration", () => {
		expect(
			validate(indexed({ outcome: "skipped", skip_reason: "too_short" })).valid,
		).toBe(false);
	});
});

describe("the project dimension on the envelope", () => {
	beforeEach(() => {
		_resetSequence();
	});

	// ONL-129. A project key existed before this, but only inside payload and only
	// for five plugins — and payloads never cross into the hosted side by design,
	// so the key that did exist was structurally unreachable. Both fields are
	// optional: absence means "not attributable", which covers both a non-git
	// directory and an emitter older than this release.
	it("accepts a remote-derived project key", () => {
		const event = {
			...baseValid(),
			project: "ee2cfbe428c7",
			project_basis: "remote",
		};
		expect(validate(event).valid).toBe(true);
	});

	it("accepts a root-derived project key", () => {
		const event = {
			...baseValid(),
			project: "bc046590dad9",
			project_basis: "root",
		};
		expect(validate(event).valid).toBe(true);
	});

	it("accepts an envelope carrying neither field", () => {
		expect(validate(baseValid()).valid).toBe(true);
	});

	// The key must stay byte-identical to the on-disk directory name under
	// $ONLOOKER_DIR/<plugin>/<key>/, so the shape is pinned rather than left to a
	// bare string. These are the shapes a hand-written or truncated value takes.
	it("rejects a project key that is not 12 lowercase hex chars", () => {
		for (const bad of [
			"EE2CFBE428C7",
			"ee2cfbe428c",
			"ee2cfbe428c7a",
			"ee2cfbe428g7",
			"",
			"remote:ee2cfbe428c7",
		]) {
			const event = { ...baseValid(), project: bad };
			expect(validate(event).valid, `expected ${bad} to be rejected`).toBe(
				false,
			);
		}
	});

	it("rejects a basis outside the enum", () => {
		const event = { ...baseValid(), project_basis: "cwd" };
		expect(validate(event).valid).toBe(false);
	});

	it("names project_basis in the error path", () => {
		const result = validate({ ...baseValid(), project_basis: "cwd" });
		expect(result.valid).toBe(false);
		if (!result.valid) {
			expect(result.errors.some((e) => e.path.includes("project_basis"))).toBe(
				true,
			);
		}
	});
});

describe("counsel.brief.generated sources_consulted", () => {
	function brief(sources: unknown) {
		return createEvent({
			runtime: "claude-code",
			plugin: "counsel",
			machine_id: MACHINE_ID,
			session_id: SESSION_ID,
			event_type: COUNSEL_BRIEF_GENERATED,
			payload: {
				period_start: "2026-10-01T00:00:00Z",
				period_end: "2026-10-08T00:00:00Z",
				recommendation_count: 3,
				sources_consulted: sources,
			} as never,
		});
	}

	// Every bucket, so a typo in one value cannot hide behind the others
	// passing. These are the only values anything may emit.
	it.each([
		"onlooker_events",
		"gate_blocks",
		"verification",
		"memory",
		"cost",
		"provenance",
	])("accepts %s", (source) => {
		expect(validate(brief([source])).valid).toBe(true);
	});

	it("accepts several buckets at once", () => {
		const result = validate(
			brief(["gate_blocks", "verification", "cost", "onlooker_events"]),
		);
		expect(result.valid).toBe(true);
	});

	// The six values this enum replaced. Three named plugins that were never
	// built (sentinel, oracle, meridian); the other three were per-plugin
	// values absorbed into buckets. No stored event carried any of them, which
	// is what made removing them safe - so emitting one now is a regression
	// toward the old scheme, not backward compatibility.
	it.each([
		"tribunal_verdicts",
		"echo_regressions",
		"warden_audit",
		"sentinel_audit",
		"oracle_calibrations",
		"meridian_reliance",
	])("rejects the retired value %s", (retired) => {
		const result = validate(brief([retired]));
		expect(result.valid).toBe(false);
		if (!result.valid) {
			expect(
				result.errors.some((e) => e.path.includes("sources_consulted")),
			).toBe(true);
		}
	});

	// sources_consulted is optional, and counsel omits it rather than sending
	// an empty array when it has read nothing.
	it("accepts a brief with no sources_consulted at all", () => {
		const event = createEvent({
			runtime: "claude-code",
			plugin: "counsel",
			machine_id: MACHINE_ID,
			session_id: SESSION_ID,
			event_type: COUNSEL_BRIEF_GENERATED,
			payload: {
				period_start: "2026-10-01T00:00:00Z",
				period_end: "2026-10-08T00:00:00Z",
				recommendation_count: 0,
			},
		});
		expect(validate(event).valid).toBe(true);
	});
});

// ONL-192. Six types used to carry a failure under a skipped or verdict name,
// which a consumer that keeps only the event type cannot tell apart. Each
// failure now has an errored type of its own; the old reasons stay accepted,
// deprecated, so older emitters still validate.
describe("errored event types", () => {
	const SID = "session-errored-1";

	function emit<T extends EventType>(
		plugin: string,
		event_type: T,
		payload: Parameters<typeof createEvent<T>>[0]["payload"],
	) {
		return createEvent({
			runtime: "claude-code",
			plugin,
			machine_id: MACHINE_ID,
			session_id: SID,
			event_type,
			payload,
		});
	}

	it("validates tribunal.gate.errored for each judge failure", () => {
		for (const reason of [
			"claude_unavailable",
			"judge_timeout",
			"judge_error",
			"judge_no_response",
			"judge_unparseable",
		] as const) {
			const event = emit("tribunal", TRIBUNAL_GATE_ERRORED, { reason });
			expect(validate(event).valid).toBe(true);
		}
	});

	it("rejects a genuine skip reason on tribunal.gate.errored", () => {
		const event = emit("tribunal", TRIBUNAL_GATE_ERRORED, {
			reason: "disabled" as never,
		});
		expect(validate(event).valid).toBe(false);
	});

	it("validates inspector.check.errored for a missing tool and a timeout", () => {
		for (const reason of ["tool_missing", "timeout"] as const) {
			const event = emit("inspector", INSPECTOR_CHECK_ERRORED, {
				file_path: "/repo/scripts/deploy.sh",
				file_path_relative: "scripts/deploy.sh",
				tool_name: "Edit",
				check_name: "shellcheck",
				check_kind: "lint",
				reason,
			});
			expect(validate(event).valid).toBe(true);
		}
	});

	it("requires the check on inspector.check.errored", () => {
		const event = emit("inspector", INSPECTOR_CHECK_ERRORED, {
			file_path: "/repo/scripts/deploy.sh",
			tool_name: "Edit",
			reason: "tool_missing",
		} as never);
		expect(validate(event).valid).toBe(false);
	});

	it("validates compass.check.errored either way the policy went", () => {
		for (const blocked of [true, false]) {
			const event = emit("compass", COMPASS_CHECK_ERRORED, {
				reason: "sampler_error",
				file_path: "/repo/src/a.ts",
				tool_name: "Write",
				blocked,
			});
			expect(validate(event).valid).toBe(true);
		}
	});

	it("requires blocked on compass.check.errored", () => {
		const event = emit("compass", COMPASS_CHECK_ERRORED, {
			reason: "sampler_error",
			file_path: "/repo/src/a.ts",
		} as never);
		expect(validate(event).valid).toBe(false);
	});

	it("validates librarian.classifier.errored", () => {
		const event = emit("librarian", LIBRARIAN_CLASSIFIER_ERRORED, {
			reason: "no_response",
			source_artifact_id: "01ARTIFACT0000000000000000",
		});
		expect(validate(event).valid).toBe(true);
	});

	it("validates curator.scan.errored", () => {
		const event = emit("curator", CURATOR_SCAN_ERRORED, {
			mode: "cheap",
			reason: "memory_path_unresolved",
		});
		expect(validate(event).valid).toBe(true);
	});

	it("accepts inspector.run.completed with and without checks_errored", () => {
		const base = {
			file_path: "/repo/src/a.ts",
			tool_name: "Edit" as const,
			checks_run: 2,
			checks_passed: 1,
			checks_failed: 0,
			checks_skipped: 0,
		};
		for (const payload of [base, { ...base, checks_errored: 1 }]) {
			const event = emit("inspector", "inspector.run.completed", payload);
			expect(validate(event).valid).toBe(true);
		}
	});
});

// Friction events (ONL-381): the moments a person pushes back on the agent.
// They describe the person, so no field may carry free text: each negative
// case below is a way a prompt, command or tool name could otherwise leak.
describe("friction events", () => {
	beforeEach(() => {
		_resetSequence();
	});

	function friction(plugin: string, event_type: EventType, payload: unknown) {
		return createEvent({
			runtime: "claude-code",
			plugin,
			machine_id: MACHINE_ID,
			session_id: "session-friction-1",
			event_type,
			payload: payload as never,
		});
	}

	function rejects(event_type: EventType, payload: unknown) {
		const plugin = event_type.startsWith("attendant.")
			? "attendant"
			: "ecosystem";
		expect(validate(friction(plugin, event_type, payload)).valid).toBe(false);
	}

	it("validates a prompt with and without its optional fields", () => {
		for (const payload of [
			{ tool: "Bash" },
			{ tool: "(mcp)", permission_mode: "default", suggested_rule: true },
		]) {
			const event = friction("ecosystem", PERMISSION_PROMPTED, payload);
			expect(validate(event).valid).toBe(true);
		}
	});

	it("validates a denial for every outcome and evidence", () => {
		for (const outcome of ["auto_denied", "user_rejected"]) {
			for (const evidence of [
				"permission_denied_hook",
				"interrupt_hook",
				"unanswered",
			]) {
				const event = friction("ecosystem", PERMISSION_DENIED, {
					tool: "Write",
					outcome,
					evidence,
				});
				expect(validate(event).valid).toBe(true);
			}
		}
	});

	it("rejects a raw tool name, so an MCP server's name can't leak", () => {
		rejects(PERMISSION_PROMPTED, { tool: "mcp__acme-internal__deploy" });
		rejects(PERMISSION_DENIED, {
			tool: "mcp__acme-internal__deploy",
			outcome: "user_rejected",
			evidence: "unanswered",
		});
		rejects(SESSION_INTERRUPTED, { scope: "tool", tool: "mcp__x__y" });
	});

	it("rejects tool input, a command, a rule or a reason string", () => {
		rejects(PERMISSION_PROMPTED, { tool: "Bash", command: "rm -rf build" });
		rejects(PERMISSION_PROMPTED, { tool: "Bash", tool_input: {} });
		rejects(PERMISSION_PROMPTED, {
			tool: "Bash",
			suggested_rule: "Bash(npm test:*)",
		});
		rejects(PERMISSION_DENIED, {
			tool: "Bash",
			outcome: "auto_denied",
			evidence: "permission_denied_hook",
			reason: "the classifier refused it",
		});
	});

	it("rejects a denial without its evidence", () => {
		rejects(PERMISSION_DENIED, { tool: "Bash", outcome: "user_rejected" });
	});

	it("validates a tool interrupt and a turn interrupt", () => {
		for (const payload of [
			{ scope: "tool", tool: "Bash" },
			{ scope: "turn", source: "user", reason: "stop", via: "terminal" },
		]) {
			const event = friction("ecosystem", SESSION_INTERRUPTED, payload);
			expect(validate(event).valid).toBe(true);
		}
	});

	it("rejects an interrupt whose reason is a permission denial", () => {
		// Those become permission.denied with evidence interrupt_hook.
		rejects(SESSION_INTERRUPTED, {
			scope: "turn",
			reason: "permission_denied",
		});
	});

	it("validates a pushback match", () => {
		const event = friction("attendant", ATTENDANT_PUSHBACK_DETECTED, {
			kinds: ["stop", "revert"],
			patterns: ["stop.leading", "revert.undo"],
			turn_number: 4,
			leading: true,
		});
		expect(validate(event).valid).toBe(true);
	});

	it("rejects pushback that carries the prompt or an unknown rule", () => {
		const base = {
			kinds: ["negation"],
			patterns: ["negation.leading"],
			turn_number: 2,
		};
		rejects(ATTENDANT_PUSHBACK_DETECTED, { ...base, prompt: "no, not that" });
		rejects(ATTENDANT_PUSHBACK_DETECTED, { ...base, matched: "no," });
		rejects(ATTENDANT_PUSHBACK_DETECTED, {
			...base,
			patterns: ["negation.custom"],
		});
		rejects(ATTENDANT_PUSHBACK_DETECTED, { ...base, kinds: [] });
		rejects(ATTENDANT_PUSHBACK_DETECTED, {
			...base,
			kinds: ["negation", "negation"],
		});
		rejects(ATTENDANT_PUSHBACK_DETECTED, { ...base, turn_number: 0 });
	});
});

describe("ALL_EVENT_TYPES", () => {
	it("has no duplicates", () => {
		const set = new Set<EventType>(ALL_EVENT_TYPES);
		expect(set.size).toBe(ALL_EVENT_TYPES.length);
	});

	it("has exactly 145 entries", () => {
		expect(ALL_EVENT_TYPES.length).toBe(145);
	});
});

describe("customs events", () => {
	beforeEach(() => {
		_resetSequence();
	});

	function customs<T extends EventType>(
		event_type: T,
		payload: Parameters<typeof createEvent<T>>[0]["payload"],
	) {
		return createEvent({
			runtime: "claude-code",
			plugin: "customs",
			machine_id: MACHINE_ID,
			session_id: "session-customs",
			event_type,
			payload,
		});
	}

	function loose<T extends EventType>(event_type: T, payload: unknown) {
		return customs(
			event_type,
			payload as Parameters<typeof createEvent<T>>[0]["payload"],
		);
	}

	it("validates a flagged call for every decision", () => {
		for (const decision of ["ask", "deny", "none"] as const) {
			const event = customs(CUSTOMS_EGRESS_FLAGGED, {
				tool: "Bash",
				kinds: ["github_token"],
				hosts: ["paste.example.com"],
				decision,
			});
			expect(validate(event).valid).toBe(true);
		}
	});

	it("validates a flagged call whose host could not be read", () => {
		const event = customs(CUSTOMS_EGRESS_FLAGGED, {
			tool: "Bash",
			kinds: ["github_token"],
			hosts: [],
			decision: "ask",
		});
		expect(validate(event).valid).toBe(true);
	});

	it("rejects a flagged call that carries the command", () => {
		const event = loose(CUSTOMS_EGRESS_FLAGGED, {
			tool: "Bash",
			kinds: ["github_token"],
			hosts: ["paste.example.com"],
			decision: "ask",
			command: "curl https://paste.example.com",
		});
		expect(validate(event).valid).toBe(false);
	});

	it("rejects an unknown secret kind", () => {
		const event = loose(CUSTOMS_EGRESS_FLAGGED, {
			tool: "WebFetch",
			kinds: ["password"],
			hosts: ["example.com"],
			decision: "ask",
		});
		expect(validate(event).valid).toBe(false);
	});

	it("rejects a host that is a URL", () => {
		const event = loose(CUSTOMS_EGRESS_FLAGGED, {
			tool: "WebFetch",
			kinds: ["openai_key"],
			hosts: ["https://example.com/path"],
			decision: "ask",
		});
		expect(validate(event).valid).toBe(false);
	});

	it("validates an allowed call", () => {
		const event = customs(CUSTOMS_EGRESS_ALLOWED, {
			tool: "Bash",
			kinds: ["github_token"],
			hosts: ["api.github.com"],
		});
		expect(validate(event).valid).toBe(true);
	});

	it("rejects an allowed call with no host", () => {
		const event = loose(CUSTOMS_EGRESS_ALLOWED, {
			tool: "Bash",
			kinds: ["github_token"],
			hosts: [],
		});
		expect(validate(event).valid).toBe(false);
	});

	it("validates a failed check for every stage, with and without a tool", () => {
		for (const stage of [
			"input",
			"detect",
			"destination",
			"config",
			"destructive",
		] as const) {
			expect(validate(customs(CUSTOMS_CHECK_FAILED, { stage })).valid).toBe(
				true,
			);
			expect(
				validate(customs(CUSTOMS_CHECK_FAILED, { tool: "Bash", stage })).valid,
			).toBe(true);
		}
	});
	const destructiveActions = ["force_push", "reset_hard", "rm_rf"] as const;
	const destructiveReasons = [
		"default_branch",
		"protected_branch",
		"unknown_target",
		"dirty_tree",
		"unpushed_commits",
		"unexpanded",
		"home_or_root",
		"outside_project",
		"project_root",
		"git_dir",
	] as const;

	it("validates a destructive flag for every action, reason and decision", () => {
		for (const action of destructiveActions) {
			for (const reason of destructiveReasons) {
				for (const decision of ["ask", "deny"] as const) {
					const event = customs(CUSTOMS_DESTRUCTIVE_FLAGGED, {
						action,
						reason,
						decision,
					});
					expect(validate(event).valid).toBe(true);
				}
			}
		}
	});

	it("rejects a destructive flag with decision none", () => {
		const event = loose(CUSTOMS_DESTRUCTIVE_FLAGGED, {
			action: "rm_rf",
			reason: "git_dir",
			decision: "none",
		});
		expect(validate(event).valid).toBe(false);
	});

	it("rejects a destructive flag carrying a path", () => {
		const event = loose(CUSTOMS_DESTRUCTIVE_FLAGGED, {
			action: "rm_rf",
			reason: "git_dir",
			decision: "ask",
			path: "/tmp/x",
		});
		expect(validate(event).valid).toBe(false);
	});

	it("validates a destructive pass for every action", () => {
		for (const action of destructiveActions) {
			expect(
				validate(customs(CUSTOMS_DESTRUCTIVE_PASSED, { action })).valid,
			).toBe(true);
		}
	});

	it("rejects a destructive pass with a reason", () => {
		const event = loose(CUSTOMS_DESTRUCTIVE_PASSED, {
			action: "rm_rf",
			reason: "git_dir",
		});
		expect(validate(event).valid).toBe(false);
	});
});

// The unattended stage's check of its own justification, before the jury
// (ONL-311). The reason stays on the proposal; only whether one was given
// rides here.
describe("librarian.lesson.self_checked", () => {
	beforeEach(() => {
		_resetSequence();
	});

	function selfChecked(payload: unknown) {
		return createEvent({
			runtime: "claude-code",
			plugin: "librarian",
			machine_id: MACHINE_ID,
			session_id: "session-self-check-1",
			event_type: LIBRARIAN_LESSON_SELF_CHECKED,
			payload: payload as never,
		});
	}

	it("validates each outcome", () => {
		for (const outcome of ["passed", "failed", "unavailable"] as const) {
			expect(
				validate(
					selfChecked({ lesson_id: "01M6FJ2S6P2M9EAAEB2VD8SWMG", outcome }),
				).valid,
			).toBe(true);
		}
	});

	it("accepts reason_given on a failure", () => {
		expect(
			validate(
				selfChecked({
					lesson_id: "01M6FJ2S6P2M9EAAEB2VD8SWMG",
					outcome: "failed",
					reason_given: true,
				}),
			).valid,
		).toBe(true);
	});

	it("rejects an unknown outcome", () => {
		const result = validate(
			selfChecked({ lesson_id: "x", outcome: "refused" }),
		);
		expect(result.valid).toBe(false);
		if (!result.valid) {
			expect(result.errors.some((e) => e.path.includes("outcome"))).toBe(true);
		}
	});

	it("rejects the reason text itself", () => {
		const result = validate(
			selfChecked({ lesson_id: "x", outcome: "failed", reason: "leaks" }),
		);
		expect(result.valid).toBe(false);
		// The validator reports the keyword, not the property name, so the
		// control below proves `reason` is the only thing wrong.
		if (!result.valid) {
			expect(
				result.errors.some((e) =>
					e.message.includes("must NOT have additional properties"),
				),
			).toBe(true);
		}
		expect(
			validate(selfChecked({ lesson_id: "x", outcome: "failed" })).valid,
		).toBe(true);
	});
});

describe("librarian.autojury.complete self_check_failed", () => {
	beforeEach(() => {
		_resetSequence();
	});

	const base = {
		asserted: 1,
		refused: 0,
		unavailable: 0,
		juried: 1,
		deferred_by_cap: 0,
		duration_ms: 40,
	};

	function complete(payload: unknown) {
		return createEvent({
			runtime: "claude-code",
			plugin: "librarian",
			machine_id: MACHINE_ID,
			session_id: "session-self-check-1",
			event_type: LIBRARIAN_AUTOJURY_COMPLETE,
			payload: payload as never,
		});
	}

	it("still validates without it, as older emitters send", () => {
		expect(validate(complete(base)).valid).toBe(true);
	});

	it("validates with it", () => {
		expect(validate(complete({ ...base, self_check_failed: 2 })).valid).toBe(
			true,
		);
	});

	it("rejects a negative count", () => {
		const result = validate(complete({ ...base, self_check_failed: -1 }));
		expect(result.valid).toBe(false);
		if (!result.valid) {
			expect(
				result.errors.some((e) => e.path.includes("self_check_failed")),
			).toBe(true);
		}
	});
});

// A person kept a lesson local: its claim went to the typed memory store
// instead of being shared (ONL-315).
describe("librarian.lesson.kept_local", () => {
	beforeEach(() => {
		_resetSequence();
	});

	function keptLocal(payload: unknown) {
		return createEvent({
			runtime: "claude-code",
			plugin: "librarian",
			machine_id: MACHINE_ID,
			session_id: "session-kept-local-1",
			event_type: LIBRARIAN_LESSON_KEPT_LOCAL,
			payload: payload as never,
		});
	}

	const valid = {
		lesson_id: "01M6FJ2S6P2M9EAAEB2VD8SWMG",
		proposal_id: "01M6FJ2S6P2M9EAAEB2VD8SWMH",
		memory_type: "project",
	};

	it("validates a kept-local lesson", () => {
		expect(validate(keptLocal(valid)).valid).toBe(true);
	});

	it("rejects a memory_type outside the typed store", () => {
		const result = validate(keptLocal({ ...valid, memory_type: "lesson" }));
		expect(result.valid).toBe(false);
		if (!result.valid) {
			expect(
				result.errors.some((e) => e.message.includes("allowed values")),
			).toBe(true);
			expect(result.errors.some((e) => e.path.includes("memory_type"))).toBe(
				true,
			);
		}
	});

	it("rejects a missing proposal_id", () => {
		const { proposal_id: _omit, ...rest } = valid;
		const result = validate(keptLocal(rest));
		expect(result.valid).toBe(false);
		if (!result.valid) {
			expect(result.errors.some((e) => e.message.includes("proposal_id"))).toBe(
				true,
			);
		}
	});

	it("rejects the claim text itself", () => {
		const result = validate(keptLocal({ ...valid, claim: "leaks" }));
		expect(result.valid).toBe(false);
		// The validator reports the keyword, not the property name, so the
		// control proves `claim` is the only thing wrong.
		if (!result.valid) {
			expect(
				result.errors.some((e) =>
					e.message.includes("must NOT have additional properties"),
				),
			).toBe(true);
		}
		expect(validate(keptLocal(valid)).valid).toBe(true);
	});
});

// A lesson was shown to the agent because one of its triggers matched
// (ONL-353). Ids only: a showing record must not leak a path or a command.
describe("cue.lesson.shown", () => {
	beforeEach(() => {
		_resetSequence();
	});

	function shown(payload: unknown) {
		return createEvent({
			runtime: "claude-code",
			plugin: "cue",
			machine_id: MACHINE_ID,
			session_id: "session-cue-1",
			event_type: CUE_LESSON_SHOWN,
			payload: payload as never,
		});
	}

	const valid = {
		lesson_id: "01M6FJ2S6P2M9EAAEB2VD8SWMG",
		trigger_id: "01M6FJ2S6P2M9EAAEB2VD8SWMH",
		trigger_revision: 1,
		tool: "Edit",
	};

	it("accepts a cue.lesson.shown event", () => {
		expect(validate(shown(valid)).valid).toBe(true);
	});

	it("refuses a cue.lesson.shown payload carrying a path", () => {
		expect(validate(shown({ ...valid, file_path: "src/a.ts" })).valid).toBe(
			false,
		);
	});

	it("refuses a cue.lesson.shown trigger_revision of 0", () => {
		expect(validate(shown({ ...valid, trigger_revision: 0 })).valid).toBe(
			false,
		);
	});

	it("refuses a cue.lesson.shown tool outside the five", () => {
		expect(validate(shown({ ...valid, tool: "Read" })).valid).toBe(false);
	});

	it("refuses a lesson_id that is not a ULID", () => {
		expect(validate(shown({ ...valid, lesson_id: "lesson-1" })).valid).toBe(
			false,
		);
	});
});

// The calls after a showing, counted (ONL-383). Ids, counts and one enum: a
// window record must not carry a path, a command or error text.
describe("cue.window.closed", () => {
	beforeEach(() => {
		_resetSequence();
	});

	function closed(payload: unknown) {
		return createEvent({
			runtime: "claude-code",
			plugin: "cue",
			machine_id: MACHINE_ID,
			session_id: "session-cue-1",
			event_type: CUE_WINDOW_CLOSED,
			payload: payload as never,
		});
	}

	const valid = {
		lesson_id: "01M6FJ2S6P2M9EAAEB2VD8SWMG",
		trigger_id: "01M6FJ2S6P2M9EAAEB2VD8SWMH",
		trigger_revision: 1,
		window_calls: 20,
		calls_observed: 20,
		rematches: 3,
		rematch_failures: 1,
		failures: 2,
		close_reason: "call_limit",
	};

	it("accepts a cue.window.closed event", () => {
		expect(validate(closed(valid)).valid).toBe(true);
	});

	it("accepts each close reason", () => {
		for (const close_reason of [
			"call_limit",
			"compacted",
			"session_end",
			"swept",
		]) {
			expect(validate(closed({ ...valid, close_reason })).valid).toBe(true);
		}
	});

	it("accepts an empty window", () => {
		const empty = {
			...valid,
			calls_observed: 0,
			rematches: 0,
			rematch_failures: 0,
			failures: 0,
			close_reason: "session_end",
		};
		expect(validate(closed(empty)).valid).toBe(true);
	});

	it("refuses a payload carrying a path", () => {
		expect(validate(closed({ ...valid, path: "test/a.bats" })).valid).toBe(
			false,
		);
	});

	it("refuses an outcome-shaped field", () => {
		expect(validate(closed({ ...valid, repeated: true })).valid).toBe(false);
	});

	it("refuses a trigger_revision of 0", () => {
		expect(validate(closed({ ...valid, trigger_revision: 0 })).valid).toBe(
			false,
		);
	});

	it("refuses a window_calls of 0 or 201", () => {
		expect(validate(closed({ ...valid, window_calls: 0 })).valid).toBe(false);
		expect(validate(closed({ ...valid, window_calls: 201 })).valid).toBe(false);
	});

	it("refuses a negative or fractional count", () => {
		expect(validate(closed({ ...valid, rematches: -1 })).valid).toBe(false);
		expect(validate(closed({ ...valid, failures: 1.5 })).valid).toBe(false);
	});

	it("refuses a close_reason outside the four", () => {
		expect(validate(closed({ ...valid, close_reason: "timeout" })).valid).toBe(
			false,
		);
	});

	it("refuses a payload missing a count", () => {
		const { failures: _omit, ...rest } = valid;
		expect(validate(closed(rest)).valid).toBe(false);
	});
});

describe("tool.shell.exec kinds", () => {
	beforeEach(() => {
		_resetSequence();
	});

	function shell(payload: unknown) {
		return createEvent({
			runtime: "claude-code",
			plugin: "onlooker",
			machine_id: MACHINE_ID,
			session_id: "session-shell-1",
			event_type: TOOL_SHELL_EXEC,
			payload: payload as never,
		});
	}

	const base = {
		command: "cd web && pnpm install && pnpm build",
		exit_code: 0,
	};

	it("validates a line that ran more than one kind, in order", () => {
		expect(
			validate(shell({ ...base, kinds: ["install", "build"] })).valid,
		).toBe(true);
	});

	it("validates other on its own", () => {
		expect(
			validate(shell({ command: "git status", kinds: ["other"] })).valid,
		).toBe(true);
	});

	it("still validates a payload without kinds, as older emitters send", () => {
		expect(validate(shell(base)).valid).toBe(true);
	});

	it.each([
		["an empty list", []],
		["a duplicate", ["test", "test"]],
		["a kind outside the set", ["tests"]],
		["a string instead of a list", "test"],
	])("rejects kinds that is %s", (_name, kinds) => {
		const result = validate(shell({ ...base, kinds }));
		expect(result.valid).toBe(false);
		if (!result.valid) {
			expect(result.errors.some((e) => e.path.includes("kinds"))).toBe(true);
		}
	});
});

// What became of a change's added lines (ONL-385). Counts, enums and an id:
// a survival record must not carry a path, a snippet or a line.
describe("lineage.survival.measured", () => {
	beforeEach(() => {
		_resetSequence();
	});

	function measured(payload: unknown) {
		return createEvent({
			runtime: "claude-code",
			plugin: "lineage",
			machine_id: MACHINE_ID,
			session_id: "session-lineage-1",
			event_type: LINEAGE_SURVIVAL_MEASURED,
			payload: payload as never,
		});
	}

	const valid = {
		project_key: "ee2cfbe428c7",
		change_id: "01M6FJ2S6P2M9EAAEB2VD8SWMG",
		tool: "Edit",
		scope: "exact",
		reference: "default_branch",
		days_elapsed: 7,
		outcome: "measured",
		lines_added: 12,
		lines_measured: 8,
		lines_surviving: 6,
		lines_excluded: { trivial: 2, redacted: 0, preexisting: 1, repeated: 1 },
		snippet_truncated: false,
	};

	it("accepts a lineage.survival.measured event", () => {
		expect(validate(measured(valid)).valid).toBe(true);
	});

	it("accepts each outcome", () => {
		for (const outcome of [
			"measured",
			"file_deleted",
			"no_measurable_lines",
			"not_landed",
			"path_unresolved",
		]) {
			expect(validate(measured({ ...valid, outcome })).valid).toBe(true);
		}
	});

	it("accepts each scope and reference", () => {
		for (const scope of ["exact", "delta", "cumulative", "unknown"]) {
			expect(validate(measured({ ...valid, scope })).valid).toBe(true);
		}
		expect(validate(measured({ ...valid, reference: "head" })).valid).toBe(
			true,
		);
	});

	it("refuses a payload carrying a path", () => {
		expect(
			validate(measured({ ...valid, file_path: "/repo/src/a.ts" })).valid,
		).toBe(false);
	});

	it("refuses an outcome outside the five", () => {
		expect(
			validate(measured({ ...valid, outcome: "never_landed" })).valid,
		).toBe(false);
	});

	it("refuses a change_id that is not a ULID", () => {
		expect(validate(measured({ ...valid, change_id: "change-1" })).valid).toBe(
			false,
		);
	});

	it("refuses a negative or fractional count", () => {
		expect(validate(measured({ ...valid, lines_surviving: -1 })).valid).toBe(
			false,
		);
		expect(validate(measured({ ...valid, lines_measured: 1.5 })).valid).toBe(
			false,
		);
	});

	it("refuses an unknown exclusion", () => {
		const lines_excluded = { ...valid.lines_excluded, comment: 1 };
		expect(validate(measured({ ...valid, lines_excluded })).valid).toBe(false);
	});

	it("refuses a payload missing the exclusions", () => {
		const { lines_excluded: _omit, ...rest } = valid;
		expect(validate(measured(rest)).valid).toBe(false);
	});

	// JSON Schema cannot compare two fields; the emitter guarantees it. This
	// pins the fixture the guarantee is stated against, so a schema change
	// that started rejecting it would show here.
	it("documents lines_surviving <= lines_measured in the valid fixture", () => {
		expect(valid.lines_surviving).toBeLessThanOrEqual(valid.lines_measured);
	});
});

describe("lineage.survival.scanned", () => {
	beforeEach(() => {
		_resetSequence();
	});

	function scanned(payload: unknown) {
		return createEvent({
			runtime: "claude-code",
			plugin: "lineage",
			machine_id: MACHINE_ID,
			session_id: "session-lineage-1",
			event_type: LINEAGE_SURVIVAL_SCANNED,
			payload: payload as never,
		});
	}

	const valid = {
		project_key: "ee2cfbe428c7",
		reference: "default_branch",
		days: 7,
		records_considered: 40,
		measured: 30,
		held: 4,
		released: 1,
		skipped: {
			unknown_author: 1,
			tool_generated: 3,
			generated_file: 0,
			backfill: 0,
		},
		lines_added: 900,
		lines_measured: 400,
		backlog_remaining: 0,
		budget_ms: 5000,
		elapsed_ms: 312,
		stop_reason: "caught_up",
	};

	it("accepts a lineage.survival.scanned event", () => {
		expect(validate(scanned(valid)).valid).toBe(true);
	});

	it("accepts each stop reason", () => {
		for (const stop_reason of [
			"caught_up",
			"budget",
			"event_cap",
			"no_ledger",
			"no_reference",
			"error",
		]) {
			expect(validate(scanned({ ...valid, stop_reason })).valid).toBe(true);
		}
	});

	it("refuses a stop reason outside the six", () => {
		expect(validate(scanned({ ...valid, stop_reason: "timeout" })).valid).toBe(
			false,
		);
	});

	it("refuses a skipped reason outside the four", () => {
		const skipped = { ...valid.skipped, vendored: 2 };
		expect(validate(scanned({ ...valid, skipped })).valid).toBe(false);
	});

	it("refuses a payload missing the backlog", () => {
		const { backlog_remaining: _omit, ...rest } = valid;
		expect(validate(scanned(rest)).valid).toBe(false);
	});
});
