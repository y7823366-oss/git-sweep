#!/usr/bin/env bun
/**
 * git-sweep — sweep merged & stale branches out of your repos.
 *
 * Usage:
 *   git-sweep                show a repo health report
 *   git-sweep clean          delete merged branches (asks for confirmation)
 *   git-sweep clean --dry-run
 *   git-sweep clean --days 90      also sweep branches idle > 90 days
 *   git-sweep clean --yes    no confirmation prompt
 *   git-sweep prune          git fetch --prune (drop deleted remote branches)
 */
import {
  branches,
  deleteBranches,
  isRepo,
  pruneRemotes,
  report,
  DEFAULT_PROTECTED,
  type BranchInfo,
} from "./core";

const VERSION = "0.1.0";

// ---------- tiny ANSI helpers (no deps) ----------
const isTty = process.stdout.isTTY && !process.env.NO_COLOR;
const c = {
  bold: (s: string) => (isTty ? `\x1b[1m${s}\x1b[22m` : s),
  dim: (s: string) => (isTty ? `\x1b[2m${s}\x1b[22m` : s),
  red: (s: string) => (isTty ? `\x1b[31m${s}\x1b[39m` : s),
  green: (s: string) => (isTty ? `\x1b[32m${s}\x1b[39m` : s),
  yellow: (s: string) => (isTty ? `\x1b[33m${s}\x1b[39m` : s),
  cyan: (s: string) => (isTty ? `\x1b[36m${s}\x1b[39m` : s),
};

function age(days: number): string {
  if (days === 0) return "today";
  if (days === 1) return "1d ago";
  if (days < 30) return `${days}d ago`;
  if (days < 365) return `${Math.floor(days / 30)}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
}

// ---------- args ----------
interface Args {
  command: string;
  cwd: string;
  yes: boolean;
  dryRun: boolean;
  force: boolean;
  days?: number;
  protect: string[];
  help: boolean;
  version: boolean;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    command: "report",
    cwd: ".",
    yes: false,
    dryRun: false,
    force: false,
    protect: [],
    help: false,
    version: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") args.help = true;
    else if (a === "--version" || a === "-v") args.version = true;
    else if (a === "--yes" || a === "-y") args.yes = true;
    else if (a === "--dry-run") args.dryRun = true;
    else if (a === "--force" || a === "-f") args.force = true;
    else if (a === "--days" || a === "-d") args.days = Number(argv[++i]);
    else if (a === "--protect" || a === "-p")
      args.protect.push(...argv[++i].split(","));
    else if (a === "--cwd" || a === "-C") args.cwd = argv[++i];
    else if (!a.startsWith("-") && args.command === "report") args.command = a;
    else if (!a.startsWith("-")) args.command = a; // unknown command -> error later
  }
  return args;
}

const HELP = `git-sweep v${VERSION} — sweep merged & stale branches out of your repos

Usage:
  git-sweep [command] [options]

Commands:
  report        (default) show repo health: branches, merges, dirt, size
  clean         delete merged branches (protected ones are kept)
  prune         git fetch --prune — drop remote-tracking branches gone upstream

Options:
  -y, --yes           skip the confirmation prompt on clean
  -n, --dry-run       show what would be deleted, delete nothing
      --days N        also sweep branches idle for more than N days
  -p, --protect LIST  extra protected branches, comma separated
  -f, --force         use git branch -D (hard delete)
  -C, --cwd DIR       run inside DIR instead of the current directory
  -h, --help          this help
  -v, --version       version

Protected by default: ${[...DEFAULT_PROTECTED, "<current>"].join(", ")}
`;

// ---------- commands ----------
function branchRow(b: BranchInfo, mark: (s: string) => string): string {
  const flags: string[] = [];
  if (b.merged) flags.push(mark("merged"));
  return [
    "  " + (b.current ? mark(c.bold(b.name)) : b.name),
    c.dim(age(b.lastCommitDays).padStart(9)),
    flags.length ? c.dim("· " + flags.join(" ")) : "",
  ].join(" ");
}

async function cmdReport(cwd: string): Promise<number> {
  const r = await report({ cwd });
  console.log("");
  console.log(c.bold("git-sweep report"));
  console.log(c.dim("─".repeat(48)));
  console.log(`  branch      ${c.cyan(r.current)}`);
  console.log(`  last commit ${r.lastCommit || c.dim("(empty repo)")}`);
  console.log(`  working dir ${r.dirty ? c.yellow("dirty") : c.green("clean")}`);
  console.log(`  remotes     ${r.remotes.length ? r.remotes.join(", ") : c.dim("none")}`);
  console.log(`  .git size   ${r.dotGitSizeKb} KB`);
  console.log("");
  console.log(c.bold(`branches (${r.branches.length})`));
  for (const b of r.branches) console.log(branchRow(b, c.green));

  const removableN = r.merged.filter((b) => b.name !== r.current).length;
  console.log("");
  if (removableN > 0) {
    console.log(
      `  ${c.green(String(removableN))} merged branch${removableN === 1 ? "" : "es"} can be swept → ${c.bold("git-sweep clean")}`,
    );
  } else {
    console.log(`  ${c.green("✓")} nothing to sweep, tidy repo`);
  }
  console.log("");
  return 0;
}

async function confirm(question: string): Promise<boolean> {
  process.stdout.write(`${question} [y/N] `);
  const buf = Buffer.alloc(64);
  const read = await new Promise<number>((resolve) => {
    process.stdin.once("readable", () => resolve(process.stdin.read(buf)?.length ?? 0));
    process.stdin.resume();
  });
  const answer = buf.subarray(0, read).toString().trim().toLowerCase();
  process.stdout.write("\n");
  return answer === "y" || answer === "yes";
}

async function cmdClean(args: Args): Promise<number> {
  const r = await report({ cwd: args.cwd });
  const targets = r.branches.filter(
    (b) =>
      !b.current &&
      !args.protect.includes(b.name) &&
      !DEFAULT_PROTECTED.includes(b.name) &&
      (b.merged || (args.days !== undefined && b.lastCommitDays > args.days)),
  );

  if (targets.length === 0) {
    console.log(`\n${c.green("✓")} nothing to sweep\n`);
    return 0;
  }

  console.log(c.bold(`\n  ${targets.length} branch(es) to sweep:`));
  for (const b of targets) console.log(branchRow(b, c.red));

  if (args.dryRun) {
    console.log(c.dim(`\n  dry run — nothing deleted\n`));
    return 0;
  }

  if (!args.yes && !(await confirm(`  Delete ${targets.length} branch(es)?`))) {
    console.log(c.dim("\n  aborted\n"));
    return 0;
  }

  await deleteBranches(
    targets.map((b) => b.name),
    args.force,
    args.cwd,
  );
  console.log(
    c.green(`\n  ✓ swept ${targets.length} branch(es)\n`),
  );
  return 0;
}

async function cmdPrune(cwd: string): Promise<number> {
  console.log(c.dim("\n  fetching --prune …\n"));
  await pruneRemotes(cwd);
  console.log(c.green("  ✓ remote-tracking branches pruned\n"));
  return 0;
}

// ---------- main ----------
async function main(): Promise<number> {
  const args = parseArgs(Bun.argv.slice(2));
  if (args.help) return console.log(HELP), 0;
  if (args.version) return console.log(VERSION), 0;

  if (!(await isRepo(args.cwd))) {
    console.error(c.red(`git-sweep: not a git repository: ${args.cwd}`));
    return 1;
  }

  switch (args.command) {
    case "report":
      return cmdReport(args.cwd);
    case "clean":
      return cmdClean(args);
    case "prune":
      return cmdPrune(args.cwd);
    default:
      console.error(c.red(`git-sweep: unknown command '${args.command}'\n`));
      console.error(HELP);
      return 1;
  }
}

main().then((code) => process.exit(code));