#!/usr/bin/env bash
# Real PostgreSQL checks without Docker or a Supabase account (PostgreSQL 15+ with pgTAP installed).
# Runs: every migration + all pgTAP files; the production upgrade path 0003 → latest with existing
# orders; and concurrent sessions (capacity, idempotency, stale revisions, super-admin demotion).
# Auth/PostgREST/Realtime are NOT covered here — use `npm run db:test` and `npm run test:integration`
# on a local or staging Supabase for those.
#
# It creates and drops databases named slo_realpg_*. Point it only at a disposable local server:
#   PGHOST=/tmp PGPORT=55432 PGUSER=postgres npm run test:db:realpg
set -euo pipefail
cd "$(dirname "$0")/../.."

case "${PGHOST:-/var/run/postgresql}" in
  /*|localhost|127.0.0.1|::1) ;;
  *) echo "REFUSED: PGHOST=${PGHOST} is not local. This script drops databases." >&2; exit 2 ;;
esac

P="psql -X -q -v ON_ERROR_STOP=1"
fail=0

fresh_db() {
  $P -d postgres -c "drop database if exists $1 with (force)" -c "create database $1" >/dev/null
  $P -d "$1" -f scripts/realpg/supabase-shim.sql >/dev/null 2>&1
  $P -d postgres -c "alter database $1 set search_path = \"\$user\", public, extensions" >/dev/null
  $P -d "$1" -c "create extension if not exists pgtap with schema extensions" >/dev/null
}

apply() { # db first last (1-based, inclusive)
  local n=0
  for f in $(ls supabase/migrations/*.sql | sort); do
    n=$((n + 1))
    if [ "$n" -lt "$2" ] || [ "$n" -gt "$3" ]; then continue; fi
    $P -d "$1" -f "$f" >/dev/null 2>&1 || { echo "FAIL applying $(basename "$f")"; return 1; }
  done
}

pgtap() { # db
  local total=0 bad=0
  for f in $(ls supabase/tests/database/*.sql | sort); do
    out=$(psql -X -q -At -d "$1" -f "$f" 2>&1 || true)
    plan=$(echo "$out" | grep -oE '^1\.\.[0-9]+' | head -1 | cut -d. -f3)
    ok=$(echo "$out" | grep -cE '^ok [0-9]+' || true)
    nok=$(echo "$out" | grep -cE '^not ok [0-9]+' || true)
    total=$((total + ok + nok)); bad=$((bad + nok))
    if [ "$nok" -gt 0 ] || [ "${plan:-x}" != "$((ok + nok))" ]; then
      bad=$((bad + 1)); echo "FAIL $(basename "$f") plan=${plan:-?} ok=$ok not_ok=$nok"
      echo "$out" | grep -E '^not ok|ERROR' -A2 | head -12
    else
      echo "PASS $(basename "$f") ($ok)"
    fi
  done
  echo "pgTAP on $1: $total assertions, $bad failures"
  [ "$bad" -eq 0 ]
}

count=$(ls supabase/migrations/*.sql | wc -l)
echo "== 1. All $count migrations + pgTAP ($(psql -X -At -d postgres -c 'show server_version'))"
fresh_db slo_realpg_full
apply slo_realpg_full 1 "$count"
pgtap slo_realpg_full || fail=1

echo "== 2. Upgrade path: production-like data on migrations 1–3, then the rest"
fresh_db slo_realpg_upgrade
apply slo_realpg_upgrade 1 3
$P -d slo_realpg_upgrade -f scripts/realpg/upgrade-seed-0003.sql >/dev/null
apply slo_realpg_upgrade 4 "$count"
up=$(psql -X -q -At -d slo_realpg_upgrade -f scripts/realpg/upgrade-check.sql 2>&1)
echo "$up"
echo "$up" | grep -q '^FAIL\|ERROR' && fail=1
pgtap slo_realpg_upgrade || fail=1

echo "== 3. Concurrent sessions"
node scripts/realpg/race-test.mjs slo_realpg_full || fail=1

exit $fail
