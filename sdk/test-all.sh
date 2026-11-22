#!/usr/bin/env bash
# Runs every SDK's tests against target/release/librdnext.* (build it first: cargo build -p rdnext-capi --release)
set -u
cd "$(dirname "$0")"
rc=0
run() { echo "== $1"; shift; "$@" || { echo "FAILED"; rc=1; }; }
(cd node && [ -d node_modules ] || npm install --silent) ; run node   bash -c 'cd node && npm test --silent'
run python bash -c 'cd python && python3 -m unittest discover -s tests'
run php    bash -c 'cd php && php -d ffi.enable=1 tests/run.php'
command -v mvn >/dev/null && run java bash -c 'cd java && mvn -B -q test' || echo "== java: mvn not found, skipped"
exit $rc
