import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const exec = promisify(execFile);

const MAX_BUFFER = 32 * 1024 * 1024;

export interface BranchInfo {
  name: string;
  current: boolean;
  merged: boolean;
  /** days since the last commit on the branch tip */
  lastCommitDays: number;
  /** unix timestamp of the tip commit */
  lastCommitTs: number;
  subject: string;
}

export interface Report {
  current: string;
  branches: BranchInfo[];
  merged: BranchInfo[];
  dirty: boolean;
  remotes: string[];
  lastCommit: string;
  dotGitSizeKb: number;
}

export async function git(args: string[], cwd = "."): Promise<string> {
  const { stdout } = await exec("git", args, { cwd, maxBuffer: MAX_BUFFER });
  return stdout.trim();
}

export async function isRepo(cwd = "."): Promise<boolean> {
  try {
    const out = await git(["rev-parse", "--is-inside-work-tree"], cwd);
    return out === "true";
  } catch {
    return false;
  }
}

export const DEFAULT_PROTECTED = ["main", "master", "develop", "trunk", "production"];

/**
 * Collect every local branch with merge state and tip age.
 */
export async function branches(cwd = "."): Promise<BranchInfo[]> {
  const current = await git(["branch", "--show-current"], cwd);

  const mergedSet = new Set<string>();
  try {
    const merged = await git(["branch", "--merged", "HEAD"], cwd);
    for (const line of merged.split("\n").filter(Boolean)) {
      mergedSet.add(line.replace(/^\*?\s+/, ""));
    }
  } catch {
    // no commits yet or detached HEAD — nothing is merged
  }

  const out = await git(
    ["for-each-ref", "--format=%(refname:short)%00%(objectname)%00%(subject)", "refs/heads"],
    cwd,
  );
  const rows = out.split("\n").filter(Boolean).map((line) => line.split("\0"));
  const shas = rows.map((r) => r[1]).filter(Boolean);

  // tip commit timestamps in one batch (for-each-ref date placeholders are
  // unreliable across git builds/OSes, `log --no-walk --format=%ct` is not)
  const stamps: number[] = [];
  if (shas.length > 0) {
    try {
      const logOut = await git(["log", "--no-walk", "--format=%ct", ...shas], cwd);
      stamps.push(...logOut.split("\n").filter(Boolean).map(Number));
    } catch {
      /* empty repo edge case */
    }
  }

  const now = Math.floor(Date.now() / 1000);

  return rows
    .map((cols, i) => {
      const [name, , subject] = cols;
      const lastCommitTs = stamps[i] ?? now;
      return {
        name,
        current: name === current,
        merged: mergedSet.has(name),
        lastCommitTs,
        lastCommitDays: Math.max(0, Math.floor((now - lastCommitTs) / 86400)),
        subject,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export interface SweepOptions {
  cwd?: string;
  protectedBranches?: string[];
  /** consider branches older than this many days as stale */
  staleDays?: number;
}

/** Branches that are safe to delete: not protected, not current, merged (and/or stale). */
export function removable(bs: BranchInfo[], opts: SweepOptions): BranchInfo[] {
  const prot = new Set([
    ...(opts.protectedBranches ?? DEFAULT_PROTECTED),
    ...bs.filter((b) => b.current).map((b) => b.name),
  ]);
  return bs.filter(
    (b) =>
      !prot.has(b.name) &&
      !b.current &&
      (b.merged || (opts.staleDays !== undefined && b.lastCommitDays > opts.staleDays)),
  );
}

export async function report(opts: SweepOptions = {}): Promise<Report> {
  const cwd = opts.cwd ?? ".";
  const bs = await branches(cwd);
  const merged = bs.filter((b) => b.merged && !b.current);

  let dirty = false;
  try {
    dirty = (await git(["status", "--porcelain"], cwd)).length > 0;
  } catch {
    /* ignore */
  }

  let remotes: string[] = [];
  try {
    remotes = (await git(["remote"], cwd)).split("\n").filter(Boolean);
  } catch {
    /* no remote */
  }

  let lastCommit = "";
  try {
    lastCommit = await git(["log", "-1", "--format=%h %cs %s"], cwd);
  } catch {
    /* empty repo */
  }

  let dotGitSizeKb = 0;
  try {
    dotGitSizeKb = Math.round(dirSize(join(cwd, ".git")) / 1024);
  } catch {
    /* ignore */
  }

  return { current: bs.find((b) => b.current)?.name ?? "(detached)", branches: bs, merged, dirty, remotes, lastCommit, dotGitSizeKb };
}

export async function deleteBranches(names: string[], force: boolean, cwd = "."): Promise<void> {
  if (names.length === 0) return;
  await git(["branch", force ? "-D" : "-d", ...names], cwd);
}

/** Remote branches known locally that no longer exist on the remote. */
export async function staleRemoteBranches(cwd = "."): Promise<string[]> {
  try {
    const out = await git(
      ["branch", "-r", "--format=%(refname:short)"],
      cwd,
    );
    return out.split("\n").filter(Boolean);
  } catch {
    return [];
  }
}

/** `git fetch --prune` — drops remote-tracking branches deleted on the remote. */
export async function pruneRemotes(cwd = "."): Promise<void> {
  await git(["fetch", "--prune"], cwd);
}

function dirSize(dir: string): number {
  let size = 0;
  for (const entry of readdirSync(dir)) {
    const st = statSync(join(dir, entry));
    size += st.isDirectory() ? dirSize(join(dir, entry)) : st.size;
  }
  return size;
}