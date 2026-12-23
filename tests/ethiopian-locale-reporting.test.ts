import { describe, expect, it } from "vitest";
import { ETHIOPIAN_MONTH_NAMES_AM, calendarMonthNames, formatEthiopianDate } from "../src/calendar/ethiopian-locale.js";
import { compareDailyPractice, compareStrategicObjectives, reportingRange, validateFiveYearPlan } from "../src/reports/reporting-periods.js";
import { MYFIN_APP_ECOSYSTEM, assertEcosystemLaunchAllowed, getEcosystemApp } from "../src/integration/app-ecosystem.js";

describe("Ethiopian calendar localization", () => {
  it("exposes all thirteen Amharic month names including Pagume", () => {
    expect(ETHIOPIAN_MONTH_NAMES_AM).toHaveLength(13);
    expect(ETHIOPIAN_MONTH_NAMES_AM[0]).toBe("መስከረም");
    expect(ETHIOPIAN_MONTH_NAMES_AM[12]).toBe("ጳጉሜን");
    expect(calendarMonthNames("ETHIOPIAN", "am")).toEqual(ETHIOPIAN_MONTH_NAMES_AM);
  });
  it("formats E.C. dates with Amharic month names", () => {
    expect(formatEthiopianDate({ year: 2018, month: 1, day: 1 })).toBe("1 መስከረም 2018 ዓ.ም.");
    expect(formatEthiopianDate({ year: 2018, month: 13, day: 5 })).toContain("ጳጉሜን");
  });
});

describe("ledger reporting periods", () => {
  it("returns daily and Monday-to-Sunday weekly ranges", () => {
    expect(reportingRange("daily", "2026-12-15").start).toBe("2026-12-15");
    expect(reportingRange("weekly", "2026-12-15", "GREGORIAN")).toEqual({ start: "2026-12-14", end: "2026-12-20", label: "2026-12-14 – 2026-12-20" });
  });
  it("uses Ethiopian month and year boundaries by default", () => {
    const month = reportingRange("monthly", "2026-09-15");
    expect(month.start).toMatch(/^2026-09-/);
    expect(month.label).toContain("መስከረም");
    expect(reportingRange("annual", "2026-09-15").label).toContain("ዓ.ም.");
  });
  it("validates five-year strategy horizons and compares objective outcomes", () => {
    const plan = { id: "plan-1", title: "Five-year MYFIN plan", startDate: "2026-01-01", endDate: "2030-12-31", objectives: [{ id: "savings", title: "Savings", metric: "ETB", baseline: 100, target: 500, unit: "ETB" }] };
    expect(() => validateFiveYearPlan(plan)).not.toThrow();
    expect(compareStrategicObjectives(plan, [{ objectiveId: "savings", actual: 300 }])[0]?.progressPercent).toBe(50);
    expect(compareDailyPractice(5, 4)).toEqual({ planned: 5, completed: 4, variance: -1, completionPercent: 80 });
  });
});

describe("MYFIN app ecosystem", () => {
  it("distinguishes implemented contracts from planned integrations", () => {
    expect(getEcosystemApp("iroka").availability).toBe("contract-ready");
    expect(getEcosystemApp("calculator").availability).toBe("planned");
    expect(MYFIN_APP_ECOSYSTEM).toHaveLength(4);
  });
  it("blocks launch without connection, consent and a trusted HTTPS endpoint", () => {
    const app = getEcosystemApp("iroka");
    expect(() => assertEcosystemLaunchAllowed(app, false, false, "https://iroka.example")).toThrow(/explicit permission/);
    expect(() => assertEcosystemLaunchAllowed(app, true, true, "http://iroka.example")).toThrow(/HTTPS/);
    expect(assertEcosystemLaunchAllowed(app, true, true, "https://iroka.example")).toBe("https://iroka.example/");
  });
});
