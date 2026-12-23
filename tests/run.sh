#!/bin/sh
# Run the tests:  tests/run.sh              everything
#                 tests/run.sh backend      one side
#                 tests/run.sh frontend/notepad
# On macOS the whole run is blocked from writing to the project outside tests/.
set -eu
tests=$(cd "$(dirname "$0")" && pwd -P)
root=$(dirname "$tests")
what=${1:-}
case "$what" in
  "") pattern="$tests/{backend,frontend}/*.test.js" ;;
  backend|frontend) pattern="$tests/$what/*.test.js" ;;
  backend/*|frontend/*) pattern="$tests/${what%.test.js}.test.js" ;;
  *) echo "usage: tests/run.sh [backend|frontend|<side>/<file>]" >&2; exit 2 ;;
esac
set -- node --test --test-reporter=spec "$pattern"
if command -v sandbox-exec >/dev/null 2>&1; then
  PP_SANDBOXED=1 exec sandbox-exec -D ROOT="$root" -D TESTS="$tests" -p '(version 1)
    (allow default)
    (deny file-write* (subpath (param "ROOT")))
    (allow file-write* (subpath (param "TESTS")))' "$@"
fi
exec "$@"
