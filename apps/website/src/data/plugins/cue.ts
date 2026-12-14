import type { PluginProse } from "./types";

export const cue: PluginProse = {
	slug: "cue",
	name: "Cue",
	tagline: "The lesson, at the moment it applies.",
	category: "memory",
	problem:
		"A lesson in your pool helps only if the agent has it in mind at the right moment. Loaded at the start of a session, it competes with everything else in context and is easy to miss by the time the agent edits the file it was about. Left out, it is never seen at all.",
	howItWorks: [
		"You give a lesson triggers with the onlooker CLI: a file glob such as **/schema.ts, or the words a command starts with. The CLI compiles them; you never write a regular expression.",
		"At SessionStart, Cue asks the CLI which lessons apply to this repository and arms the session with their triggers.",
		"After each Edit, Write, MultiEdit, NotebookEdit or Bash call, Cue checks the call against those triggers. When one matches, the lesson's claim reaches the agent as context, at most two per call and each lesson once per session.",
		"It never allows, asks or denies anything, and its event records which lesson was shown, not the path, command or claim.",
	],
};
