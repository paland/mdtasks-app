import { type ISODate, type Task, diffDays } from "../../src/index.js";
import { splitTags } from "./tags.js";

/** A task is a bill when its description contains the money bag emoji. */
export const isBill = (task: Task): boolean => task.description.includes("\u{1F4B0}");

/** The first dollar amount in the description, e.g. "$2,800" or "$706.57". */
export function parseAmount(description: string): number | null {
  const m = /\$\s*(\d[\d,]*(?:\.\d{1,2})?)/.exec(description);
  return m?.[1] ? Number(m[1].replace(/,/g, "")) : null;
}

export type BillBucket = "overdue" | "today" | "week" | "twoWeeks" | "month";

export const BILL_BUCKETS: BillBucket[] = ["overdue", "today", "week", "twoWeeks", "month"];

export const BILL_TITLES: Record<BillBucket, string> = {
  overdue: "Overdue",
  today: "Due today",
  week: "Due within 1 week",
  twoWeeks: "Due within 2 weeks",
  month: "Due within 30 days (#1m)",
};

/**
 * Where a bill belongs, or null when it should not show yet.
 *   overdue  : due before today
 *   today    : due today
 *   week     : due in 1 to 7 days
 *   twoWeeks : due in 8 to 14 days
 *   month    : due in 15 to 30 days, only for bills tagged #1m
 */
export function billBucket(task: Task, today: ISODate): BillBucket | null {
  if (!task.due) return null;
  const days = diffDays(today, task.due);
  if (days < 0) return "overdue";
  if (days === 0) return "today";
  if (days <= 7) return "week";
  if (days <= 14) return "twoWeeks";
  if (days <= 30 && splitTags(task.description).tags.some((t) => t.toLowerCase() === "#1m")) return "month";
  return null;
}

export interface BillGroup<T> {
  bucket: BillBucket;
  items: T[];
  /** Sum of the amounts found. */
  total: number;
  /** How many bills in the group have no dollar amount. */
  missing: number;
}

/** Splits open bills into the display sections, in order, omitting empty ones. */
export function groupBills<T extends { task: Task }>(items: T[], today: ISODate): BillGroup<T>[] {
  const byBucket = new Map<BillBucket, T[]>();
  for (const item of items) {
    if (!isBill(item.task)) continue;
    const b = billBucket(item.task, today);
    if (b) byBucket.set(b, [...(byBucket.get(b) ?? []), item]);
  }
  const groups: BillGroup<T>[] = [];
  for (const bucket of BILL_BUCKETS) {
    const list = byBucket.get(bucket);
    if (!list?.length) continue;
    list.sort((a, b) => (a.task.due ?? "").localeCompare(b.task.due ?? "") || a.task.description.localeCompare(b.task.description));
    let total = 0;
    let missing = 0;
    for (const i of list) {
      const amt = parseAmount(i.task.description);
      if (amt === null) missing++;
      else total += amt;
    }
    groups.push({ bucket, items: list, total: Math.round(total * 100) / 100, missing });
  }
  return groups;
}

export function formatMoney(n: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: Number.isInteger(n) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(n);
}
