import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  branches,
  deleteBranches,
  isRepo,
  report,
  removable,
} from "../src/core";

const run = promisify(execFile);

let dir: string;

async function git(args: string[]) {
  return (await run("git", args, { cwd: dir })).stdout.trim();
}

async function commit(name: string, message: string) {
  writeFileSync(join(dir, name), message);
  await git(["add", "-A"]);
  await git(["commit", "-m", message]);
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "git-sweep-test-"));
  await git(["init", "-b", "main"]);
  await git(["config", "user.email", "test@test.dev"]);
  await git(["config", "user.name", "Test"]);
  await commit("README.md", "init");
  await git(["checkout", "-b", "feature/done"]);
  await commit("feature.txt", "feature work");
  await git(["checkout", "main"]);
  await git(["merge", "feature/done", "--no-ff", "-m", "merge feature"]);
  await git(["checkout", "-b", "feature/unmerged"]);
  await commit("unmerged.txt", "work in progress");
  await git(["checkout", "main"]);
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("isRepo", () => {
  test("true inside the fixture repo", async () => {
    expect(await isRepo(dir)).toBe(true);
  });
  test("false outside a repo", async () => {
    expect(await isRepo(tmpdir())).toBe(false);
  });
});

describe("branches", () => {
  test("lists all local branches with state", async () => {
    const bs = await branches(dir);
    const names = bs.map((b) => b.name);
    expect(names).toContain("main");
    expect(names).toContain("feature/done");
    expect(names).toContain("feature/unmerged");
  });

  test("marks current, merged and age", async () => {
    const bs = await branches(dir);
    const main = bs.find((b) => b.name === "main")!;
    const done = bs.find((b) => b.name === "feature/done")!;
    const wip = bs.find((b) => b.name === "feature/unmerged")!;
    expect(main.current).toBe(true);
    expect(done.merged).toBe(true);
    expect(wip.merged).toBe(false);
    expect(done.lastCommitDays).toBe(0);
  });
});

describe("removable", () => {
  test("keeps protected and current branches", async () => {
    const bs = await branches(dir);
    const names = removable(bs, {}).map((b) => b.name);
    expect(names).toContain("feature/done"); // merged → removable
    expect(names).not.toContain("main"); // protected + current
    expect(names).not.toContain("feature/unmerged"); // not merged, no --days
  });

  test("--days sweeps idle unmerged branches too", async () => {
    const bs = await branches(dir);
    const names = removable(bs, { staleDays: -1 }).map((b) => b.name);
    expect(names).toContain("feature/unmerged");
  });

  test("custom protected list wins", async () => {
    const bs = await branches(dir);
    const names = removable(bs, { protectedBranches: ["feature/done"] }).map(
      (b) => b.name,
    );
    expect(names).not.toContain("feature/done");
  });
});

describe("report", () => {
  test("aggregates health data", async () => {
    const r = await report({ cwd: dir });
    expect(r.current).toBe("main");
    expect(r.dirty).toBe(false);
    expect(r.branches.length).toBe(3);
    expect(r.lastCommit).toContain("merge feature");
    expect(r.dotGitSizeKb).toBeGreaterThan(0);
  });

  test("detects a dirty working directory", async () => {
    writeFileSync(join(dir, "junk.txt"), "junk");
    const r = await report({ cwd: dir });
    expect(r.dirty).toBe(true);
    rmSync(join(dir, "junk.txt"));
  });
});

describe("deleteBranches", () => {
  test("deletes merged branches", async () => {
    const bs = await branches(dir);
    const names = removable(bs, {}).map((b) => b.name);
    await deleteBranches(names, false, dir);
    const after = (await branches(dir)).map((b) => b.name);
    expect(after).not.toContain("feature/done");
    expect(after).toContain("feature/unmerged");
  });
});