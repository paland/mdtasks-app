import { type ISODate, addDays, diffDays, isValidDate } from "./date.js";
import { type Recurrence, nextDate, parseRecurrence } from "./recurrence.js";

/**
 * Line format (Obsidian Tasks compatible):
 *   - [ ] Description 🔁 every week when done ➕ 2026-01-01 🛫 2026-01-02 ⏳ 2026-01-03 📅 2026-01-04 ✅ 2026-01-05
 * Metadata may appear in any order when parsing; serialising always uses the order above.
 */
export interface Task {
  indent: string;
  marker: string;
  /** Character inside the brackets: " " open, "x"/"X" done, anything else is preserved. */
  status: string;
  description: string;
  created: ISODate | null;
  start: ISODate | null;
  scheduled: ISODate | null;
  due: ISODate | null;
  done: ISODate | null;
  cancelled: ISODate | null;
  /** Raw rule text, e.g. "every week when done". Preserved even when not understood. */
  recurrenceText: string | null;
  /** Parsed rule, or null when there is none or the text is not recognised. */
  recurrence: Recurrence | null;
}

const VS = "\\uFE0F?";
const DATE_FIELDS = {
  created: "➕",
  start: "🛫",
  scheduled: "⏳",
  due: "📅",
  done: "✅",
  cancelled: "❌",
} as const;
type DateField = keyof typeof DATE_FIELDS;

const LINE_RE = /^(\s*)([-*+])\s+\[(.)\]\s?(.*)$/u;
// A repeat rule ends at the next metadata emoji or at the first #tag.
const STOP = "➕🛫⏳📅✅❌🔁#";

export function parseTask(line: string): Task | null {
  const m = LINE_RE.exec(line);
  if (!m) return null;
  let rest = m[4] ?? "";

  const task: Task = {
    indent: m[1] ?? "",
    marker: m[2] ?? "-",
    status: m[3] ?? " ",
    description: "",
    created: null,
    start: null,
    scheduled: null,
    due: null,
    done: null,
    cancelled: null,
    recurrenceText: null,
    recurrence: null,
  };

  for (const field of Object.keys(DATE_FIELDS) as DateField[]) {
    const re = new RegExp(`\\s*${DATE_FIELDS[field]}${VS}\\s*(\\d{4}-\\d{2}-\\d{2})`, "u");
    const dm = re.exec(rest);
    if (dm && dm[1] && isValidDate(dm[1])) {
      task[field] = dm[1];
      rest = rest.replace(re, "");
    }
  }

  const rre = new RegExp(`\\s*🔁${VS}\\s*([^${STOP}]*)`, "u");
  const rm = rre.exec(rest);
  if (rm && rm[1] && rm[1].trim()) {
    task.recurrenceText = rm[1].trim();
    task.recurrence = parseRecurrence(task.recurrenceText);
    rest = rest.replace(rre, " ");
  }

  task.description = rest.trim();
  return task;
}

export function serializeTask(t: Task): string {
  const parts: string[] = [t.description];
  if (t.recurrenceText) parts.push(`🔁 ${t.recurrenceText}`);
  if (t.created) parts.push(`${DATE_FIELDS.created} ${t.created}`);
  if (t.start) parts.push(`${DATE_FIELDS.start} ${t.start}`);
  if (t.scheduled) parts.push(`${DATE_FIELDS.scheduled} ${t.scheduled}`);
  if (t.due) parts.push(`${DATE_FIELDS.due} ${t.due}`);
  if (t.done) parts.push(`${DATE_FIELDS.done} ${t.done}`);
  if (t.cancelled) parts.push(`${DATE_FIELDS.cancelled} ${t.cancelled}`);
  return `${t.indent}${t.marker} [${t.status}] ${parts.filter(Boolean).join(" ")}`.trimEnd();
}

export const isDone = (t: Task): boolean => t.status === "x" || t.status === "X";

export interface CompleteResult {
  /** The task, marked done with a completion date. */
  completed: Task;
  /** The next occurrence of a recurring task, or null. */
  next: Task | null;
  /** Set when the task has a recurrence rule that could not be understood. */
  warning?: string;
}

/**
 * Completes a task on `today`.
 * Fixed rules count from the due date (falling back to scheduled, then start).
 * "when done" rules count from `today`. Other dates keep their offset to the reference date.
 * A recurring task with no dates at all gets a due date on its next occurrence.
 */
export function completeTask(task: Task, today: ISODate): CompleteResult {
  if (isDone(task)) return { completed: task, next: null };
  const completed: Task = { ...task, status: "x", done: today };

  if (!task.recurrenceText) return { completed, next: null };
  if (!task.recurrence) {
    return {
      completed,
      next: null,
      warning: `Unrecognised recurrence rule: "${task.recurrenceText}"`,
    };
  }

  const ref = task.due ?? task.scheduled ?? task.start;
  const base = task.recurrence.whenDone ? today : (ref ?? today);
  const nd = nextDate(task.recurrence, base);

  const next: Task = {
    ...task,
    status: " ",
    done: null,
    cancelled: null,
    created: task.created ? today : null,
  };
  if (ref) {
    const delta = diffDays(ref, nd);
    if (task.due) next.due = addDays(task.due, delta);
    if (task.scheduled) next.scheduled = addDays(task.scheduled, delta);
    if (task.start) next.start = addDays(task.start, delta);
  } else {
    next.due = nd;
  }
  return { completed, next };
}

/** Marks a completed task open again and clears its completion date. */
export function reopenTask(task: Task): Task {
  return { ...task, status: " ", done: null };
}
