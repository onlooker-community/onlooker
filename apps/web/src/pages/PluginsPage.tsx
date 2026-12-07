import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { listPlugins, type PluginsOverview } from "../api/pluginsApi";
import { PALETTE } from "../components/palette";
import Sparkline from "../components/Sparkline";
import { Lead, Loading, Panel } from "../components/ui";
import { describeError } from "../lib/apiErrors";
import type { Load } from "../lib/load";
import { pluginPath } from "../lib/pluginPath";
import {
	overviewFinding,
	PERIOD_WEEKS,
	percent,
	type RankedPlugin,
	rankPlugins,
	readerTimeZone,
} from "../lib/pluginTrend";
import { plural } from "../lib/sessionRollup";

// Every plugin's last twelve weeks, worst trend first (ONL-327). The question
// is "is anything getting worse?", so the page answers it in a sentence before
// the rows.

const muted = { color: PALETTE.muted, fontSize: "0.85em" } as const;

const DIRECTION: Record<
	RankedPlugin["trend"]["direction"],
	{ label: string; color: string }
> = {
	worse: { label: "Worse", color: PALETTE.danger },
	better: { label: "Better", color: PALETTE.accent },
	flat: { label: "Flat", color: PALETTE.muted },
};

function Row({ plugin }: { plugin: RankedPlugin }) {
	const { trend } = plugin;
	const direction = trend.thin
		? { label: "Too few to call", color: PALETTE.muted }
		: DIRECTION[trend.direction];
	const total = plugin.weeks.reduce((sum, w) => sum + w.sessions, 0);
	return (
		<li
			style={{
				display: "flex",
				flexWrap: "wrap",
				alignItems: "center",
				gap: "var(--space-1) var(--space-4)",
				padding: "var(--space-3) 0",
				borderBottom: `2px solid ${PALETTE.border}`,
			}}
		>
			<Link
				to={pluginPath(plugin.name)}
				style={{ color: PALETTE.accent, fontWeight: 700 }}
			>
				{plugin.name}
			</Link>
			<Sparkline weeks={plugin.weeks} />
			<span style={{ fontVariantNumeric: "tabular-nums" }}>
				{trend.current.rate === null
					? `No sessions in the last ${PERIOD_WEEKS} weeks`
					: `${percent(trend.current.rate)} failed, last ${PERIOD_WEEKS} weeks`}
			</span>
			<span style={{ color: direction.color, fontWeight: 700 }}>
				{direction.label}
			</span>
			<span style={muted}>
				{plural(total, "session")} · installed on{" "}
				{plural(plugin.installed_machines, "machine")}
			</span>
		</li>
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
			<Lead testId="plugins-finding">{overviewFinding(ranked)}</Lead>
			{ranked.length > 0 ? (
				<Panel title="Last 12 weeks" icon="Plug">
					<ul
						data-testid="plugin-rows"
						style={{ margin: 0, padding: 0, listStyle: "none" }}
					>
						{ranked.map((plugin) => (
							<Row key={plugin.name} plugin={plugin} />
						))}
					</ul>
				</Panel>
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
