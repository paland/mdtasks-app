import { ConflictError, type Remote } from "./sync.js";

export interface GitHubConfig {
  owner: string;
  repo: string;
  branch: string;
  /** Path of the markdown file inside the repo, e.g. "tasks.md". */
  path: string;
  /** Fine-grained personal access token with Contents read/write on this repo only. */
  token: string;
  /** Where archived (completed) tasks go. Defaults to the task file name plus "-archive". */
  archivePath?: string;
}

/** "tasks.md" -> "tasks-archive.md", "notes/Routine Tasks.md" -> "notes/Routine Tasks-archive.md". */
export function defaultArchivePath(path: string): string {
  return path.replace(/(\.md)?$/i, "-archive.md");
}

export class NetworkError extends Error {
  constructor(message = "Network unavailable") {
    super(message);
    this.name = "NetworkError";
  }
}

export class AuthError extends Error {
  constructor(message = "GitHub rejected the token") {
    super(message);
    this.name = "AuthError";
  }
}

export class GitHubError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "GitHubError";
  }
}

export function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

export function fromBase64(b64: string): string {
  const bin = atob(b64.replace(/\s/g, ""));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/** Reads and writes one markdown file through the GitHub Contents API. */
export class GitHubStorage implements Remote {
  constructor(
    private cfg: GitHubConfig,
    private fetchImpl: typeof fetch = (...a) => fetch(...a),
  ) {}

  private url(): string {
    const { owner, repo, path } = this.cfg;
    const p = path.split("/").map(encodeURIComponent).join("/");
    return `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${p}`;
  }

  private async request(url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.fetchImpl(url, {
        ...init,
        cache: "no-store",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${this.cfg.token}`,
          "X-GitHub-Api-Version": "2022-11-28",
          ...(init.body ? { "Content-Type": "application/json" } : {}),
        },
      });
    } catch {
      throw new NetworkError();
    }
  }

  private async fail(res: Response): Promise<never> {
    let detail = "";
    try {
      detail = ((await res.json()) as { message?: string }).message ?? "";
    } catch {
      /* ignore */
    }
    if (res.status === 401 || (res.status === 403 && !/rate limit/i.test(detail))) {
      throw new AuthError(detail || "GitHub rejected the token");
    }
    throw new GitHubError(detail || `GitHub error ${res.status}`, res.status);
  }

  async get(): Promise<{ content: string; sha: string | null }> {
    const res = await this.request(`${this.url()}?ref=${encodeURIComponent(this.cfg.branch)}`, { method: "GET" });
    if (res.status === 404) return { content: "", sha: null };
    if (!res.ok) return this.fail(res);
    const data = (await res.json()) as { content?: string; sha?: string; encoding?: string };
    if (data.encoding !== "base64" || typeof data.content !== "string" || !data.sha) {
      throw new GitHubError("Unexpected response (is the path a file under 1 MB?)", res.status);
    }
    return { content: fromBase64(data.content), sha: data.sha };
  }

  async put(content: string, sha: string | null, message: string): Promise<string> {
    const body: Record<string, string> = {
      message,
      content: toBase64(content),
      branch: this.cfg.branch,
    };
    if (sha) body.sha = sha;
    const res = await this.request(this.url(), { method: "PUT", body: JSON.stringify(body) });
    if (res.status === 409 || res.status === 422) throw new ConflictError();
    if (!res.ok) return this.fail(res);
    const data = (await res.json()) as { content?: { sha?: string } };
    const newSha = data.content?.sha;
    if (!newSha) throw new GitHubError("Unexpected response from GitHub", res.status);
    return newSha;
  }
}
