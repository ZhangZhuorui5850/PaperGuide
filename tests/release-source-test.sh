#!/usr/bin/env bash
# Exercise actual Git refs in a disposable repository, without contacting GitHub.
set -euo pipefail
guard="$PWD/scripts/prepare_release.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
git init -q
git config user.name "Release test"
git config user.email "test@example.invalid"
git config commit.gpgSign false
git config tag.gpgSign false
mkdir src
echo '{"version":"1.2.3"}' > src/manifest.json
git add src/manifest.json
git commit -qm base
base=$(git rev-parse HEAD)
git tag -a v1.2.3 -m release
git tag v1.2.9
git commit --allow-empty -qm later
main=$(git rev-parse HEAD)
git update-ref refs/remotes/origin/main "$main"

reject() {
  local reason=$1 before
  shift
  before=$(git rev-parse HEAD)
  if bash "$guard" "$@" >result 2>&1 || ! grep -Fq "$reason" result; then
    cat result >&2
    echo "Expected rejection: $reason" >&2
    exit 1
  fi
  test "$(git rev-parse HEAD)" = "$before"
}

# A manual run on a newer main must use the exact tagged tree.
test "$(bash "$guard" refs/heads/main v1.2.3)" = v1.2.3
test "$(git rev-parse HEAD)" = "$base"
test "$(bash "$guard" refs/tags/v1.2.3 '')" = v1.2.3
reject "version mismatch" refs/heads/main v1.2.9
reject "Missing tag" refs/heads/main v1.2.4
reject "Invalid tag" refs/heads/main 'v1.2.3~1'
reject "Unsupported ref" refs/heads/feature v1.2.3
git checkout -q --detach "$main"
reject "tag changed" refs/tags/v1.2.3 ''
test "$(bash "$guard" refs/heads/main '')" = v1.2.3
test "$(git rev-parse HEAD)" = "$base"

echo '{"version":"1.2.4"}' > src/manifest.json
git commit -qam unmerged
git tag v1.2.4
reject "not on main" refs/tags/v1.2.4 ''
git checkout -q --detach "$main"
reject "not on main" refs/heads/main v1.2.4
echo "Release source checks passed"
