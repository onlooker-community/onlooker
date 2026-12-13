import { describe, expect, it } from "vitest";
import { formatUsd } from "./money";

describe("formatUsd", () => {
	it("shows dollars and cents", () => {
		expect(formatUsd(48.2)).toBe("$48.20");
		expect(formatUsd(0.56)).toBe("$0.56");
		expect(formatUsd(5)).toBe("$5.00");
	});

	it("separates thousands", () => {
		expect(formatUsd(1204)).toBe("$1,204.00");
		expect(formatUsd(1234567.891)).toBe("$1,234,567.89");
	});

	it("rounds to the cent", () => {
		expect(formatUsd(0.005)).toBe("$0.01");
		expect(formatUsd(2.345)).toBe("$2.35");
	});

	// "$0.00" would say it was free.
	it("shows a cost under half a cent as under a cent", () => {
		expect(formatUsd(0.0049)).toBe("<$0.01");
		expect(formatUsd(0.000001)).toBe("<$0.01");
	});

	it("shows zero, and anything that isn't a cost, as $0.00", () => {
		expect(formatUsd(0)).toBe("$0.00");
		expect(formatUsd(-1)).toBe("$0.00");
		expect(formatUsd(Number.NaN)).toBe("$0.00");
	});
});
