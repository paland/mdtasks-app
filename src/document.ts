import type { ISODate } from "./date.js";
import { type Task, completeTask, isDone, parseTask, reopenTask, serializeTask } from "./task.js";

export interface DocTask {
  /** Zero-based line number. */
  line: number;
  task: Task;
}

function split(md: string): { lines: string[]; eol: string } {
  return { lines: md.split(/\r?\n/), eol: md.includes("\r\n") ? "\r\n" : "\n" };
}

export function parseDocument(md: string): DocTask[] {
  const out: DocTask[] = [];
  split(md).lines.forEach((l, line) => {
    const task = parseTask(l);
    if (task) out.push({ line, task });
  });
  return out;
}

export interface EditOptions {
  /**
   * Guard against stale line numbers: if given, the line must equal this text exactly,
   * otherwise the edit throws. Pass the raw line you showed the user.
   */
  expectedRaw?: string;
}

export interface CompleteOptions extends EditOptions {
  /** Where the next occurrence of a recurring task goes. Default "below". */
  nextPlacement?: "above" | "below";
}

function target(lines: string[], line: number, expectedRaw?: string): Task {
  const raw = lines[line];
  if (raw === undefined) throw new Error(`No line ${line}`);
  if (expectedRaw !== undefined && raw !== expectedRaw) {
    throw new Error(`Line ${line} changed since it was read`);
  }
  const task = parseTask(raw);
  if (!task) throw new Error(`Line ${line} is not a task`);
  return task;
}

export interface DocCompleteResult {
  markdown: string;
  completed: Task;
  next: Task | null;
  warning?: string;
}

/** Completes the task on `line`, writing the completion date and any next occurrence. */
export function completeAt(
  md: string,
  line: number,
  today: ISODate,
  opts: CompleteOptions = {},
): DocCompleteResult {
  const { lines, eol } = split(md);
  const task = target(lines, line, opts.expectedRaw);
  if (isDone(task)) throw new Error(`Line ${line} is already completed`);
  const res = completeTask(task, today);
  lines[line] = serializeTask(res.completed);
  if (res.next) {
    const at = opts.nextPlacement === "above" ? line : line + 1;
    lines.splice(at, 0, serializeTask(res.next));
  }
  const out: DocCompleteResult = {
    markdown: lines.join(eol),
    completed: res.completed,
    next: res.next,
  };
  if (res.warning) out.warning = res.warning;
  return out;
}

/** Re-opens a completed task (removes the completion date). Does not remove a generated next occurrence. */
export function reopenAt(md: string, line: number, opts: EditOptions = {}): string {
  const { lines, eol } = split(md);
  const task = target(lines, line, opts.expectedRaw);
  lines[line] = serializeTask(reopenTask(task));
  return lines.join(eol);
}

/** Appends a task line at the end of the document. */
export function appendTask(md: string, taskLine: string): string {
  if (md === "") return `${taskLine}\n`;
  const eol = md.includes("\r\n") ? "\r\n" : "\n";
  return md.endsWith("\n") ? `${md}${taskLine}${eol}` : `${md}${eol}${taskLine}${eol}`;
}
