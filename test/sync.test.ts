import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { applyOp, archiveCompleted, commitMessage, ConflictError, extractCompleted, flush, type Op, type Remote } from "../app/src/sync.js";
import { AuthError, GitHubStorage, NetworkError, defaultArchivePath, fromBase64, toBase64 } from "../app/src/github.js";

const TODAY = "2026-12-18";

/** In-memory stand-in for the GitHub file, with sha-based optimistic concurrency. */
class FakeRemote implements Remote {
  content: string;
  version: number;
  puts = 0;
  /** Runs once, right after the next get(), to simulate someone else writing in between. */
  interfere: (() => void) | null = null;
  constructor(content: string | null) {
    this.content = content ?? "";
    this.version = content === null ? 0 : 1;
  }
  private sha() {
    return this.version === 0 ? null : `sha${this.version}`;
  }
  async get() {
    const snapshot = { content: this.content, sha: this.sha() };
    const hook = this.interfere;
    this.interfere = null;
    hook?.();
    return snapshot;
  }
  async put(content: string, sha: string | null) {
    if (sha !== this.sha()) throw new ConflictError();
    this.content = content;
    this.version++;
    this.puts++;
    return this.sha() as string;
  }
}

describe("applyOp", () => {
  const md = "- [ ] a 🔁 every week 📅 2026-12-18\n- [ ] b\n";
  it("completes by raw line, adding the next occurrence", () => {
    const r = applyOp(md, { type: "complete", raw: "- [ ] a 🔁 every week 📅 2026-12-18", today: TODAY });
    assert.equal(r.applied, true);
    assert.equal(
      r.markdown,
      "- [x] a 🔁 every week 📅 2026-12-18 ✅ 2026-12-18\n- [ ] a 🔁 every week 📅 2026-12-25\n- [ ] b\n",
    );
  });
  it("skips when the line is gone or already done", () => {
    assert.equal(applyOp(md, { type: "complete", raw: "- [ ] gone", today: TODAY }).applied, false);
    const done = "- [x] b ✅ 2026-12-17\n";
    assert.equal(applyOp(done, { type: "complete", raw: "- [x] b ✅ 2026-12-17", today: TODAY }).applied, false);
  });
  it("adds, edits, deletes and reopens", () => {
    assert.equal(applyOp(md, { type: "add", line: "- [ ] c" }).markdown, `${md}- [ ] c\n`);
    assert.equal(applyOp(md, { type: "edit", raw: "- [ ] b", line: "- [ ] b2" }).markdown, md.replace("- [ ] b", "- [ ] b2"));
    assert.equal(applyOp(md, { type: "delete", raw: "- [ ] b" }).markdown, "- [ ] a 🔁 every week 📅 2026-12-18\n");
    assert.equal(applyOp("- [x] b ✅ 2026-12-17\n", { type: "reopen", raw: "- [x] b ✅ 2026-12-17" }).markdown, "- [ ] b\n");
  });
  it("keeps CRLF files intact", () => {
    const r = applyOp("- [ ] a\r\n- [ ] b\r\n", { type: "edit", raw: "- [ ] a", line: "- [ ] z" });
    assert.equal(r.markdown, "- [ ] z\r\n- [ ] b\r\n");
  });
});

describe("commitMessage", () => {
  it("names a single task, summarises several", () => {
    assert.equal(commitMessage([{ type: "complete", raw: "- [ ] Pay rent 📅 2026-12-18", today: TODAY }]), "Complete: Pay rent");
    assert.equal(commitMessage([{ type: "add", line: "- [ ] Call mom" }]), "Add: Call mom");
    assert.equal(commitMessage([{ type: "add", line: "- [ ] a" }, { type: "add", line: "- [ ] b" }]), "Update 2 tasks");
  });
});

describe("flush", () => {
  it("applies ops to the latest file and writes once", async () => {
    const remote = new FakeRemote("- [ ] a\n- [ ] b\n");
    const ops: Op[] = [
      { type: "complete", raw: "- [ ] a", today: TODAY },
      { type: "add", line: "- [ ] c" },
    ];
    const r = await flush(remote, ops);
    assert.equal(remote.content, "- [x] a ✅ 2026-12-18\n- [ ] b\n- [ ] c\n");
    assert.equal(r.applied, 2);
    assert.equal(remote.puts, 1);
    assert.equal(r.sha, "sha2");
  });
  it("creates the file when it does not exist", async () => {
    const remote = new FakeRemote(null);
    const r = await flush(remote, [{ type: "add", line: "- [ ] first" }]);
    assert.equal(remote.content, "- [ ] first\n");
    assert.equal(r.sha, "sha1");
  });
  it("retries on conflict and keeps the other writer's changes", async () => {
    const remote = new FakeRemote("- [ ] a\n");
    remote.interfere = () => {
      remote.content += "- [ ] added elsewhere\n";
      remote.version++;
    };
    const r = await flush(remote, [{ type: "complete", raw: "- [ ] a", today: TODAY }]);
    assert.equal(remote.content, "- [x] a ✅ 2026-12-18\n- [ ] added elsewhere\n");
    assert.equal(r.applied, 1);
  });
  it("gives up after repeated conflicts", async () => {
    const remote = new FakeRemote("- [ ] a\n");
    remote.get = async () => ({ content: "- [ ] a\n", sha: "stale" });
    await assert.rejects(flush(remote, [{ type: "add", line: "- [ ] x" }], 3), ConflictError);
  });
  it("skips ops whose task changed elsewhere and does not write if nothing changed", async () => {
    const remote = new FakeRemote("- [ ] renamed\n");
    const r = await flush(remote, [{ type: "complete", raw: "- [ ] a", today: TODAY }]);
    assert.equal(r.skipped.length, 1);
    assert.equal(r.applied, 0);
    assert.equal(remote.puts, 0);
  });
  it("only reads when there is nothing to send", async () => {
    const remote = new FakeRemote("- [ ] a\n");
    const r = await flush(remote, []);
    assert.equal(r.content, "- [ ] a\n");
    assert.equal(remote.puts, 0);
  });
});

describe("GitHubStorage", () => {
  const cfg = { owner: "me", repo: "tasks", branch: "main", path: "notes/my tasks.md", token: "t0k" };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

  it("round-trips emoji through base64", () => {
    const s = "- [ ] ☕ 🔁 every week 📅 2026-12-18 ✅\n" + "é".repeat(40000);
    assert.equal(fromBase64(toBase64(s)), s);
  });
  it("reads a file, with the token and an encoded path", async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return json(200, { content: `${toBase64("- [ ] hi 🔁").slice(0, 8)}\n${toBase64("- [ ] hi 🔁").slice(8)}`, sha: "abc", encoding: "base64" });
    }) as unknown as typeof fetch;
    const r = await new GitHubStorage(cfg, fetchImpl).get();
    assert.deepEqual(r, { content: "- [ ] hi 🔁", sha: "abc" });
    assert.equal(seen?.url, "https://api.github.com/repos/me/tasks/contents/notes/my%20tasks.md?ref=main");
    assert.equal((seen?.init.headers as Record<string, string>).Authorization, "Bearer t0k");
  });
  it("treats 404 as an empty file", async () => {
    const f = (async () => json(404, { message: "Not Found" })) as unknown as typeof fetch;
    assert.deepEqual(await new GitHubStorage(cfg, f).get(), { content: "", sha: null });
  });
  it("sends sha, branch and base64 content on write", async () => {
    let body: Record<string, string> = {};
    const f = (async (_u: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return json(200, { content: { sha: "new" } });
    }) as unknown as typeof fetch;
    const sha = await new GitHubStorage(cfg, f).put("- [ ] x ✅", "old", "msg");
    assert.equal(sha, "new");
    assert.equal(body.sha, "old");
    assert.equal(body.branch, "main");
    assert.equal(body.message, "msg");
    assert.equal(fromBase64(body.content as string), "- [ ] x ✅");
  });
  it("maps status codes to errors", async () => {
    const mk = (res: () => Response | Promise<Response>) => new GitHubStorage(cfg, (async () => res()) as unknown as typeof fetch);
    await assert.rejects(mk(() => json(409, {})).put("x", "s", "m"), ConflictError);
    await assert.rejects(mk(() => json(422, {})).put("x", null, "m"), ConflictError);
    await assert.rejects(mk(() => json(401, { message: "Bad credentials" })).get(), AuthError);
    await assert.rejects(mk(() => json(403, { message: "Resource not accessible" })).get(), AuthError);
    await assert.rejects(
      new GitHubStorage(cfg, (async () => {
        throw new TypeError("Failed to fetch");
      }) as unknown as typeof fetch).get(),
      NetworkError,
    );
  });
});

describe("archiving", () => {
  const file = [
    "---",
    "Cleaning Date: 2026-09-27",
    "---",
    "#### Routine",
    "- [ ] Water plants 📅 2026-12-25",
    "- [x] Water plants 📅 2026-12-11 ✅ 2026-12-11",
    "- [x] Old thing ✅ 2026-11-01",
    "- [x] No date done",
    "- [-] Cancelled ❌ 2026-11-02",
    "",
  ].join("\n");

  it("extracts completed tasks up to a cutoff and keeps everything else", () => {
    const r = extractCompleted(file, "2026-12-01");
    assert.deepEqual(r.moved, ["- [x] Old thing ✅ 2026-11-01"]);
    assert.equal(r.remaining, file.replace("- [x] Old thing ✅ 2026-11-01\n", ""));
  });
  it("archives every completed task, including ones with no date, when there is no cutoff", () => {
    const r = extractCompleted(file, null);
    assert.equal(r.moved.length, 3);
    assert.ok(r.remaining.includes("- [ ] Water plants 📅 2026-12-25"));
    assert.ok(r.remaining.includes("- [-] Cancelled"));
    assert.ok(r.remaining.includes("Cleaning Date: 2026-09-27"));
  });
  it("moves tasks into a new archive file and removes them from the task file", async () => {
    const main = new FakeRemote(file);
    const archive = new FakeRemote(null);
    const r = await archiveCompleted(main, archive, { cutoff: "2026-12-01", today: TODAY });
    assert.equal(r.moved, 1);
    assert.equal(archive.content, "# Archive\n\n## Archived 2026-12-18\n- [x] Old thing ✅ 2026-11-01\n");
    assert.ok(!main.content.includes("Old thing"));
    assert.ok(main.content.includes("- [x] Water plants 📅 2026-12-11 ✅ 2026-12-11"));
  });
  it("appends to an existing archive", async () => {
    const main = new FakeRemote("- [x] a ✅ 2026-01-01\n- [ ] b\n");
    const archive = new FakeRemote("# Archive\n\n## Archived 2026-11-01\n- [x] z ✅ 2026-10-01\n");
    await archiveCompleted(main, archive, { cutoff: null, today: TODAY });
    assert.equal(
      archive.content,
      "# Archive\n\n## Archived 2026-11-01\n- [x] z ✅ 2026-10-01\n\n## Archived 2026-12-18\n- [x] a ✅ 2026-01-01\n",
    );
    assert.equal(main.content, "- [ ] b\n");
  });
  it("writes nothing when there is nothing to archive", async () => {
    const main = new FakeRemote("- [ ] a\n");
    const archive = new FakeRemote(null);
    const r = await archiveCompleted(main, archive, { cutoff: null, today: TODAY });
    assert.equal(r.moved, 0);
    assert.equal(main.puts + archive.puts, 0);
  });
  it("can be re-run after a failure between the two writes without duplicating", async () => {
    const main = new FakeRemote("- [x] a ✅ 2026-01-01\n- [ ] b\n");
    const archive = new FakeRemote(null);
    const realPut = main.put.bind(main);
    main.put = async () => {
      throw new NetworkError();
    };
    await assert.rejects(archiveCompleted(main, archive, { cutoff: null, today: TODAY }), NetworkError);
    assert.equal(main.content, "- [x] a ✅ 2026-01-01\n- [ ] b\n"); // task file untouched
    main.put = realPut;
    await archiveCompleted(main, archive, { cutoff: null, today: TODAY });
    assert.equal(main.content, "- [ ] b\n");
    assert.equal(archive.content.split("- [x] a ✅ 2026-01-01").length - 1, 1); // exactly once
  });
  it("retries when the task file changed during archiving and keeps the other writer's change", async () => {
    const main = new FakeRemote("- [x] a ✅ 2026-01-01\n- [ ] b\n");
    const archive = new FakeRemote(null);
    main.interfere = () => {
      main.content += "- [ ] added elsewhere\n";
      main.version++;
    };
    await archiveCompleted(main, archive, { cutoff: null, today: TODAY });
    assert.equal(main.content, "- [ ] b\n- [ ] added elsewhere\n");
    assert.equal(archive.content.split("- [x] a ✅ 2026-01-01").length - 1, 1);
  });
  it("derives the default archive path", () => {
    assert.equal(defaultArchivePath("tasks.md"), "tasks-archive.md");
    assert.equal(defaultArchivePath("notes/Routine Tasks.md"), "notes/Routine Tasks-archive.md");
    assert.equal(defaultArchivePath("tasks"), "tasks-archive.md");
  });
});

describe("splitTags", () => {
  it("moves tags out of the text and keeps their order", async () => {
    const { splitTags } = await import("../app/src/tags.js");
    assert.deepEqual(splitTags("Check on plants #Admin #home"), { text: "Check on plants", tags: ["#Admin", "#home"] });
    assert.deepEqual(splitTags("Acorn 💰 $89.99 #2w #autopay #subscription"), {
      text: "Acorn 💰 $89.99",
      tags: ["#2w", "#autopay", "#subscription"],
    });
  });
  it("handles tags in the middle, duplicates and nested tags", async () => {
    const { splitTags } = await import("../app/src/tags.js");
    assert.deepEqual(splitTags("Pay #bills rent #bills #home/utilities"), { text: "Pay rent", tags: ["#bills", "#home/utilities"] });
  });
  it("leaves text without tags, and things that are not tags, alone", async () => {
    const { splitTags } = await import("../app/src/tags.js");
    assert.deepEqual(splitTags("Learn C# basics"), { text: "Learn C# basics", tags: [] });
    assert.deepEqual(splitTags("Order #123 from shop"), { text: "Order from shop", tags: ["#123"] });
    assert.deepEqual(splitTags("Plain task"), { text: "Plain task", tags: [] });
  });
  it("keeps the original text when it is only tags", async () => {
    const { splitTags } = await import("../app/src/tags.js");
    assert.deepEqual(splitTags("#inbox #todo"), { text: "#inbox #todo", tags: [] });
  });
});
