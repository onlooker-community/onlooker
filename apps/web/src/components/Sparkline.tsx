import type { PluginWeek } from "../api/pluginsApi";
import { weeklyRates } from "../lib/pluginTrend";
import { PALETTE } from "./palette";

// FailureRateChart's marks at row size, for the Plugins list (ONL-327).
// aria-hidden: the row's text already states the rate and the direction.

const BAR = 6;
const GAP = 2;
const HEIGHT = 20;

export default function Sparkline({ weeks }: { weeks: PluginWeek[] }) {
	const rates = weeklyRates(weeks);
	return (
		<svg
			aria-hidden="true"
			width={weeks.length * (BAR + GAP)}
			height={HEIGHT}
			style={{ flex: "none" }}
		>
			{weeks.map((week, i) => {
				const rate = rates[i];
				if (rate === null) return null;
				const h = Math.max(1, rate * HEIGHT);
				return (
					<rect
						key={week.week_start}
						x={i * (BAR + GAP)}
						y={HEIGHT - h}
						width={BAR}
						height={h}
						fill={rate > 0 ? PALETTE.danger : PALETTE.accent}
					/>
				);
			})}
		</svg>
	);
}
