import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { getGitHistory, getGitCommit, getCommitFileDiff } = await jiti.import("./git-history.ts");

function git(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "History Test", GIT_AUTHOR_EMAIL: "test@example.invalid" },
  }).trim();
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-history-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "History Test");
  git(root, "config", "user.email", "test@example.invalid");
  git(root, "config", "core.autocrlf", "false");
  git(root, "config", "core.fsmonitor", "false");
  return root;
}

function commit(cwd, subject) {
  git(cwd, "add", ".");
  git(cwd, "commit", "-qm", subject, "--allow-empty");
  return git(cwd, "rev-parse", "HEAD");
}

test("history handles non-repositories, unborn branches, metadata, and pinned pages", async (t) => {
  const root = fixture(t);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-no-history-"));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  assert.equal((await getGitHistory(outside)).isGitRepository, false);
  assert.deepEqual((await getGitHistory(root)).commits, []);
  for (let index = 0; index < 53; index++) {
    commit(root, `Commit ${index}`);
  }
  const first = await getGitHistory(root);
  assert.equal(first.commits.length, 50);
  assert.equal(first.hasMore, true);
  assert.equal(first.commits[0].subject, "Commit 52");
  assert.equal(first.commits[0].author, "History Test");
  assert.ok(Number.isFinite(Date.parse(first.commits[0].date)));
  commit(root, "New commit after page one");
  const second = await getGitHistory(root, first.commits.length, first.head);
  assert.deepEqual(second.commits.map((item) => item.subject), ["Commit 2", "Commit 1", "Commit 0"]);
  assert.equal(second.hasMore, false);
  assert.equal(new Set([...first.commits, ...second.commits].map((item) => item.sha)).size, 53);
  await assert.rejects(getGitHistory(root, -1), /Invalid/);
  await assert.rejects(getGitHistory(root, 0, "--all"), /Invalid/);
});

test("commit reviews read root, modified, renamed, and deleted files from Git objects", async (t) => {
  const root = fixture(t);
  const oldPath = path.join(root, "old name.ts");
  const newPath = path.join(root, "new name.ts");
  const lines = Array.from({ length: 12 }, (_, index) => `export const value${index} = ${index};`).join("\n") + "\n";
  fs.writeFileSync(oldPath, lines);
  const initial = commit(root, "Initial source");
  const initialDetails = await getGitCommit(root, initial);
  assert.equal(initialDetails.parent, null);
  assert.equal(initialDetails.files[0].status, "added");
  assert.match((await getCommitFileDiff(root, oldPath, initial)).patch, /\+export const value0 = 0/);

  fs.renameSync(oldPath, newPath);
  fs.writeFileSync(newPath, lines.replace("value5 = 5", "value5 = 55"));
  const renamed = commit(root, "Rename source");
  const details = await getGitCommit(root, renamed);
  assert.equal(details.files[0].status, "renamed");
  assert.equal(details.files[0].filePath, newPath);
  const patch = (await getCommitFileDiff(root, newPath, renamed)).patch;
  assert.match(patch, /rename from old name.ts/);
  assert.match(patch, /-export const value5 = 5/);
  assert.match(patch, /\+export const value5 = 55/);

  fs.rmSync(newPath);
  const deleted = commit(root, "Delete source");
  assert.equal((await getGitCommit(root, deleted)).files[0].status, "deleted");
  assert.match((await getCommitFileDiff(root, newPath, deleted)).patch, /-export const value5 = 55/);
  assert.equal((await getCommitFileDiff(root, newPath, renamed)).patch, patch, "Later commits cannot alter a historical diff");
  fs.writeFileSync(newPath, "uncommitted text\n");
  assert.equal((await getCommitFileDiff(root, newPath, renamed)).patch, patch);
  assert.equal((await getCommitFileDiff(root, path.join(root, "missing.ts"), renamed)).supported, false);
  assert.equal((await getCommitFileDiff(root, path.join(root, "..", "outside.ts"), renamed)).supported, false);
  await assert.rejects(getGitCommit(root, "HEAD"), /Invalid commit/);
});

test("merge reviews compare against the first parent", async (t) => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, "base.txt"), "base\n");
  commit(root, "Base");
  git(root, "checkout", "-qb", "feature");
  const featurePath = path.join(root, "feature.txt");
  fs.writeFileSync(featurePath, "feature branch\n");
  commit(root, "Feature");
  git(root, "checkout", "-q", "main");
  fs.writeFileSync(path.join(root, "main.txt"), "main branch\n");
  const parent = commit(root, "Main");
  git(root, "merge", "--no-ff", "-qm", "Merge feature", "feature");
  const sha = git(root, "rev-parse", "HEAD");
  const details = await getGitCommit(root, sha);
  assert.equal(details.parent, parent);
  assert.deepEqual(details.files.map((file) => path.basename(file.filePath)), ["feature.txt"]);
  assert.match((await getCommitFileDiff(root, featurePath, sha)).patch, /\+feature branch/);
});

test("a moved file review excludes replacement source at the original path", async (t) => {
  const root = fixture(t);
  const oldPath = path.join(root, "old.txt");
  const newPath = path.join(root, "new.txt");
  const lines = Array.from({ length: 20 }, (_, index) => `Original line ${index}`).join("\n") + "\n";
  fs.writeFileSync(oldPath, lines);
  commit(root, "Original source");
  fs.renameSync(oldPath, newPath);
  fs.writeFileSync(newPath, lines.replace("line 10", "line ten"));
  fs.writeFileSync(oldPath, "Separate replacement source\n");
  const sha = commit(root, "Rename and replace");
  const details = await getGitCommit(root, sha);
  // Git treats this move as an addition because the original path still exists.
  assert.equal(details.files.find((file) => file.filePath === newPath).status, "added");
  const diff = await getCommitFileDiff(root, newPath, sha);
  assert.ok(diff.supported);
  assert.match(diff.patch, /\+Original line ten/);
  assert.ok(!diff.patch.includes("Separate replacement source"), "Every hunk must belong to the selected file");
});

test("history scopes subfolders and treats special filenames as literal paths", async (t) => {
  const root = fixture(t);
  const sub = path.join(root, "sub");
  fs.mkdirSync(sub);
  const literal = path.join(sub, "[test] file.txt");
  fs.writeFileSync(literal, "before\n");
  fs.writeFileSync(path.join(root, "outside.txt"), "outside\n");
  commit(root, "Both folders");
  fs.writeFileSync(literal, "after\n");
  const sha = commit(root, "Inside folder");
  fs.writeFileSync(path.join(root, "outside.txt"), "outside update\n");
  commit(root, "Outside folder");
  const history = await getGitHistory(sub);
  assert.deepEqual(history.commits.map((item) => item.subject), ["Inside folder", "Both folders"]);
  const details = await getGitCommit(sub, sha);
  assert.deepEqual(details.files.map((file) => file.filePath), [literal]);
  assert.match((await getCommitFileDiff(sub, literal, sha)).patch, /\+after/);
  assert.equal((await getCommitFileDiff(sub, path.join(root, "outside.txt"), sha)).supported, false);
});

test("binary and metadata-only changes keep a file entry without a text patch", async (t) => {
  const root = fixture(t);
  const file = path.join(root, "binary.bin");
  fs.writeFileSync(file, Buffer.from([0, 1, 2]));
  const sha = commit(root, "Binary file");
  assert.equal((await getGitCommit(root, sha)).files.length, 1);
  assert.equal((await getCommitFileDiff(root, file, sha)).supported, false);
});

test("historical gitlink diffs identify submodules so the review cannot edit directories", async (t) => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, "base.txt"), "base\n");
  const base = commit(root, "Base");
  git(root, "update-index", "--add", "--cacheinfo", "160000", base, "upstream");
  git(root, "commit", "-qm", "Submodule pointer");
  const sha = git(root, "rev-parse", "HEAD");
  const diff = await getCommitFileDiff(root, path.join(root, "upstream"), sha);
  assert.equal(diff.supported, true);
  assert.equal(diff.submodule, true);
});
