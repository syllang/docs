#!/usr/bin/env bash

set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "usage: $0 <base-sha> <head-sha>" >&2
  exit 1
fi

base_sha="$1"
head_sha="$2"

if [ "$base_sha" = "0000000000000000000000000000000000000000" ]; then
  if main_sha=$(git rev-parse --verify --quiet refs/remotes/origin/main) && [ "$main_sha" != "$(git rev-parse "$head_sha")" ]; then
    rev_list_args=(--reverse "origin/main..$head_sha")
  else
    rev_list_args=(-n 1 "$head_sha")
  fi
else
  rev_list_args=(--reverse "$base_sha..$head_sha")
fi

mapfile -t commits < <(git rev-list "${rev_list_args[@]}")

if [ "${#commits[@]}" -eq 0 ]; then
  echo "No commits to lint."
  exit 0
fi

for commit in "${commits[@]}"; do
  echo "Linting commit $commit"
  python3 scripts/validate-commit-scope.py --repo "$PWD" commit "$commit"
done
