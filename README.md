# git-sweep

> Sweep merged & stale branches out of your repos.

`git-sweep` is a tiny, **zero-dependency** git hygiene CLI. It tells you which
branches are safe to delete, shows what's rotting in your repo, and sweeps it
in one command — with the current branch and your protected branches always
kept safe.

```
$ git-sweep

git-sweep report
────────────────────────────────────────────────
  branch      main
  last commit a4fb339 2026-12-19 add sweep command
  working dir clean
  remotes     origin
  .git size   412 KB

branches (5)
  main                  today · merged
  feature/done          2d ago · merged
  feature/old-ui        3mo ago · merged
  feature/unmerged    14mo ago
  release/2.1          2mo ago
  4 merged branches can be swept → git-sweep clean
```

## Install

Requires [Bun](https://bun.sh).

```sh
bun install -g github:y7823366-oss/git-sweep
# or, from a clone:
git clone https://github.com/y7823366-oss/git-sweep && cd git-sweep
bun link
```

## Usage

```sh
git-sweep                # repo health report
git-sweep clean          # delete merged branches (asks first)
git-sweep clean --yes    # no prompt
git-sweep clean -n       # dry run — show only
git-sweep clean -d 90    # also sweep branches idle > 90 days
git-sweep clean -p hotfix,release/*   # extra protected branches
git-sweep clean -f       # hard delete (git branch -D)
git-sweep prune          # git fetch --prune: drop remote branches gone upstream
```

### Safety

A branch is only swept when **all** of these hold:

- it is **not** the branch you're on,
- it is **not** protected (`main`, `master`, `develop`, `trunk`, `production`, or anything you pass via `--protect`),
- it is **merged** into HEAD — or, with `--days N`, older than N days.

`clean` uses the soft `git branch -d` by default and shows you the list before
deleting anything unless you pass `--yes`.

## Options

| Flag | Meaning |
| --- | --- |
| `-y, --yes` | skip the confirmation prompt |
| `-n, --dry-run` | preview only, delete nothing |
| `-d, --days N` | also sweep branches idle longer than N days |
| `-p, --protect LIST` | comma-separated extra protected branch names |
| `-f, --force` | use `git branch -D` |
| `-C, --cwd DIR` | run inside DIR instead of the current directory |
| `-h, --help` / `-v, --version` | help / version |

## Development

```sh
bun test        # 10 tests, real temp git repos, no mocks
```

## License

MIT