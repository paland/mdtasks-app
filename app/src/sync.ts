import { type ISODate, appendTask, completeAt, isDone, parseTask, reopenAt } from "../../src/index.js";

/**
 * Edits are recorded as semantic operations, not file diffs, so they can be replayed
 * against a fresh copy of the file after a conflict or an offline period.
 * Operations that change an existing task identify it by its exact raw line.
 */
export type Op =
  | { type: "add"; line: string }
  | { type: "complete"; raw: string; today: ISODate }
  | { type: "reopen"; raw: string }
  | { type: "edit"; raw: string; line: string }
  | { type: "delete"; raw: string };

export interface OpResult {
  markdown: string;
  /** false when the target line no longer exists (or is already in the wanted state). */
  applied: boolean;
}

export function applyOp(md: string, op: Op): OpResult {
  if (op.type === "add") return { markdown: appendTask(md, op.line), applied: true };

  const eol = md.includes("\r\n") ? "\r\n" : "\n";
  const lines = md.split(/\r?\n/);
  const i = lines.indexOf(op.raw);
  if (i < 0) return { markdown: md, applied: false };

  try {
    switch (op.type) {
      case "complete":
        return { markdown: completeAt(md, i, op.today, { expectedRaw: op.raw }).markdown, applied: true };
      case "reopen":
        return { markdown: reopenAt(md, i, { expectedRaw: op.raw }), applied: true };
      case "edit":
        lines[i] = op.line;
        return { markdown: lines.join(eol), applied: true };
      case "delete":
        lines.splice(i, 1);
        return { markdown: lines.join(eol), applied: true };
    }
  } catch {
    return { markdown: md, applied: false };
  }
}

export class ConflictError extends Error {
  constructor(message = "The file changed on GitHub") {
    super(message);
    this.name = "ConflictError";
  }
}

export interface Remote {
  /** Returns the current file. A missing file is `{ content: "", sha: null }`. */
  get(): Promise<{ content: string; sha: string | null }>;
  /** Writes the file. Throws ConflictError if `sha` is stale. Returns the new sha. */
  put(content: string, sha: string | null, message: string): Promise<string>;
}

export interface FlushResult {
  content: string;
  sha: string | null;
  applied: number;
  /** Operations whose task could not be found (changed elsewhere), so they were dropped. */
  skipped: Op[];
}

function describe(op: Op): string {
  const raw = op.type === "add" ? op.line : op.raw;
  const d = parseTask(raw)?.description ?? "task";
  const short = d.length > 60 ? `${d.slice(0, 57)}...` : d;
  const verb = { add: "Add", complete: "Complete", reopen: "Reopen", edit: "Edit", delete: "Delete" }[op.type];
  return `${verb}: ${short}`;
}

export function commitMessage(ops: Op[]): string {
  const [first] = ops;
  if (ops.length === 1 && first) return describe(first);
  return `Update ${ops.length} tasks`;
}

/**
 * Applies `ops` to the latest remote file and writes it back.
 * On a write conflict it re-reads the file and replays the operations (up to `maxAttempts`).
 * With no operations it just reads the latest file.
 */
export async function flush(remote: Remote, ops: Op[], maxAttempts = 4): Promise<FlushResult> {
  for (let attempt = 1; ; attempt++) {
    const { content, sha } = await remote.get();
    if (ops.length === 0) return { content, sha, applied: 0, skipped: [] };

    let md = content;
    let applied = 0;
    const skipped: Op[] = [];
    for (const op of ops) {
      const r = applyOp(md, op);
      md = r.markdown;
      if (r.applied) applied++;
      else skipped.push(op);
    }
    if (md === content) return { content, sha, applied, skipped };

    try {
      const newSha = await remote.put(md, sha, commitMessage(ops));
      return { content: md, sha: newSha, applied, skipped };
    } catch (e) {
      if (e instanceof ConflictError && attempt < maxAttempts) continue;
      throw e;
    }
  }
}

// ---------- archiving ----------

/**
 * Splits a file into the lines to keep and the completed task lines to archive.
 * `cutoff`: archive tasks completed on or before this date (tasks with no completion date are kept).
 * `null` archives every completed task.
 */
export function extractCompleted(md: string, cutoff: ISODate | null): { remaining: string; moved: string[] } {
  const eol = md.includes("\r\n") ? "\r\n" : "\n";
  const keep: string[] = [];
  const moved: string[] = [];
  for (const line of md.split(/\r?\n/)) {
    const t = parseTask(line);
    const archive = t && isDone(t) && (cutoff === null || (t.done !== null && t.done <= cutoff));
    (archive ? moved : keep).push(line);
  }
  return { remaining: keep.join(eol), moved };
}

/** Appends lines to the archive file, skipping any already there so a retry never duplicates. */
async function appendToArchive(archive: Remote, lines: string[], today: ISODate, maxAttempts: number): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const { content, sha } = await archive.get();
    const have = new Set(content.split(/\r?\n/));
    const fresh = lines.filter((l) => !have.has(l));
    if (fresh.length === 0) return;
    let base = content === "" ? "# Archive\n" : content;
    if (!base.endsWith("\n")) base += "\n";
    const next = `${base}\n## Archived ${today}\n${fresh.join("\n")}\n`;
    try {
      await archive.put(next, sha, `Archive: add ${fresh.length} completed task${fresh.length > 1 ? "s" : ""}`);
      return;
    } catch (e) {
      if (e instanceof ConflictError && attempt < maxAttempts) continue;
      throw e;
    }
  }
}

export interface ArchiveResult {
  /** The task file after archiving. */
  content: string;
  sha: string | null;
  moved: number;
}

/**
 * Moves completed tasks from the task file to the archive file.
 * The archive is written first and de-duplicated, so if the second write fails
 * the whole operation can safely be run again.
 */
export async function archiveCompleted(
  main: Remote,
  archive: Remote,
  opts: { cutoff: ISODate | null; today: ISODate },
  maxAttempts = 4,
): Promise<ArchiveResult> {
  for (let attempt = 1; ; attempt++) {
    const m = await main.get();
    const { remaining, moved } = extractCompleted(m.content, opts.cutoff);
    if (moved.length === 0) return { content: m.content, sha: m.sha, moved: 0 };
    await appendToArchive(archive, moved, opts.today, maxAttempts);
    try {
      const sha = await main.put(remaining, m.sha, `Archive ${moved.length} completed task${moved.length > 1 ? "s" : ""}`);
      return { content: remaining, sha, moved: moved.length };
    } catch (e) {
      if (e instanceof ConflictError && attempt < maxAttempts) continue;
      throw e;
    }
  }
}
