import { TIMED_PLUGINS } from "@onlooker/plugin-health";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { listPlugins, type PluginsOverview } from "../api/pluginsApi";
import { PALETTE } from "../components/palette";
import Sparkline from "../components/Sparkline";
import { Caption, Lead, Loading, Panel } from "../components/ui";
import VerdictPlate from "../components/VerdictPlate";
import { describeError } from "../lib/apiErrors";
import type { Load } from "../lib/load";
import { pluginPath } from "../lib/pluginPath";
import {
	byVerdict,
	compared,
	durationOrDash,
	overviewLead,
	speedCaption,
	speedSummary,
	speedVerdict,
} from "../lib/pluginSpeed";
import {
	PERIOD_WEEKS,
	percent,
	type RankedPlugin,
	rankPlugins,
	readerTimeZone,
} from "../lib/pluginTrend";

// Every plugin's last twelve weeks (ONL-327), and how long its runs take
// (ONL-368). The questions are "is anything failing more?" and "is anything
// getting slower?", kept apart because they are different problems, so the
// page answers both in a sentence before the table.

const muted = { color: PALETTE.muted, fontSize: "0.85em" } as const;

const TH = {
	padding: "var(--space-2) var(--space-3) var(--space-2) 0",
	textAlign: "left",
	fontFamily: "var(--font-data)",
	fontSize: "var(--text-data-sm)",
	fontWeight: 400,
	letterSpacing: "1px",
	textTransform: "uppercase",
	color: PALETTE.muted,
	borderBottom: `2px solid ${PALETTE.border}`,
} as const;

const TD = {
	padding: "var(--space-2) var(--space-3) var(--space-2) 0",
	borderBottom: `2px solid ${PALETTE.border}`,
	verticalAlign: "middle",
} as const;

const NUM = {
	...TD,
	textAlign: "right",
	fontVariantNumeric: "tabular-nums",
} as const;
const NUM_TH = { ...TH, textAlign: "right" } as const;

function Row({ plugin }: { plugin: RankedPlugin }) {
	const { trend } = plugin;
	const summary = speedSummary(plugin.timing);
	return (
		<tr>
			<th scope="row" style={{ ...TD, textAlign: "left", fontWeight: 700 }}>
				<Link
					to={pluginPath(plugin.name)}
					style={{
						display: "inline-flex",
						alignItems: "center",
						minHeight: "44px",
						color: PALETTE.accent,
					}}
				>
					{plugin.name}
				</Link>
			</th>
			<td style={TD}>
				<Sparkline weeks={plugin.weeks} />
			</td>
			<td style={NUM}>{trend.current.sessions}</td>
			<td style={NUM}>
				{trend.current.rate === null ? "—" : percent(trend.current.rate)}
			</td>
			<td style={NUM}>
				{durationOrDash(summary?.current.period.median_ms ?? null)}
			</td>
			<td style={NUM}>
				{durationOrDash(summary?.current.period.p95_ms ?? null)}
			</td>
			<td style={TD}>{compared(summary)}</td>
			<td style={TD}>
				<VerdictPlate verdict={speedVerdict(plugin)} />
			</td>
		</tr>
	);
}

/**
 * What the timing columns rest on, said once under the table: nothing at all
 * (timing is off everywhere), or which plugins have no run times and why.
 */
function TimingNote({ ranked }: { ranked: RankedPlugin[] }) {
	// `== null`: an API older than ONL-368 sends no field at all.
	if (ranked.every((p) => p.timing == null)) {
		return (
			<p data-testid="timing-off" style={{ margin: 0, ...muted }}>
				Run times need timing turned on. Use{" "}
				<code>onlooker plugin-timing on</code>.
			</p>
		);
	}
	const untimed = ranked.filter((p) => p.timing == null).map((p) => p.name);
	const never = untimed.filter((name) => !TIMED_PLUGINS.has(name));
	const quiet = untimed.filter((name) => TIMED_PLUGINS.has(name));
	return (
		<p data-testid="timing-note" style={{ margin: 0, ...muted }}>
			Run times come from plugins that report how long a run took.
			{never.length > 0
				? ` ${never.join(", ")} ${never.length === 1 ? "doesn't" : "don't"} report one.`
				: ""}
			{quiet.length > 0
				? ` No run times from ${quiet.join(", ")} in the last 12 weeks.`
				: ""}
		</p>
	);
}

export default function PluginsPage() {
	const [read, setRead] = useState<Load<PluginsOverview>>({ kind: "loading" });

	useEffect(() => {
		let active = true;
		listPlugins(readerTimeZone())
			.then((value) => {
				if (active) setRead({ kind: "loaded", value });
			})
			.catch((error: unknown) => {
				if (active)
					setRead({
						kind: "failed",
						message: describeError(error, "Plugin history could not be read."),
					});
			});
		return () => {
			active = false;
		};
	}, []);

	if (read.kind === "loading")
		return <Loading label="Reading plugin history…" />;
	if (read.kind === "failed") {
		return (
			<p role="alert" style={{ color: PALETTE.danger }}>
				{read.message}
			</p>
		);
	}

	const { silent, unclassified } = read.value;
	const ranked = rankPlugins(read.value.plugins);

	return (
		<div>
			<Lead testId="plugins-finding">{overviewLead(ranked)}</Lead>
			{ranked.length > 0 ? (
				<>
					<Caption>{speedCaption()}</Caption>
					<Panel title={`Last ${PERIOD_WEEKS} weeks`} icon="Plug">
						<Caption>
							Needs a look first. Failing and slow are different problems, so
							they are shown side by side.
						</Caption>
						<div style={{ overflowX: "auto" }}>
							<table
								data-testid="plugin-rows"
								aria-label="Plugin failures and run times"
								style={{
									width: "100%",
									minWidth: "52rem",
									borderCollapse: "collapse",
								}}
							>
								<thead>
									<tr>
										<th scope="col" style={TH}>
											Plugin
										</th>
										<th scope="col" style={TH}>
											12 weeks
										</th>
										<th scope="col" style={NUM_TH}>
											Sessions
										</th>
										<th scope="col" style={NUM_TH}>
											Failed
										</th>
										<th scope="col" style={NUM_TH}>
											Typical run
										</th>
										<th scope="col" style={NUM_TH}>
											Slowest typical
										</th>
										<th scope="col" style={TH}>
											Compared with before
										</th>
										<th scope="col" style={TH}>
											What it means
										</th>
									</tr>
								</thead>
								<tbody>
									{byVerdict(ranked).map((plugin) => (
										<Row key={plugin.name} plugin={plugin} />
									))}
								</tbody>
							</table>
						</div>
						<div style={{ marginTop: "var(--space-3)" }}>
							<TimingNote ranked={ranked} />
						</div>
					</Panel>
				</>
			) : null}
			{silent.length > 0 ? (
				<p style={{ margin: "var(--space-3) 0 0", ...muted }}>
					Installed, no events in 12 weeks: {silent.join(", ")}.
				</p>
			) : null}
			{unclassified.length > 0 ? (
				<p style={{ margin: "var(--space-2) 0 0", ...muted }}>
					Unclassified: {unclassified.join(", ")}.
				</p>
			) : null}
		</div>
	);
}
