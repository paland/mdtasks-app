import {
  type ISODate,
  type Task,
  addDays,
  diffDays,
  isDone,
  parseDocument,
  parseRecurrence,
  serializeTask,
  todayISO,
} from "../../src/index.js";
import { AuthError, type GitHubConfig, GitHubStorage, NetworkError, defaultArchivePath } from "./github.js";
import { BILL_TITLES, formatMoney, groupBills, isBill } from "./bills.js";
import * as store from "./store.js";
import { splitTags } from "./tags.js";
import { type Op, applyOp, archiveCompleted, flush } from "./sync.js";

type View = "today" | "upcoming" | "bills" | "done";
type Status =
  | { kind: "unconfigured" }
  | { kind: "synced" }
  | { kind: "syncing" }
  | { kind: "offline" }
  | { kind: "error"; msg: string };

interface Item {
  raw: string;
  task: Task;
}

// ---------- state ----------
let cfg = store.loadConfig();
let cache: store.Cache = store.loadCache() ?? { content: "", sha: null };
const queue: Op[] = store.loadQueue();
let local = rebuild();
let view: View = "today";
let showBills = store.loadPrefs().showBills;
let status: Status = cfg ? { kind: "synced" } : { kind: "unconfigured" };
let syncing = false;
let syncTimer: number | undefined;

function rebuild(): string {
  return queue.reduce((md, op) => applyOp(md, op).markdown, cache.content);
}

// ---------- tiny DOM helper ----------
type Kid = Node | string | null | false | undefined;
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...kids: Kid[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = String(v);
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v as EventListener);
    else if (k === "value" || k === "checked" || k === "disabled") (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const kid of kids) if (kid !== null && kid !== false && kid !== undefined) el.append(kid);
  return el;
}

// ---------- dates ----------
function dateLabel(d: ISODate, today: ISODate): string {
  const diff = diffDays(today, d);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff === -1) return "Yesterday";
  const dt = new Date(`${d}T12:00:00Z`);
  const opts: Intl.DateTimeFormatOptions =
    diff > 1 && diff < 7
      ? { weekday: "long", timeZone: "UTC" }
      : {
          weekday: "short",
          month: "short",
          day: "numeric",
          ...(d.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }),
          timeZone: "UTC",
        };
  return dt.toLocaleDateString(undefined, opts);
}

const when = (t: Task): ISODate | null => t.due;
const isOpen = (t: Task): boolean => !isDone(t) && t.status !== "-";

function items(): Item[] {
  const lines = local.split(/\r?\n/);
  return parseDocument(local).map((d) => ({ raw: lines[d.line] ?? "", task: d.task }));
}

function byWhen(a: Item, b: Item): number {
  const wa = when(a.task) ?? "9999";
  const wb = when(b.task) ?? "9999";
  return wa === wb ? a.task.description.localeCompare(b.task.description) : wa < wb ? -1 : 1;
}

// ---------- actions ----------
function act(op: Op): void {
  queue.push(op);
  store.saveQueue(queue);
  local = applyOp(local, op).markdown;
  render();
  scheduleSync(800);
}

function scheduleSync(ms: number): void {
  window.clearTimeout(syncTimer);
  syncTimer = window.setTimeout(() => void sync(), ms);
}

async function sync(): Promise<void> {
  if (!cfg) {
    status = { kind: "unconfigured" };
    render();
    return;
  }
  if (syncing) return;
  syncing = true;
  status = { kind: "syncing" };
  render();
  const n = queue.length;
  let ok = false;
  try {
    const r = await flush(new GitHubStorage(cfg), queue.slice(0, n));
    cache = { content: r.content, sha: r.sha };
    store.saveCache(cache);
    queue.splice(0, n);
    store.saveQueue(queue);
    local = rebuild();
    status = { kind: "synced" };
    ok = true;
    if (r.skipped.length) {
      toast(`${r.skipped.length} change${r.skipped.length > 1 ? "s were" : " was"} skipped: the task changed elsewhere`);
    }
  } catch (e) {
    status = statusFor(e);
  } finally {
    syncing = false;
    render();
  }
  if (ok && queue.length > 0) scheduleSync(0);
}

function statusFor(e: unknown): Status {
  if (e instanceof NetworkError) return { kind: "offline" };
  if (e instanceof AuthError) return { kind: "error", msg: e.message };
  return { kind: "error", msg: e instanceof Error ? e.message : "Sync failed" };
}

/** Moves completed tasks to the archive file. `days`: only those completed more than this many days ago; null: all. */
async function archive(days: number | null): Promise<void> {
  if (!cfg) return;
  if (queue.length) await sync();
  if (queue.length) {
    toast("Could not sync your pending changes. Try again when you are online.");
    return;
  }
  if (syncing) {
    toast("A sync is in progress. Try again in a moment.");
    return;
  }
  syncing = true;
  status = { kind: "syncing" };
  render();
  try {
    const today = todayISO();
    const archivePath = cfg.archivePath || defaultArchivePath(cfg.path);
    const r = await archiveCompleted(
      new GitHubStorage(cfg),
      new GitHubStorage({ ...cfg, path: archivePath }),
      { cutoff: days === null ? null : addDays(today, -days), today },
    );
    cache = { content: r.content, sha: r.sha };
    store.saveCache(cache);
    local = rebuild();
    status = { kind: "synced" };
    toast(r.moved ? `Archived ${r.moved} task${r.moved > 1 ? "s" : ""} to ${archivePath}` : "Nothing to archive");
  } catch (e) {
    status = statusFor(e);
    toast(`Archive failed: ${e instanceof Error ? e.message : "unknown error"}`);
  } finally {
    syncing = false;
    render();
  }
}

// ---------- rendering ----------
function render(): void {
  const app = document.getElementById("app");
  if (!app) return;
  const today = todayISO();
  const all = items();
  app.replaceChildren(header(), tabs(), h("main", {}, list(all, today)), h("button", {
    class: "fab",
    "aria-label": "Add task",
    onclick: () => openTaskForm(),
  }, "+"));
}

function header(): HTMLElement {
  const pending = queue.length;
  const labels: Record<Status["kind"], string> = {
    unconfigured: "Set up",
    synced: pending ? `${pending} pending` : "Synced",
    syncing: "Syncing...",
    offline: pending ? `Offline, ${pending} pending` : "Offline",
    error: "Sync error",
  };
  const pill = h("button", {
    class: `pill ${status.kind}`,
    title: status.kind === "error" ? status.msg : "Sync now",
    onclick: () => (cfg ? void sync() : openSettings()),
  }, labels[status.kind]);
  return h("header", {},
    h("h1", {}, "Tasks"),
    h("div", { class: "spacer" }),
    pill,
    h("button", { class: "icon", "aria-label": "Settings", onclick: openSettings }, "\u2699"),
  );
}

function tabs(): HTMLElement {
  const tab = (v: View, label: string) =>
    h("button", {
      class: view === v ? "tab active" : "tab",
      onclick: () => {
        view = v;
        render();
      },
    }, label);
  return h("nav", {}, tab("today", "Today"), tab("upcoming", "Upcoming"), tab("bills", "Bills"), tab("done", "Done"));
}

function list(everything: Item[], today: ISODate): HTMLElement {
  const root = h("div", { class: "lists" });
  // Bills have their own tab; hide them elsewhere unless the user turned that on in settings.
  const all = showBills ? everything : everything.filter((i) => !isBill(i.task));
  const section = (title: string, rows: Item[], cls = "", total: string | null = null) => {
    if (!rows.length) return;
    root.append(h("section", {}, h("h2", { class: cls }, `${title} `, h("span", { class: "count" }, String(rows.length)),
      total ? h("span", { class: "total" }, total) : null),
      h("ul", {}, ...rows.map((r) => row(r, today)))));
  };

  if (!cfg) {
    root.append(h("p", { class: "empty" }, "Connect a GitHub repo to get started."));
    return root;
  }

  if (view === "today") {
    const open = all.filter((i) => isOpen(i.task) && !(i.task.start && i.task.start > today)).sort(byWhen);
    section("Overdue", open.filter((i) => (when(i.task) ?? "9999") < today), "overdue");
    section("Today", open.filter((i) => when(i.task) === today));
    section("No date", open.filter((i) => !when(i.task)));
    if (!root.hasChildNodes()) root.append(h("p", { class: "empty" }, "Nothing due. Tap + to add a task."));
  } else if (view === "bills") {
    for (const g of groupBills(everything.filter((i) => isOpen(i.task)), today)) {
      const total = formatMoney(g.total) + (g.missing ? ` + ${g.missing} no amount` : "");
      section(BILL_TITLES[g.bucket], g.items, g.bucket === "overdue" ? "overdue" : "", total);
    }
    if (!root.hasChildNodes()) root.append(h("p", { class: "empty" }, "No bills due soon."));
  } else if (view === "upcoming") {
    const open = all.filter((i) => isOpen(i.task) && (when(i.task) ?? "") > today).sort(byWhen);
    const groups = new Map<string, Item[]>();
    for (const i of open) {
      const d = when(i.task) as string;
      groups.set(d, [...(groups.get(d) ?? []), i]);
    }
    for (const [d, rows] of groups) section(dateLabel(d, today), rows);
    if (!root.hasChildNodes()) root.append(h("p", { class: "empty" }, "Nothing coming up."));
  } else {
    const done = all
      .filter((i) => isDone(i.task))
      .sort((a, b) => (b.task.done ?? "").localeCompare(a.task.done ?? ""))
      .slice(0, 100);
    const groups = new Map<string, Item[]>();
    for (const i of done) {
      const d = i.task.done ?? "";
      groups.set(d, [...(groups.get(d) ?? []), i]);
    }
    for (const [d, rows] of groups) section(d ? dateLabel(d, today) : "Unknown date", rows);
    if (!root.hasChildNodes()) root.append(h("p", { class: "empty" }, "No completed tasks yet."));
  }
  return root;
}

function row(item: Item, today: ISODate): HTMLElement {
  const { task } = item;
  const done = isDone(task);
  const { text, tags } = splitTags(task.description);
  const chips: HTMLElement[] = [];
  const w = when(task);
  if (w && !done) {
    chips.push(h("span", { class: `chip${w < today ? " overdue" : ""}` }, dateLabel(w, today)));
  }
  if (task.recurrenceText) {
    const ok = task.recurrence !== null;
    chips.push(h("span", {
      class: ok ? "chip" : "chip overdue",
      title: ok ? undefined : "Repeat rule not recognised: completing this will not create the next occurrence",
    }, `${ok ? "\u21BB" : "\u26A0"} ${task.recurrenceText}`));
  }
  for (const tag of tags) chips.push(h("span", { class: "chip tag" }, tag));
  return h("li", { class: done ? "task done" : "task" },
    h("button", {
      class: "check",
      "aria-label": done ? "Mark as not done" : "Mark as done",
      onclick: () => act(done ? { type: "reopen", raw: item.raw } : { type: "complete", raw: item.raw, today: todayISO() }),
    }, done ? "\u2713" : ""),
    h("div", { class: "body", onclick: () => openTaskForm(item) },
      h("div", { class: "desc" }, text),
      chips.length ? h("div", { class: "meta" }, ...chips) : null,
    ),
  );
}

// ---------- dialogs ----------
function openDialog(build: (dlg: HTMLDialogElement) => Node[]): HTMLDialogElement {
  const dlg = h("dialog", {});
  dlg.append(...build(dlg));
  dlg.addEventListener("close", () => dlg.remove());
  dlg.addEventListener("click", (e) => {
    if (e.target === dlg) dlg.close();
  });
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}

function field(label: string, input: HTMLElement, hint?: string): HTMLElement {
  return h("label", { class: "field" }, h("span", {}, label), input, hint ? h("small", {}, hint) : null);
}

const blank = (): Task => ({
  indent: "",
  marker: "-",
  status: " ",
  description: "",
  created: null,
  start: null,
  scheduled: null,
  due: null,
  done: null,
  cancelled: null,
  recurrenceText: null,
  recurrence: null,
});

function openTaskForm(existing?: Item): void {
  const base = existing?.task ?? blank();
  const rule = (base.recurrenceText ?? "").replace(/\s+when done$/i, "");
  const desc = h("input", { type: "text", value: base.description, placeholder: "What needs doing?", required: true, enterkeyhint: "done" });
  const due = h("input", { type: "date", value: base.due ?? "" });
  const repeat = h("input", { type: "text", value: rule, placeholder: "e.g. every week", list: "repeat-options", autocapitalize: "none" });
  const whenDone = h("input", { type: "checkbox", checked: base.recurrence?.whenDone ?? false });
  const err = h("div", { class: "error", role: "alert" });

  openDialog((dlg) => {
    const form = h("form", { method: "dialog" },
      h("h3", {}, existing ? "Edit task" : "New task"),
      field("Task", desc),
      field("Due", due),
      field("Repeat", repeat, "every day, every 2 weeks, every weekday, every monday, every month on the 15th, every month on the last"),
      h("label", { class: "check-row" }, whenDone, h("span", {}, "Repeat from the day I complete it")),
      h("datalist", { id: "repeat-options" },
        ...["every day", "every weekday", "every week", "every 2 weeks", "every month", "every month on the last", "every year"].map((v) => h("option", { value: v }))),
      err,
      h("div", { class: "actions" },
        existing ? h("button", {
          type: "button",
          class: "danger",
          onclick: () => {
            if (confirm("Delete this task?")) {
              act({ type: "delete", raw: existing.raw });
              dlg.close();
            }
          },
        }, "Delete") : null,
        h("div", { class: "spacer" }),
        h("button", { type: "button", onclick: () => dlg.close() }, "Cancel"),
        h("button", { type: "submit", class: "primary" }, "Save"),
      ),
    );
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const text = desc.value.replace(/\s+/g, " ").trim();
      if (!text) {
        err.textContent = "Enter a task description.";
        return;
      }
      const t: Task = { ...base, description: text, due: due.value || null };
      const r = repeat.value.trim().replace(/\s+when done$/i, "");
      if (r) {
        const full = whenDone.checked ? `${r} when done` : r;
        const parsed = parseRecurrence(full);
        if (!parsed) {
          err.textContent = "Unrecognised repeat rule. Try: every week, every 2 weeks, every month on the 15th.";
          return;
        }
        t.recurrenceText = full;
        t.recurrence = parsed;
      } else {
        t.recurrenceText = null;
        t.recurrence = null;
      }
      const line = serializeTask(t);
      if (existing) {
        if (line !== existing.raw) act({ type: "edit", raw: existing.raw, line });
      } else {
        act({ type: "add", line });
      }
      dlg.close();
    });
    return [form];
  });
  desc.focus();
}

function openSettings(): void {
  const c: GitHubConfig = cfg ?? { owner: "", repo: "", branch: "main", path: "tasks.md", token: "" };
  const owner = h("input", { type: "text", value: c.owner, placeholder: "your-username", autocapitalize: "none", autocomplete: "off" });
  const repo = h("input", { type: "text", value: c.repo, placeholder: "tasks", autocapitalize: "none", autocomplete: "off" });
  const branch = h("input", { type: "text", value: c.branch, autocapitalize: "none" });
  const path = h("input", { type: "text", value: c.path, autocapitalize: "none" });
  const archivePath = h("input", { type: "text", value: c.archivePath ?? "", placeholder: defaultArchivePath(c.path), autocapitalize: "none" });
  path.addEventListener("input", () => {
    archivePath.placeholder = defaultArchivePath(path.value.trim() || "tasks.md");
  });
  const token = h("input", { type: "password", value: c.token, placeholder: "github_pat_...", autocomplete: "off" });
  const showBillsBox = h("input", { type: "checkbox", checked: showBills });
  showBillsBox.addEventListener("change", () => {
    showBills = showBillsBox.checked;
    store.savePrefs({ showBills });
    render();
  });
  const archiveAge = h("select", {},
    h("option", { value: "7" }, "Older than 7 days"),
    h("option", { value: "30" }, "Older than 30 days"),
    h("option", { value: "all" }, "All completed"));
  const err = h("div", { class: "error", role: "alert" });

  openDialog((dlg) => {
    const form = h("form", { method: "dialog" },
      h("h3", {}, "GitHub storage"),
      h("p", { class: "help" },
        "Tasks live in a markdown file in a private repo. Create a fine-grained personal access token limited to that repo with ",
        h("b", {}, "Contents: Read and write"),
        ". The token is stored only in this browser."),
      h("div", { class: "row2" }, field("Owner", owner), field("Repo", repo)),
      h("div", { class: "row2" }, field("Branch", branch), field("File path", path)),
      field("Archive file", archivePath, "Optional. Completed tasks are moved here when you archive."),
      field("Token", token),
      err,
      h("div", { class: "section" },
        h("h4", {}, "Display"),
        h("label", { class: "check-row" }, showBillsBox, h("span", {}, "Show bills in Today, Upcoming and Done")),
        h("p", { class: "help" }, "Bills are tasks with \u{1F4B0} in them. They always appear in the Bills tab."),
      ),
      cfg ? h("div", { class: "section" },
        h("h4", {}, "Archive"),
        h("p", { class: "help" }, "Move completed tasks out of your task file into the archive file. Age is counted from the completion date. Uses the saved settings."),
        h("div", { class: "row-inline" },
          archiveAge,
          h("button", {
            type: "button",
            onclick: () => {
              const v = archiveAge.value;
              dlg.close();
              void archive(v === "all" ? null : Number(v));
            },
          }, "Archive now"),
        ),
      ) : null,
      h("div", { class: "actions" },
        cfg ? h("button", {
          type: "button",
          class: "danger",
          onclick: () => {
            if (confirm("Disconnect and clear local data? Unsynced changes will be lost. Your GitHub file is not touched.")) {
              store.clearAll();
              cfg = null;
              cache = { content: "", sha: null };
              queue.length = 0;
              local = "";
              status = { kind: "unconfigured" };
              dlg.close();
              render();
            }
          },
        }, "Disconnect") : null,
        h("div", { class: "spacer" }),
        h("button", { type: "button", onclick: () => dlg.close() }, "Cancel"),
        h("button", { type: "submit", class: "primary" }, "Save"),
      ),
      h("p", { class: "version" }, `Version ${__BUILD__.commit} \u00B7 built ${__BUILD__.date}`),
    );
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const next: GitHubConfig = {
        owner: owner.value.trim(),
        repo: repo.value.trim(),
        branch: branch.value.trim() || "main",
        path: path.value.trim().replace(/^\/+/, "") || "tasks.md",
        token: token.value.trim(),
        ...(archivePath.value.trim() ? { archivePath: archivePath.value.trim().replace(/^\/+/, "") } : {}),
      };
      if (!next.owner || !next.repo || !next.token) {
        err.textContent = "Owner, repo and token are required.";
        return;
      }
      const changedTarget = !cfg || cfg.owner !== next.owner || cfg.repo !== next.repo || cfg.branch !== next.branch || cfg.path !== next.path;
      cfg = next;
      store.saveConfig(next);
      if (changedTarget) {
        cache = { content: "", sha: null };
        store.saveCache(cache);
        queue.length = 0;
        store.saveQueue(queue);
        local = "";
      }
      dlg.close();
      void sync();
    });
    return [form];
  });
}

function toast(msg: string): void {
  const el = h("div", { class: "toast", role: "status" }, msg);
  document.body.append(el);
  window.setTimeout(() => el.remove(), 4000);
}

// ---------- boot ----------
render();
if (!cfg) openSettings();
else void sync();

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    render();
    void sync();
  }
});
window.addEventListener("online", () => void sync());
window.setInterval(() => {
  if (document.visibilityState === "visible" && !document.querySelector("dialog[open]")) void sync();
}, 60_000);

if ("serviceWorker" in navigator && location.protocol !== "file:") {
  navigator.serviceWorker.register("./sw.js").catch(() => undefined);
}
