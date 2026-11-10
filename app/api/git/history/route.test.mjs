import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-history-route-")));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
const previousCache = globalThis.__piAllowedRootsCache;
const previousRoots = globalThis.__piAdditionalAllowedRoots;
delete globalThis.__piAllowedRootsCache;
delete globalThis.__piAdditionalAllowedRoots;
process.env.PI_CODING_AGENT_DIR = path.join(root, "agent");
fs.mkdirSync(process.env.PI_CODING_AGENT_DIR);
test.after(() => {
  if (previousAgentDir === undefined) {
    delete process.env.PI_CODING_AGENT_DIR;
  } else {
    process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  }
  globalThis.__piAllowedRootsCache = previousCache;
  globalThis.__piAdditionalAllowedRoots = previousRoots;
  fs.rmSync(root, { recursive: true, force: true });
});

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, moduleCache: false });
const { GET } = await jiti.import("./route.ts");
const { allowFileRoot } = await jiti.import("../../../../lib/file-access.ts");
const { NextRequest } = await jiti.import("next/server");
const repo = path.join(root, "repo");
fs.mkdirSync(repo);
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
git("init", "-q");
fs.writeFileSync(path.join(repo, "old.txt"), "historical source\n");
git("add", ".");
git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "Initial source");
const sha = git("rev-parse", "HEAD");
allowFileRoot(repo);

function request(params) {
  return GET(new NextRequest(`http://localhost/api/git/history?${new URLSearchParams(params)}`));
}

test("history routes return commits and patches after the worktree file disappears", async () => {
  fs.rmSync(path.join(repo, "old.txt"), { force: true });
  const history = await request({ cwd: repo });
  assert.equal(history.status, HTTP_OK);
  assert.equal((await history.json()).commits[0].sha, sha);
  const commit = await request({ cwd: repo, commit: sha });
  assert.equal(commit.status, HTTP_OK);
  assert.equal((await commit.json()).files[0].filePath, path.join(repo, "old.txt"));
  const diff = await request({ cwd: repo, commit: sha, path: path.join(repo, "old.txt") });
  assert.equal(diff.status, HTTP_OK);
  assert.match((await diff.json()).patch, /\+historical source/);
});

test("history refuses invalid refs, offsets, paths, and unauthorized folders", async () => {
  for (const params of [
    {}, { cwd: "relative" }, { cwd: repo, commit: "HEAD" }, { cwd: repo, head: "--all" },
    { cwd: repo, offset: "-1" }, { cwd: repo, offset: "1e2" }, { cwd: repo, offset: "9007199254740992" },
    { cwd: repo, commit: sha, path: "old.txt" }, { cwd: repo, path: path.join(repo, "old.txt") },
    { cwd: repo, commit: sha, path: `${repo}/../outside.txt` },
  ]) {
    assert.equal((await request(params)).status, HTTP_BAD_REQUEST, JSON.stringify(params));
  }
  assert.equal((await request({ cwd: root })).status, HTTP_FORBIDDEN);
  const outside = await request({ cwd: repo, commit: sha, path: path.join(root, "outside.txt") });
  assert.deepEqual(await outside.json(), { supported: false });
});

test("an allowed lexical path cannot expose a repository through an outside directory link", { skip: process.platform === "win32" }, async () => {
  const outside = path.join(root, "outside");
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(repo, "link"));
  assert.equal((await request({ cwd: path.join(repo, "link") })).status, HTTP_FORBIDDEN);
});
