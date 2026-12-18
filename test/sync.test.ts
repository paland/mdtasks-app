import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { applyOp, commitMessage, ConflictError, flush, type Op, type Remote } from "../app/src/sync.js";
import { AuthError, GitHubStorage, NetworkError, fromBase64, toBase64 } from "../app/src/github.js";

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
