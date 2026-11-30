#!/usr/bin/env bash
# Promotes a tested dev commit to main by fast-forwarding main to that exact commit.
# See docs/development.md#releasing.
#
#   promote.sh [<sha>] [--dry-run]
#
# The commit must be on dev, main must be an ancestor of it (so the push is a fast-forward and main
# stays linear), and each workflow in GATES must have passed on it. Without a sha it takes dev's
# newest commit that passes. It pushes with your own git credentials rather than from a workflow, so
# the push to main starts main's workflows as any push does (a push by a workflow's token starts none).
#
#   GATES   the workflows that must have passed on the commit (default: ci.yml)
set -euo pipefail

repo=chrisjowen/wheelhouse
read -r -a gates <<< "${GATES:-ci.yml}"
root=$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)
sha='' dry_run=''
for arg in "$@"; do
  case $arg in
    --dry-run) dry_run=1 ;;
    -*) echo "promote: unknown option $arg" >&2; exit 2 ;;
    *) sha=$arg ;;
  esac
done

git -C "$root" fetch -q origin main dev

# Whether every gate has a successful run on the commit.
passed() {
  local gate
  for gate in "${gates[@]}"; do
    [[ $(gh run list -R "$repo" --workflow "$gate" --commit "$1" --status success --limit 1 --json databaseId --jq length) == 1 ]] || return 1
  done
}

if [[ -z $sha ]]; then
  for candidate in $(git -C "$root" rev-list --first-parent --max-count=30 origin/main..origin/dev); do
    if passed "$candidate"; then sha=$candidate; break; fi
  done
  [[ -n $sha ]] || { echo "promote: none of dev's newest 30 commits that main lacks has passed ${gates[*]}" >&2; exit 1; }
else
  given=$sha
  sha=$(git -C "$root" rev-parse --verify --quiet "$given^{commit}") || { echo "promote: $given is not on dev" >&2; exit 1; }
fi

git -C "$root" merge-base --is-ancestor "$sha" origin/dev || { echo "promote: $sha is not on dev" >&2; exit 1; }
if [[ $(git -C "$root" rev-parse origin/main) == "$sha" ]]; then
  echo "promote: main is already at $sha"
  exit 0
fi
if ! git -C "$root" merge-base --is-ancestor origin/main "$sha"; then
  echo "promote: main has commits $sha lacks, so this would not be a fast-forward." >&2
  echo "Merge main into dev first (a hotfix's merge-back, with a merge commit), then promote a commit after it." >&2
  exit 1
fi
passed "$sha" || { echo "promote: ${gates[*]} have not all passed on $sha" >&2; exit 1; }

echo "Promoting $(git -C "$root" log -1 --format='%h %s' "$sha") to main:"
git -C "$root" log --oneline --first-parent "origin/main..$sha"
if [[ -n $dry_run ]]; then
  echo "(dry run: main not moved)"
  exit 0
fi
git -C "$root" push origin "$sha:refs/heads/main"
