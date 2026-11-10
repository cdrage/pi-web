import { execFile } from "child_process";
import path from "path";
import { promisify } from "util";
import type { GitCommit, GitCommitResponse, GitFileDiffResponse, GitFileStatus, GitHistoryResponse } from "./git-types";
import { resolveExistingPath, samePath, toNativePath } from "./paths";

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 10_000;
const GIT_MAX_BUFFER = 1024 * 1024;
const HISTORY_PAGE_SIZE = 50;
const COMMIT_FIELDS = 4;
const COMMIT_FORMAT = "%H%x00%an%x00%aI%x00%s";
const GITLINK_MODE = "160000";
const STATUS_KINDS = { A: "added", D: "deleted", R: "renamed", C: "added", M: "modified", T: "modified" } as const;

interface CommitFile extends GitFileStatus {
  originalPath?: string;
}

export function isCommitSha(value: string): boolean {
  return /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
}

async function git(cwd: string, args: string[]): Promise<string> {
  // History reads never invoke repository hooks, external diffs, or text conversion.
  const { stdout } = await execFileAsync("git", ["--literal-pathspecs", "-c", "core.fsmonitor=false", "-C", cwd, ...args], {
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: GIT_MAX_BUFFER,
    env: { ...process.env, LC_ALL: "C" },
  });
  return stdout;
}

function commitFrom(fields: string[]): GitCommit {
  const [sha, author, date, subject] = fields;
  return { sha, author, date, subject };
}

async function repositoryRoot(cwd: string): Promise<string | null> {
  try {
    return toNativePath((await git(cwd, ["rev-parse", "--show-toplevel"])).trim());
  } catch {
    return null;
  }
}

export async function getGitHistory(cwd: string, offset = 0, head?: string): Promise<GitHistoryResponse> {
  if (!Number.isSafeInteger(offset) || offset < 0 || (head !== undefined && !isCommitSha(head))) {
    throw new Error("Invalid history page.");
  }
  const root = await repositoryRoot(cwd);
  const empty = { isGitRepository: Boolean(root), repositoryRoot: root, head: null, commits: [], hasMore: false };
  if (!root) {
    return empty;
  }
  if (!head) {
    try {
      head = (await git(cwd, ["rev-parse", "--verify", "HEAD"])).trim();
    } catch {
      return empty;
    }
  }

  // Pin subsequent pages to this commit so new commits cannot shift the offset.
  const paths = samePath(resolveExistingPath(cwd), resolveExistingPath(root)) ? [] : ["."];
  const output = await git(cwd, ["log", "-z", `--format=${COMMIT_FORMAT}`, `--max-count=${HISTORY_PAGE_SIZE + 1}`, `--skip=${offset}`, head, "--", ...paths]);
  const fields = output.split("\0");
  const commits: GitCommit[] = [];
  for (let index = 0; index + COMMIT_FIELDS <= fields.length; index += COMMIT_FIELDS) {
    commits.push(commitFrom(fields.slice(index, index + COMMIT_FIELDS)));
  }
  return { ...empty, head, commits: commits.slice(0, HISTORY_PAGE_SIZE), hasMore: commits.length > HISTORY_PAGE_SIZE };
}

async function readCommit(cwd: string, sha: string) {
  if (!isCommitSha(sha)) {
    throw new Error("Invalid commit SHA.");
  }
  const fields = (await git(cwd, ["show", "-s", `--format=${COMMIT_FORMAT}%x00%P`, sha, "--"])).trimEnd().split("\0");
  return { commit: commitFrom(fields), parent: fields[COMMIT_FIELDS]?.split(" ")[0] || null };
}

function diffArgs(sha: string, parent: string | null): string[] {
  // Merge commits compare against their first parent. Root commits compare against an empty tree.
  return parent ? ["diff", parent, sha] : ["diff-tree", "--root", "--no-commit-id", "-r", sha];
}

async function changedFiles(cwd: string, sha: string, parent: string | null): Promise<CommitFile[]> {
  const output = await git(cwd, [...diffArgs(sha, parent), "--relative", "--name-status", "-z", "--find-renames", "--", "."]);
  const fields = output.split("\0");
  const files: CommitFile[] = [];
  for (let index = 0; index < fields.length - 1;) {
    const code = fields[index++][0] as keyof typeof STATUS_KINDS;
    let name = fields[index++];
    const originalPath = code === "R" ? name : undefined;
    if (code === "R" || code === "C") {
      name = fields[index++];
    }
    if (!name || !STATUS_KINDS[code]) {
      continue;
    }
    files.push({
      filePath: path.resolve(cwd, name), originalPath, status: STATUS_KINDS[code],
      code: code === "C" ? "A" : code === "T" ? "M" : code,
      indexStatus: " ", worktreeStatus: " ",
    });
  }
  return files;
}

export async function getGitCommit(cwd: string, sha: string): Promise<GitCommitResponse> {
  const root = await repositoryRoot(cwd);
  if (!root) {
    throw new Error("Directory is not a Git repository.");
  }
  const details = await readCommit(cwd, sha);
  const files = await changedFiles(cwd, sha, details.parent);
  return { ...details, isGitRepository: true, repositoryRoot: root, files };
}

export async function getCommitFileDiff(cwd: string, filePath: string, sha: string): Promise<GitFileDiffResponse> {
  const details = await readCommit(cwd, sha);
  const relative = path.relative(path.resolve(cwd), path.resolve(filePath));
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return { supported: false };
  }
  const files = await changedFiles(cwd, sha, details.parent);
  const file = files.find((entry) => samePath(entry.filePath, path.resolve(cwd, relative)));
  if (!file) {
    return { supported: false };
  }

  // Include both names so Git can show the rename's original source.
  const paths = file.originalPath ? [file.originalPath, relative] : [relative];
  try {
    const patch = await git(cwd, [...diffArgs(sha, details.parent), "--relative", "--patch", "--no-color", "--no-ext-diff", "--no-textconv", "--find-renames", "--unified=3", "--submodule=short", "--", ...paths]);
    if (!patch.includes("\n@@ ")) {
      return { supported: false };
    }
    const mode = patch.match(/^index [a-f0-9]+\.\.[a-f0-9]+ (\d+)$/m)?.[1];
    const submodule = mode === GITLINK_MODE || patch.includes(`\nnew file mode ${GITLINK_MODE}\n`);
    return { supported: true, status: file.status, patch, ...(submodule ? { submodule: true } : {}) };
  } catch {
    return { supported: false };
  }
}
