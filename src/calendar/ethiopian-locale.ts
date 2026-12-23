import { daysInEthiopianMonth, type EthiopianDate, type GregorianDate, gregorianToEthiopian, ethiopianToGregorian } from "./ethiopian.js";

export const ETHIOPIAN_MONTH_NAMES_AM = [
  "መስከረም","ጥቅምት","ኅዳር","ታኅሣሥ","ጥር","የካቲት","መጋቢት","ሚያዝያ","ግንቦት","ሰኔ","ሐምሌ","ነሐሴ","ጳጉሜን"
] as const;
export const ETHIOPIAN_MONTH_NAMES_EN = [
  "Meskerem","Tikimt","Hidar","Tahsas","Tir","Yekatit","Megabit","Miazia","Ginbot","Sene","Hamle","Nehase","Pagume"
] as const;
export const GREGORIAN_MONTH_NAMES_AM = [
  "ጃንዩወሪ","ፌብሩወሪ","ማርች","ኤፕሪል","ሜይ","ጁን","ጁላይ","ኦገስት","ሴፕቴምበር","ኦክቶበር","ኖቬምበር","ዲሴምበር"
] as const;
export const GREGORIAN_MONTH_NAMES_EN = [
  "January","February","March","April","May","June","July","August","September","October","November","December"
] as const;

export type CalendarLocale = "am" | "en";
export type CalendarKind = "ETHIOPIAN" | "GREGORIAN";

export function calendarMonthNames(kind: CalendarKind, locale: CalendarLocale): readonly string[] {
  if (kind === "ETHIOPIAN") return locale === "am" ? ETHIOPIAN_MONTH_NAMES_AM : ETHIOPIAN_MONTH_NAMES_EN;
  return locale === "am" ? GREGORIAN_MONTH_NAMES_AM : GREGORIAN_MONTH_NAMES_EN;
}

export function formatEthiopianDate(date: EthiopianDate, locale: CalendarLocale = "am"): string {
  const maxDay = daysInEthiopianMonth(date.year, date.month);
  if (!Number.isInteger(date.day) || date.day < 1 || date.day > maxDay) throw new Error("Invalid Ethiopian calendar day.");
  const month = calendarMonthNames("ETHIOPIAN", locale)[date.month - 1];
  return locale === "am" ? `${date.day} ${month} ${date.year} ዓ.ም.` : `${month} ${date.day}, ${date.year} E.C.`;
}

export function formatCalendarDate(date: GregorianDate, kind: CalendarKind, locale: CalendarLocale = "am"): string {
  if (kind === "ETHIOPIAN") return formatEthiopianDate(gregorianToEthiopian(date), locale);
  const month = calendarMonthNames("GREGORIAN", locale)[date.month - 1];
  if (!month || !Number.isInteger(date.day) || !Number.isInteger(date.year)) throw new Error("Invalid Gregorian date.");
  return locale === "am" ? `${date.day} ${month} ${date.year} ግ.አ.` : `${month} ${date.day}, ${date.year} G.C.`;
}

export function calendarDateToGregorian(input: { year: number; month: number; day: number; calendar: CalendarKind }): GregorianDate {
  if (input.calendar === "ETHIOPIAN") return ethiopianToGregorian({ year: input.year, month: input.month, day: input.day });
  const date = new Date(Date.UTC(input.year, input.month - 1, input.day));
  if (!Number.isInteger(input.year) || !Number.isInteger(input.month) || !Number.isInteger(input.day) ||
      date.getUTCFullYear() !== input.year || date.getUTCMonth() + 1 !== input.month || date.getUTCDate() !== input.day) {
    throw new Error("Invalid Gregorian date.");
  }
  return { year: input.year, month: input.month, day: input.day };
}
