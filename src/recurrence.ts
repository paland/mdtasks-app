import {
  type ISODate,
  addDays,
  addMonths,
  addYears,
  daysInMonth,
  diffDays,
  makeDate,
  weekday,
  ymd,
} from "./date.js";

export type Unit = "day" | "week" | "month" | "year";

export interface Recurrence {
  interval: number;
  unit: Unit;
  /** 0 = Sunday ... 6 = Saturday. Only with unit "week". */
  weekdays?: number[];
  /** Only with unit "month". A day number (clamped to month length) or "last". */
  dayOfMonth?: number | "last";
  /** true: next date counts from the completion date. false: from the due/scheduled/start date. */
  whenDone: boolean;
}

const WEEKDAYS: Record<string, number> = {
  sunday: 0, sun: 0,
  monday: 1, mon: 1,
  tuesday: 2, tue: 2, tues: 2,
  wednesday: 3, wed: 3,
  thursday: 4, thu: 4, thur: 4, thurs: 4,
  friday: 5, fri: 5,
  saturday: 6, sat: 6,
};

/**
 * Supported rules (case-insensitive), each optionally ending in "when done":
 *   every day | every N days | every week | every N weeks | every month | every N months
 *   every year | every N years | every weekday
 *   every monday | every monday, wednesday | every week on wednesday | every N weeks on monday, friday
 *   every month on the 15th | every N months on the 15th | every month on the last
 * Returns null when the text is not a recognised rule.
 */
export function parseRecurrence(text: string): Recurrence | null {
  let t = text.trim().toLowerCase().replace(/\s+/g, " ");
  let whenDone = false;
  if (t.endsWith(" when done")) {
    whenDone = true;
    t = t.slice(0, -" when done".length).trim();
  }
  if (!t.startsWith("every ")) return null;
  const body = t.slice("every ".length).trim();

  if (body === "weekday" || body === "weekdays") {
    return { interval: 1, unit: "week", weekdays: [1, 2, 3, 4, 5], whenDone };
  }

  let m = /^(?:(\d+) )?(day|week|month|year)s?$/.exec(body);
  if (m) {
    const interval = m[1] ? Number(m[1]) : 1;
    if (interval < 1) return null;
    return { interval, unit: m[2] as Unit, whenDone };
  }

  m = /^(?:(\d+) )?months? on the (?:(\d{1,2})(?:st|nd|rd|th)?|last(?: day)?)$/.exec(body);
  if (m) {
    const interval = m[1] ? Number(m[1]) : 1;
    if (interval < 1) return null;
    if (m[2] === undefined) return { interval, unit: "month", dayOfMonth: "last", whenDone };
    const day = Number(m[2]);
    if (day < 1 || day > 31) return null;
    return { interval, unit: "month", dayOfMonth: day, whenDone };
  }

  m = /^(?:(?:(\d+) )?weeks? on )?(.+)$/.exec(body);
  if (m && m[2]) {
    const interval = m[1] ? Number(m[1]) : 1;
    if (interval < 1) return null;
    const names = m[2].split(/\s*(?:,|\band\b)\s*/).filter(Boolean);
    const days = names.map((n) => WEEKDAYS[n]);
    if (days.length === 0 || days.some((d) => d === undefined)) return null;
    const unique = [...new Set(days as number[])].sort((a, b) => a - b);
    return { interval, unit: "week", weekdays: unique, whenDone };
  }

  return null;
}

/** Monday of the week containing `d`. */
function weekStart(d: ISODate): ISODate {
  return addDays(d, -((weekday(d) + 6) % 7));
}

/**
 * The first occurrence strictly after `base`.
 * For fixed schedules `base` is the task's due (or scheduled/start) date;
 * for "when done" rules the caller passes the completion date.
 */
export function nextDate(rule: Recurrence, base: ISODate): ISODate {
  switch (rule.unit) {
    case "day":
      return addDays(base, rule.interval);
    case "year":
      return addYears(base, rule.interval);
    case "week": {
      if (!rule.weekdays) return addDays(base, 7 * rule.interval);
      const set = new Set(rule.weekdays);
      const ws = weekStart(base);
      for (let i = 1; i <= 7 * rule.interval + 7; i++) {
        const d = addDays(base, i);
        if (set.has(weekday(d)) && Math.floor(diffDays(ws, d) / 7) % rule.interval === 0) return d;
      }
      throw new Error("No next date found"); // unreachable for a valid rule
    }
    case "month": {
      if (rule.dayOfMonth === undefined) return addMonths(base, rule.interval);
      const [y, m] = ymd(base);
      const pick = (year: number, month: number): ISODate => {
        const dim = daysInMonth(year, month);
        const day = rule.dayOfMonth === "last" ? dim : Math.min(rule.dayOfMonth as number, dim);
        return makeDate(year, month, day);
      };
      const sameMonth = pick(y, m);
      if (sameMonth > base) return sameMonth;
      const later = addMonths(makeDate(y, m, 1), rule.interval);
      const [ly, lm] = ymd(later);
      return pick(ly, lm);
    }
  }
}
