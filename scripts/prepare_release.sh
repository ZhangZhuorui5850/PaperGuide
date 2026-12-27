#!/usr/bin/env bash
# Run only in a disposable, full-history checkout. Print the selected tag on stdout.
set -euo pipefail
fail() { echo "$1" >&2; exit 1; }
version_at() {
  git show "$1:src/manifest.json" | python3 -c 'import json,sys; print(json.load(sys.stdin)["version"])'
}

ref=$1
case "$ref" in
  refs/tags/*) tag=${ref#refs/tags/} ;;
  refs/heads/main) tag=${2:-v$(version_at HEAD)} ;;
  *) fail "Unsupported ref: $ref" ;;
esac
[[ "$tag" =~ ^v[0-9]+(\.[0-9]+){2,3}$ ]] || fail "Invalid tag: $tag"
commit=$(git rev-parse --verify --quiet "refs/tags/$tag^{commit}") || fail "Missing tag: $tag"
if [[ "$ref" == refs/tags/* && "$commit" != "$(git rev-parse HEAD)" ]]; then
  fail "Release tag changed since the workflow started: $tag"
fi
git merge-base --is-ancestor "$commit" refs/remotes/origin/main || fail "$tag is not on main"
[[ "$tag" == "v$(version_at "$commit")" ]] || fail "Tag/version mismatch: $tag"

# Manual dispatch runs on main, which may have advanced since the tag was created.
git checkout --quiet --detach "$commit"
echo "$tag"
