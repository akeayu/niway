import { gregorianToEthiopian, ethiopianToGregorian, type GregorianDate } from "../calendar/ethiopian.js";
import { daysInEthiopianMonth } from "../calendar/ethiopian.js";
import { formatCalendarDate, formatEthiopianDate } from "../calendar/ethiopian-locale.js";

export type ReportingPeriod = "daily" | "weekly" | "monthly" | "quarterly" | "annual";
export type ReportingCalendar = "ETHIOPIAN" | "GREGORIAN";
export interface DateRange { readonly start: string; readonly end: string; readonly label: string }
export interface StrategicObjective {
  readonly id: string;
  readonly title: string;
  readonly metric: string;
  readonly baseline: number;
  readonly target: number;
  readonly unit: string;
}
export interface StrategicPlan {
  readonly id: string;
  readonly title: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly objectives: readonly StrategicObjective[];
}
export interface StrategicObjectiveActual { readonly objectiveId: string; readonly actual: number }
export interface StrategicObjectiveComparison {
  readonly objectiveId: string;
  readonly actual: number;
  readonly target: number;
  readonly variance: number;
  readonly progressPercent: number;
  readonly status: "not-started" | "behind" | "on-track" | "achieved" | "exceeded";
}
export interface DailyPracticeComparison {
  readonly planned: number;
  readonly completed: number;
  readonly variance: number;
  readonly completionPercent: number;
}

const iso = (date: Date) => date.toISOString().slice(0, 10);
const utc = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error("Expected an ISO Gregorian date.");
  const d = new Date(value + "T00:00:00.000Z");
  if (Number.isNaN(d.getTime()) || iso(d) !== value) throw new Error("Invalid ISO Gregorian date.");
  return d;
};
const plusDays = (d: Date, n: number) => new Date(d.getTime() + n * 86400000);
const firstOfGregorianMonth = (year: number, month: number) => new Date(Date.UTC(year, month - 1, 1));
const lastOfGregorianMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0));

export function reportingRange(period: ReportingPeriod, anchorIso: string, calendar: ReportingCalendar = "ETHIOPIAN"): DateRange {
  const anchor = utc(anchorIso);
  const g: GregorianDate = { year: anchor.getUTCFullYear(), month: anchor.getUTCMonth() + 1, day: anchor.getUTCDate() };
  if (period === "daily") return { start: anchorIso, end: anchorIso, label: anchorIso };
  if (period === "weekly") {
    const mondayOffset = (anchor.getUTCDay() + 6) % 7;
    const start = plusDays(anchor, -mondayOffset), end = plusDays(start, 6);
    return { start: iso(start), end: iso(end), label: `${iso(start)} – ${iso(end)}` };
  }
  if (calendar === "ETHIOPIAN") {
    const ec = gregorianToEthiopian(g);
    if (period === "monthly") {
      const start = ethiopianToGregorian({ year: ec.year, month: ec.month, day: 1 });
      const end = ethiopianToGregorian({ year: ec.year, month: ec.month, day: daysInEthiopianMonth(ec.year, ec.month) });
      return { start: iso(new Date(Date.UTC(start.year, start.month - 1, start.day))), end: iso(new Date(Date.UTC(end.year, end.month - 1, end.day))), label: formatEthiopianDate({ year: ec.year, month: ec.month, day: 1 }, "am") };
    }
    if (period === "quarterly") {
      const firstMonth = Math.floor((ec.month - 1) / 3) * 3 + 1;
      const lastMonth = Math.min(firstMonth + 2, 13);
      const start = ethiopianToGregorian({ year: ec.year, month: firstMonth, day: 1 });
      const end = ethiopianToGregorian({ year: ec.year, month: lastMonth, day: daysInEthiopianMonth(ec.year, lastMonth) });
      return { start: iso(new Date(Date.UTC(start.year, start.month - 1, start.day))), end: iso(new Date(Date.UTC(end.year, end.month - 1, end.day))), label: `Q${Math.ceil(ec.month / 3)} · ${ec.year} ዓ.ም.` };
    }
    const start = ethiopianToGregorian({ year: ec.year, month: 1, day: 1 });
    const end = ethiopianToGregorian({ year: ec.year, month: 13, day: daysInEthiopianMonth(ec.year, 13) });
    return { start: iso(new Date(Date.UTC(start.year, start.month - 1, start.day))), end: iso(new Date(Date.UTC(end.year, end.month - 1, end.day))), label: `${ec.year} ዓ.ም.` };
  }
  if (period === "monthly") return { start: iso(firstOfGregorianMonth(g.year, g.month)), end: iso(lastOfGregorianMonth(g.year, g.month)), label: formatCalendarDate({ year: g.year, month: g.month, day: 1 }, "GREGORIAN", "am") };
  if (period === "quarterly") {
    const firstMonth = Math.floor((g.month - 1) / 3) * 3 + 1;
    return { start: iso(firstOfGregorianMonth(g.year, firstMonth)), end: iso(lastOfGregorianMonth(g.year, firstMonth + 2)), label: `Q${Math.ceil(g.month / 3)} · ${g.year}` };
  }
  return { start: iso(firstOfGregorianMonth(g.year, 1)), end: iso(lastOfGregorianMonth(g.year, 12)), label: String(g.year) };
}

export function validateFiveYearPlan(plan: StrategicPlan): void {
  const start = utc(plan.startDate), end = utc(plan.endDate);
  if (!plan.id.trim() || !plan.title.trim() || end < start) throw new Error("Strategic plan identity or dates are invalid.");
  const spanDays = Math.round((end.getTime() - start.getTime()) / 86400000) + 1;
  if (spanDays < 1825 || spanDays > 1830) throw new Error("A strategic plan must cover five calendar years.");
  const ids = new Set<string>();
  for (const objective of plan.objectives) {
    if (!objective.id.trim() || !objective.title.trim() || !objective.metric.trim() || !objective.unit.trim() ||
        !Number.isFinite(objective.baseline) || !Number.isFinite(objective.target) || objective.target === objective.baseline || ids.has(objective.id)) {
      throw new Error("Strategic objectives must have unique IDs and finite, measurable targets.");
    }
    ids.add(objective.id);
  }
}

export function compareStrategicObjectives(plan: StrategicPlan, actuals: readonly StrategicObjectiveActual[]): readonly StrategicObjectiveComparison[] {
  validateFiveYearPlan(plan);
  const values = new Map(actuals.map(item => [item.objectiveId, item.actual]));
  return plan.objectives.map(objective => {
    const actual = values.get(objective.id) ?? objective.baseline;
    if (!Number.isFinite(actual)) throw new Error("Strategic actuals must be finite numbers.");
    const delta = objective.target - objective.baseline;
    const progress = delta === 0 ? 100 : ((actual - objective.baseline) / delta) * 100;
    const progressPercent = Math.max(0, Math.min(100, progress));
    const status = actual === objective.baseline ? "not-started" : progress >= 100 ? (progress > 100 ? "exceeded" : "achieved") : progress >= 50 ? "on-track" : "behind";
    return { objectiveId: objective.id, actual, target: objective.target, variance: objective.target - actual, progressPercent, status };
  });
}

export function compareDailyPractice(planned: number, completed: number): DailyPracticeComparison {
  if (!Number.isSafeInteger(planned) || !Number.isSafeInteger(completed) || planned < 0 || completed < 0) throw new Error("Daily practice counts must be non-negative whole numbers.");
  return { planned, completed, variance: completed - planned, completionPercent: planned === 0 ? 100 : Math.min(100, completed / planned * 100) };
}
