#!/usr/bin/env bash
# LGERP release script. Runs on lgerp-app01 as root (use sudo). Install once at
# /opt/lgerp/ops/release.sh (chmod 700) and commit it to the server's git repo.
#
#   sudo /opt/lgerp/ops/release.sh --status
#   sudo /opt/lgerp/ops/release.sh <bundle.tgz> <sha256-of-bundle>
#   sudo /opt/lgerp/ops/release.sh --rollback
#   sudo /opt/lgerp/ops/release.sh --backup-folder   (build 58: the API's backups folder)
#
# THE SAME SCRIPT SERVES THE TEST COPY (build 61, Changes for Claude v21). Installed at
# /opt/lgerp-test/ops/release.sh it works on /opt/lgerp-test by itself: the copy is the
# folder the script sits in, with its own image (lgerp-api-test), lock, log and backup.
# Settings that differ per server (the test web addresses) go in
# /opt/lgerp-test/ops/release.env, one `export NAME=value` per line, the same lines the
# older test wrapper carried. --status reports which copy it works on, so the PC never
# mistakes live for test again. See deploy/README.txt, "Test environment on the server".
#
# A bundle is made by Deploy-LGERP.ps1 and holds only the parts that changed:
#   manifest.json, apps/web/dist, apps/mobile/dist, apps/api, db/migrations
#
# Order, chosen so a failure leaves the system as it was:
#   1 checks  2 backup  3 migrations  4 API (build, recreate, verify, auto-undo)
#   5 staff / resident web apps (swap the dist folders)  6 record what was released
# Migrations only add to the database and are never undone.
set -Eeuo pipefail
umask 022
trap 'rc=$?; printf "%s  STOPPED: unexpected error (exit %s) at line %s: %s\n" "$(date +%H:%M:%S)" "$rc" "$LINENO" "$BASH_COMMAND" >&2' ERR

# Which copy: LGERP_ROOT when a wrapper sets it, otherwise the folder this script is in.
SELF="$(readlink -f "${BASH_SOURCE[0]}" 2>/dev/null || echo "$0")"
SELF_ROOT="$(cd "$(dirname "$SELF")/.." 2>/dev/null && pwd || true)"
if [ -z "${LGERP_ROOT:-}" ] && [ -n "$SELF_ROOT" ] && [ "$SELF_ROOT" != "/" ] && [ -d "$SELF_ROOT/lgerp" ]; then LGERP_ROOT="$SELF_ROOT"; fi
ROOT="${LGERP_ROOT:-/opt/lgerp}"
# The copy's own settings, when it keeps any (the test web addresses, for example).
# shellcheck disable=SC1091
[ -f "$ROOT/ops/release.env" ] && . "$ROOT/ops/release.env"
# A copy that is not live gets its own image, lock, log and backup by default, so a test
# release can never replace the live API image or wait on the live lock.
COPY=""
if [ "$ROOT" != "/opt/lgerp" ]; then
  COPY="$(basename "$ROOT" | sed 's/^lgerp-//')"; [ -n "$COPY" ] || COPY="copy"
  : "${LGERP_IMAGE:=lgerp-api-$COPY}"
  : "${LGERP_LOCK:=/var/lock/lgerp-$COPY-release.lock}"
  : "${LGERP_RELEASE_LOG:=/var/log/lgerp-$COPY-release.log}"
  : "${LGERP_BACKUP_SCRIPT:=/usr/local/sbin/lgerp-$COPY-backup.sh}"
  : "${LGERP_BACKUP_OK:=/mnt/lgerp-backups/$COPY/LAST_SUCCESS}"
  # Without its own addresses a copy is checked from inside its API container, and its
  # web sites are not called at all, rather than calling live's.
  : "${LGERP_READY_URL:=local}"
  : "${LGERP_STAFF_URL:=}"
  : "${LGERP_RESIDENT_URL:=}"
fi
APP="$ROOT/lgerp"
REL="$ROOT/releases"
STATE="$REL/state.json"
LOG="${LGERP_RELEASE_LOG:-/var/log/lgerp-release.log}"
BACKUP_SCRIPT="${LGERP_BACKUP_SCRIPT:-/usr/local/sbin/lgerp-backup.sh}"
BACKUP_OK="${LGERP_BACKUP_OK:-/mnt/lgerp-backups/LAST_SUCCESS}"
MIGRATE="${LGERP_MIGRATE_SCRIPT:-$ROOT/ops/run-migrations.sh}"
READY_URL="${LGERP_READY_URL:-https://staff.lgerp.bigtechnology.com.au/ready}"
STAFF_URL="${LGERP_STAFF_URL:-https://staff.lgerp.bigtechnology.com.au/}"
RESIDENT_URL="${LGERP_RESIDENT_URL:-https://lgerp.bigtechnology.com.au/}"
SETTLE_SECONDS="${LGERP_SETTLE_SECONDS:-75}"   # the API's maintenance jobs first run about a minute after start
IMAGE="${LGERP_IMAGE:-lgerp-api}"
TAG="${LGERP_TAG:-0.1}"

say()  { printf '%s  %s\n' "$(date +%H:%M:%S)" "$*"; }
warn() { printf '%s  WARNING: %s\n' "$(date +%H:%M:%S)" "$*"; }
die()  { printf '%s  STOPPED: %s\n' "$(date +%H:%M:%S)" "$*" >&2; exit 1; }
dc()   { ( cd "$ROOT" && docker compose "$@" ); }

# ---- build 63: the copy's own backup when it has no backup script -------------------
# A test copy set up before build 61 often has no /usr/local/sbin/lgerp-test-backup.sh
# (NIRC, 30 November 2026: "No such file or directory", so the release stopped). Live
# keeps its own script and is never given this. For a copy that is not live and has no
# script, the release takes the backup itself, through the copy's OWN containers, so it
# can only ever reach the databases that copy's API uses: first the API container
# (it carries pg_dump and the council database list), otherwise a postgres service in
# the copy's compose project. Each council database becomes one pg_dump file beside
# LAST_SUCCESS, checked by pg_restore --list, the newest fourteen kept. Connection
# strings never leave the container.
COUNCIL_LIST_JS='const r=process.env.TENANT_REGISTRY;let l=[];if(r){l=JSON.parse(r).map(t=>[String(t.code).toUpperCase(),t.connectionString]);}else if(process.env.DATABASE_URL_TEMPLATE&&process.env.DEFAULT_COUNCIL){const c=process.env.DEFAULT_COUNCIL;l=[[c.toUpperCase(),process.env.DATABASE_URL_TEMPLATE.replace("{council}",c.toLowerCase())]];}else if(process.env.DATABASE_URL){l=[[(process.env.DEFAULT_COUNCIL||"DB").toUpperCase(),process.env.DATABASE_URL]];}const i=process.env.LGERP_DUMP_INDEX;if(i===undefined){process.stdout.write(l.map(x=>x[0].replace(/[^A-Za-z0-9_-]/g,"_")).join("\n"));}else{process.stdout.write(l[Number(i)][1]);}'
copy_backup() {
  local dir keep=14 n=0 code i=0 f svc
  dir="$(dirname "$BACKUP_OK")/db"
  mkdir -p "$dir" && chmod 750 "$dir" || { warn "could not create $dir"; return 1; }
  local when; when=$(date +%Y%m%d-%H%M%S)
  # Read the list whole first: grep -q stops reading early, and under pipefail that can
  # make a running service look absent.
  local running; running=$(dc ps --services --status running 2>/dev/null) || running=""
  if printf '%s\n' "$running" | grep -x api >/dev/null; then
    local codes; codes=$(dc exec -T api node -e "$COUNCIL_LIST_JS" 2>/dev/null) || codes=""
    if [ -n "$codes" ]; then
      say "No backup script for this copy ($BACKUP_SCRIPT), so the release backs up the copy's own databases through its API container."
      for code in $codes; do
        f="$dir/lgerp-$COPY-$code-$when.dump"
        if ! dc exec -T -e LGERP_DUMP_INDEX="$i" api sh -c 'pg_dump -Fc --no-password -d "$(node -e "$1")"' sh "$COUNCIL_LIST_JS" > "$f.part" 2>/dev/null; then
          rm -f "$f.part"; warn "pg_dump of council $code failed."; return 1
        fi
        dc exec -T api pg_restore --list < "$f.part" >/dev/null 2>&1 || { rm -f "$f.part"; warn "the backup of council $code could not be read back."; return 1; }
        mv "$f.part" "$f"; chmod 600 "$f"; n=$((n + 1)); i=$((i + 1))
        say "  council $code: $(du -h "$f" | cut -f1) in $f"
      done
    fi
  fi
  if [ "$n" = 0 ]; then
    svc=""
    for cand in db postgres database; do
      if printf '%s\n' "$running" | grep -x "$cand" >/dev/null; then svc="$cand"; break; fi
    done
    [ -n "$svc" ] || { warn "this copy has no backup script, no running API container that can back up, and no running database service in $ROOT."; return 1; }
    say "No backup script for this copy ($BACKUP_SCRIPT), so the release backs up the copy's own database service ($svc)."
    local dbs; dbs=$(dc exec -T "$svc" sh -c 'psql -U "${POSTGRES_USER:-postgres}" -d postgres -Atc "SELECT datname FROM pg_database WHERE NOT datistemplate AND datname <> '"'"'postgres'"'"'"' 2>/dev/null) || { warn "could not list the databases in $svc."; return 1; }
    for code in $dbs; do
      f="$dir/lgerp-$COPY-$(printf '%s' "$code" | tr -c 'A-Za-z0-9_-' '_')-$when.dump"
      dc exec -T -e LGERP_DUMP_DB="$code" "$svc" sh -c 'pg_dump -Fc -U "${POSTGRES_USER:-postgres}" -d "$LGERP_DUMP_DB"' > "$f.part" 2>/dev/null || { rm -f "$f.part"; warn "pg_dump of $code failed."; return 1; }
      dc exec -T "$svc" pg_restore --list < "$f.part" >/dev/null 2>&1 || { rm -f "$f.part"; warn "the backup of $code could not be read back."; return 1; }
      mv "$f.part" "$f"; chmod 600 "$f"; n=$((n + 1))
      say "  database $code: $(du -h "$f" | cut -f1) in $f"
    done
  fi
  [ "$n" -gt 0 ] || { warn "no database was found to back up."; return 1; }
  ls -1t "$dir"/lgerp-"$COPY"-*.dump 2>/dev/null | tail -n +$(( keep * n + 1 )) | xargs -r rm -f
  touch "$BACKUP_OK"
}
take_backup() {
  if [ -x "$BACKUP_SCRIPT" ]; then "$BACKUP_SCRIPT"; return $?; fi
  if [ -n "$COPY" ]; then copy_backup; return $?; fi
  warn "the backup script $BACKUP_SCRIPT is missing or not executable."; return 1
}

# ---- status (clean JSON for the PC script; nothing else on stdout) ---------
if [ "${1:-}" = "--status" ]; then
  LGERP_STATUS_ROOT="$ROOT" LGERP_STATUS_IMAGE="$IMAGE" LGERP_STATUS_COPY="$COPY" python3 - "$STATE" "$APP/db/migrations" <<'PY'
import json, os, sys
state = {}
try:
    state = json.load(open(sys.argv[1]))
except Exception:
    pass
d = sys.argv[2]
files = sorted(f for f in os.listdir(d) if f.endswith('.sql')) if os.path.isdir(d) else []
print("LGERP-STATE-BEGIN")
print(json.dumps({"state": state, "migrations_count": len(files),
                  "migrations_newest": files[-1] if files else "", "release_script": 66,
                  "root": os.environ.get("LGERP_STATUS_ROOT", ""), "image": os.environ.get("LGERP_STATUS_IMAGE", ""),
                  "copy": os.environ.get("LGERP_STATUS_COPY", "") or "live"}))
print("LGERP-STATE-END")
PY
  exit 0
fi

[ "$(id -u)" -eq 0 ] || { echo "Run with sudo." >&2; exit 1; }
mkdir -p "$REL"
exec > >(tee -a "$LOG") 2>&1
exec 9>"${LGERP_LOCK:-/var/lock/lgerp-release.lock}"
flock -n 9 || die "another release is already running"

# ---- helpers ---------------------------------------------------------------
# Prints the build name; succeeds only if the API says ready and every council is ok.
# Build 64: a copy with no web address of its own is asked from inside its API
# container. Build 61 asked only http://127.0.0.1, which an API that listens on a set
# HOST, or that serves https because it has its own certificate, never answers: the
# NIRC test copy (1 December 2026) was reported "not ready" before the release while
# its container was answering pg_dump, and the release then undid a working API. It
# now tries the API's own HOST, 127.0.0.1 and localhost, over http and https, and keeps
# the answer (or each attempt's error) for diagnose_api.
READY_JS='const P=process.env.PORT||3000;const H=[...new Set([process.env.HOST,"127.0.0.1","localhost"].filter(h=>h&&h!=="0.0.0.0"&&h!=="::"))];const T=[];for(const h of H)for(const s of ["http","https"])T.push([s,h]);const E=[];(function next(i){if(i>=T.length){process.stderr.write(E.join("; "));process.exit(1);}const[s,h]=T[i];let r;try{r=require(s).get({host:h,port:P,path:"/ready",rejectUnauthorized:false,timeout:5000},res=>{let b="";res.on("data",d=>b+=d);res.on("end",()=>{process.stdout.write(b);process.exit(0);});});}catch(e){E.push(s+"://"+h+":"+P+" "+(e.code||e.message));return next(i+1);}r.on("timeout",()=>r.destroy(new Error("no answer in 5s")));r.on("error",e=>{E.push(s+"://"+h+":"+P+" "+(e.code||e.message));next(i+1);});})(0);'
# Build 65: a copy that is not live and whose ready address does not answer from the
# server is asked inside its own container instead. The NIRC test copy's release.env
# names staff-test.lgerp.bigtechnology.com.au (BTC's test address, from the
# release-test.env template), which the NIRC server cannot resolve: build 64 then
# reported a started, working test API as "not ready" and undid it. Live keeps its
# address check: there the web address answering is part of what a release proves.
ready_body() {
  local out
  if [ "$READY_URL" != "local" ]; then
    if out=$(curl -sS --max-time 8 "$READY_URL" 2>&1); then printf '%s' "$out"; return 0; fi
    [ -n "$COPY" ] || { printf '%s' "$out" >&2; return 1; }
  fi
  dc exec -T api node -e "$READY_JS"
}
# Says once, before the release, when the copy's ready address cannot be reached.
note_ready_url() {
  [ -n "$COPY" ] && [ "$READY_URL" != "local" ] || return 0
  curl -sS -o /dev/null --max-time 8 "$READY_URL" 2>/dev/null && return 0
  say "Note: LGERP_READY_URL ($READY_URL) does not answer from this server, so the $COPY API is checked inside its own container. To stop this note, put the $COPY copy's own address in $ROOT/ops/release.env, or take that line out."
}
ready_check() {
  local body
  body=$(ready_body 2>/dev/null) || return 1
  python3 - "$body" <<'PY'
import json, sys
try:
    j = json.loads(sys.argv[1])
except Exception:
    sys.exit(1)
print(j.get("build", ""))
ok = j.get("status") == "ready" and all(c.get("ok") for c in j.get("councils", []))
sys.exit(0 if ok else 1)
PY
}

# What the API said, in plain words, and the end of its log, so a stopped release
# shows why without anyone having to log on to the server. Connection strings in the
# log are masked.
diagnose_api() {
  local body
  body=$(ready_body 2>&1) || body="no answer: $body"
  printf '%s\n' "  ---- What the API answered at /ready ----"
  python3 - "$body" <<'PY' || true
import json, sys
raw = sys.argv[1]
try:
    j = json.loads(raw)
except Exception:
    print("  " + raw[:600]); sys.exit(0)
print("  status: %s   build: %s   environment: %s" % (j.get("status"), j.get("build"), j.get("environment", j.get("env", ""))))
for c in j.get("councils", []):
    print("  council %s: %s" % (c.get("council"), "database answers" if c.get("ok") else "DATABASE NOT ANSWERING"))
if not j.get("councils"):
    print("  no council is configured on this API (TENANT_REGISTRY, DATABASE_URL_TEMPLATE or DATABASE_URL)")
a = j.get("attachments") or {}
if a and a.get("ok") is False:
    print("  attachment store: not answering%s" % (" (this blocks readiness)" if a.get("blocksReadiness") else ""))
PY
  printf '%s\n' "  ---- The API container ----"
  dc ps api 2>&1 | sed 's/^/  /' | tail -3 || true
  printf '%s\n' "  ---- The last 40 lines of the API log ----"
  dc logs --no-color --tail=40 api 2>&1 | sed -E 's#(://[^:/@ ]+):[^@ ]+@#\1:****@#g; s/^/  /' || true
  printf '%s\n' "  ---- end ----"
}

wait_ready() {  # wait_ready <seconds>
  local end=$((SECONDS + $1)) b
  while [ "$SECONDS" -lt "$end" ]; do
    if b=$(ready_check 2>/dev/null); then echo "$b"; return 0; fi
    sleep 3
  done
  return 1
}

# The API must be ready AND must not log missing tables/functions during its first minute.
verify_api() {
  local b
  b=$(wait_ready 120) || { warn "the API did not become ready in 2 minutes"; diagnose_api; return 1; }
  say "API ready, build $b. Waiting ${SETTLE_SECONDS}s for its maintenance jobs to run..."
  sleep "$SETTLE_SECONDS"
  b=$(ready_check) || { warn "the API stopped being ready"; diagnose_api; return 1; }
  if dc logs --since "$((SETTLE_SECONDS + 60))s" api 2>&1 | grep -E 'relation ".*" does not exist|function .* does not exist|column ".*" does not exist'; then
    warn "the API log reports missing database objects (shown above)"
    return 1
  fi
  say "API verified, build $b."
  return 0
}

set_state() {  # set_state <python-expression-using-s> ; edits state.json
  python3 - "$STATE" "$1" <<'PY'
import json, sys
p, expr = sys.argv[1], sys.argv[2]
try:
    s = json.load(open(p))
except Exception:
    s = {}
exec(expr)
json.dump(s, open(p, 'w'), indent=1)
PY
}


# Build 58 (Changes v18): the API container needs a folder from the server for the
# backups made from Administration, Backups, or they are lost when the container is
# replaced (the red BACKUP_DIR warning). This makes sure the api service has
# BACKUP_DIR=/backups and the server folder mounted there, by writing
# docker-compose.override.yml beside the server's compose file (docker compose reads
# it automatically). An override file the council already has is never changed; the
# lines to add are printed instead. Safe to run every release.
# Build 64: a copy that is not live keeps its own folder. Build 58 to 63 gave every copy
# live's /mnt/lgerp-backups/manual, so the test API's Backups and Restore screens
# would have listed live's backup files beside its own.
if [ -n "$COPY" ]; then BACKUP_HOST_DIR="${LGERP_BACKUP_HOST_DIR:-/mnt/lgerp-backups/$COPY/manual}"; else BACKUP_HOST_DIR="${LGERP_BACKUP_HOST_DIR:-/mnt/lgerp-backups/manual}"; fi
# Build 66: a test copy may also READ live's backups, for Administration, Refresh Test
# from Live. Live's own backup folders are mounted into the test API read-only, at
# /live-backups/<name>, and LIVE_BACKUP_DIR tells the API where. Only folders that
# exist are mounted. Live never gets these lines, and the test API cannot write to them.
LIVE_BACKUP_HOST_DIRS="${LGERP_LIVE_BACKUP_DIRS:-/mnt/lgerp-backups/manual /mnt/lgerp-backups/db}"
backup_override() {   # prints the override this script writes for this copy
  local envs="" vols="" d name list=""
  if [ -n "$COPY" ]; then
    for d in $LIVE_BACKUP_HOST_DIRS; do
      [ -d "$d" ] || continue
      name=$(basename "$d"); [ "$name" = "db" ] && name="nightly"
      vols="$vols
      - $d:/live-backups/$name:ro"
      list="${list:+$list,}/live-backups/$name"
    done
    [ -n "$list" ] && envs="
      LIVE_BACKUP_DIR: $list"
  fi
  cat <<YML
# Written by release.sh (build 58, live backups read-only from build 66): the folder
# Administration, Backups writes to and restores from. It lives on the server, so
# backups survive the container being replaced.
services:
  api:
    environment:
      BACKUP_DIR: /backups$envs
    volumes:
      - $BACKUP_HOST_DIR:/backups$vols
YML
}
ensure_backup_mount() {
  local ov="$ROOT/docker-compose.override.yml" want
  want=$(backup_override)
  # An override this script wrote that differs from what this copy needs now (live's
  # folder on a test copy, or no read-only live backups yet) is written again. One the
  # council wrote is never touched.
  if [ -f "$ov" ] && head -n 1 "$ov" | grep '^# Written by release.sh' >/dev/null; then
    if [ "$(cat "$ov")" = "$want" ]; then
      say "Backups folder: the API keeps its backups in $BACKUP_HOST_DIR.$([ -n "$COPY" ] && grep -q LIVE_BACKUP_DIR "$ov" && printf ' It can read live'"'"'s backups for Refresh Test from Live.')"
      return 0
    fi
    rm -f "$ov"; say "Backups folder: the earlier setting is out of date, so it is set again."
  fi
  if dc config 2>/dev/null | grep -E '^\s*BACKUP_DIR:' >/dev/null; then
    say "Backups folder: the API already has BACKUP_DIR set."
    return 0
  fi
  mkdir -p "$BACKUP_HOST_DIR" && chmod 750 "$BACKUP_HOST_DIR" || { warn "could not create $BACKUP_HOST_DIR for the API's backups."; return 0; }
  if [ -e "$ov" ]; then
    warn "$ov already exists, so it was not changed. Add these lines to its api service, then run: docker compose up -d api
$(printf '%s\n' "$want" | sed -n '/^    environment:/,$p')"
    return 0
  fi
  printf '%s\n' "$want" > "$ov"
  if dc config >/dev/null 2>&1; then
    say "Backups folder: the API will keep its backups in $BACKUP_HOST_DIR on the server (docker-compose.override.yml).$(grep -q LIVE_BACKUP_DIR "$ov" && printf ' It can read live'"'"'s backups, read-only, for Refresh Test from Live.')"
  else
    rm -f "$ov"; warn "docker compose did not accept the backups folder setting, so it was taken out again. The API runs as before."
  fi
}

swap_dist() {  # swap_dist <staged dist> <app folder name>
  local src="$1" name="$2"
  local dest="$APP/apps/$name/dist" prev="$APP/apps/$name/dist.prev"
  rm -rf "$prev"
  [ -d "$dest" ] && mv "$dest" "$prev"
  mv "$src" "$dest"
  chmod -R a+rX "$dest"
}

swap_serve() {  # swap_serve <staged app folder> <app folder name>: build 46, serve.cjs travels with its build
  local src="$1" name="$2" f n=0
  for f in serve.cjs brand-source.cjs port-guard.cjs; do
    [ -f "$src/$f" ] || continue
    [ -f "$APP/apps/$name/$f" ] && cp -p "$APP/apps/$name/$f" "$APP/apps/$name/$f.prev"
    cp "$src/$f" "$APP/apps/$name/$f"; chmod a+r "$APP/apps/$name/$f"; n=$((n + 1))
  done
  [ "$n" = 0 ] || say "The $name web server (serve.cjs) was updated with the build."
}

check_sw() {  # the service worker must never cache /environment
  local f="$APP/apps/$1/dist/sw.js"
  if [ -f "$f" ]; then
    grep -q '/environment' "$f" || warn "$1/dist/sw.js does not list /environment as never cached. 'Environment unknown' can come back on repeat visits."
  fi
}

# ---- rollback --------------------------------------------------------------
if [ "${1:-}" = "--diagnose" ]; then   # build 64: what the API answers, and the end of its log
  if b=$(ready_check 2>/dev/null); then say "The API is ready, build $b."; else warn "the API is not reporting ready."; fi
  diagnose_api
  exit 0
fi

if [ "${1:-}" = "--backup" ]; then   # build 63: take the copy's backup on its own, to check it works
  take_backup || die "the backup failed."
  [ -n "$(find "$BACKUP_OK" -mmin -10 2>/dev/null)" ] || die "the backup did not record a new success."
  say "Backup done."
  exit 0
fi

if [ "${1:-}" = "--backup-folder" ]; then   # build 58: set up the backups folder on its own
  ensure_backup_mount
  dc up -d api
  exit 0
fi

if [ "${1:-}" = "--rollback" ]; then
  say "Rollback requested."
  comps=$(python3 - "$STATE" <<'PY'
import json, sys
try:
    print(" ".join(json.load(open(sys.argv[1])).get("last", {}).get("components", [])))
except Exception:
    print("")
PY
)
  [ -n "$comps" ] || die "no previous release is recorded, so there is nothing to undo."
  say "The last release changed: $comps. Undoing those. (Database migrations are never undone.)"
  for c in $comps; do
    case "$c" in
      api)
        docker image inspect "$IMAGE:previous" >/dev/null 2>&1 || die "no previous API image is kept."
        docker tag "$IMAGE:previous" "$IMAGE:$TAG"
        if [ -d "$APP/apps/api.prev" ]; then rm -rf "$APP/apps/api.bad"; mv "$APP/apps/api" "$APP/apps/api.bad"; mv "$APP/apps/api.prev" "$APP/apps/api"; fi
        dc up -d --force-recreate api
        wait_ready 120 >/dev/null || die "the API did not come back after the rollback. Check: docker compose logs --tail=60 api"
        say "API rolled back."
        set_state "s['api']=''"
        ;;
      web|mobile)
        folder=web; svc=staff
        [ "$c" = mobile ] && { folder=mobile; svc=resident; }
        [ -d "$APP/apps/$folder/dist.prev" ] || die "no previous $c build is kept."
        rm -rf "$APP/apps/$folder/dist.bad"
        mv "$APP/apps/$folder/dist" "$APP/apps/$folder/dist.bad"
        mv "$APP/apps/$folder/dist.prev" "$APP/apps/$folder/dist"
        dc restart "$svc"
        say "$c app rolled back."
        set_state "s['$c']=''"
        ;;
    esac
  done
  set_state "s.pop('last',None)"
  printf '%s rollback of: %s\n' "$(date '+%F %T')" "$comps" >> "$REL/history.log"
  say "Rollback finished. Sign-in check: open the staff site and sign in once."
  exit 0
fi

# ---- release ---------------------------------------------------------------
bundle="${1:-}"; want="${2:-}"
[ -n "$bundle" ] && [ -n "$want" ] || die "usage: release.sh <bundle.tgz> <sha256> | --status | --rollback"
[ -f "$bundle" ] || die "bundle not found: $bundle"
got=$(sha256sum "$bundle" | cut -d' ' -f1)
[ "$got" = "$want" ] || die "the bundle was damaged in transfer (checksum differs). Send it again."

say "=== LGERP release ==="
[ -d "$APP/apps" ] || die "$APP/apps not found."
free_kb=$(df --output=avail -k "$ROOT" | tail -1 | tr -d ' ')
[ "$free_kb" -gt 1500000 ] || die "less than 1.5 GB free on the server disk."

stamp=$(date +%Y%m%d-%H%M%S)
stage="$REL/stage-$stamp"
rm -rf "$stage"; mkdir -p "$stage"
tar -xzf "$bundle" -C "$stage" --no-same-owner --no-same-permissions
[ -f "$stage/manifest.json" ] || die "the bundle has no manifest.json."

has_web=0;  [ -d "$stage/apps/web/dist" ]    && has_web=1
has_mob=0;  [ -d "$stage/apps/mobile/dist" ] && has_mob=1
has_api=0;  [ -d "$stage/apps/api" ]         && has_api=1
has_mig=0;  [ -d "$stage/db/migrations" ]    && has_mig=1
[ $((has_web + has_mob + has_api + has_mig)) -gt 0 ] || die "the bundle contains nothing to deploy."
say "Bundle contains: web=$has_web resident=$has_mob api=$has_api migrations=$has_mig"

WHICH="Live"; [ -n "$COPY" ] && WHICH="The $COPY copy's"
note_ready_url
before=$(ready_check 2>/dev/null) && say "$WHICH API is healthy before the release, build $before." \
  || { warn "$(printf '%s' "$WHICH" | tr 'L' 'l') API is not reporting ready before the release."; printf '  %s\n' "$(ready_body 2>&1 | head -c 400 || true)"; }

# 1. never ship a service worker that caches /environment
if [ "$has_web" = 1 ] && ! grep -q '/environment' "$stage/apps/web/dist/sw.js" 2>/dev/null; then
  warn "the new staff build's sw.js does not exclude /environment from its cache."
fi

# Build 63: everything the release will need, checked before anything is done, so a
# copy that lacks a piece says so now rather than after its backup.
if [ "$has_mig" = 1 ] || [ "$has_api" = 1 ]; then
  [ -x "$MIGRATE" ] || die "the migration script $MIGRATE is missing or not executable on this server, so nothing was changed. It runs this copy's database migrations (live has its own at /opt/lgerp/ops/run-migrations.sh; the test copy needs one that points at the TEST database only), or set LGERP_MIGRATE_SCRIPT in $ROOT/ops/release.env."
fi

# 2. backup (only needed when the database or API changes)
if [ "$has_mig" = 1 ] || [ "$has_api" = 1 ]; then
  say "Taking a database backup..."
  take_backup || die "the backup failed, so nothing was changed."
  [ -n "$(find "$BACKUP_OK" -mmin -10 2>/dev/null)" ] || die "the backup did not record a new success, so nothing was changed."
  say "Backup done."
fi

# 3. migrations (also run whenever the API changes; applied files are skipped)
if [ "$has_mig" = 1 ] || [ "$has_api" = 1 ]; then
  if [ "$has_mig" = 1 ]; then
    conflicts=0
    for f in "$stage"/db/migrations/*; do
      b=$(basename "$f"); t="$APP/db/migrations/$b"
      if [ -e "$t" ] && ! cmp -s "$f" "$t"; then
        echo "  CHANGED since it was released: $b"; conflicts=1
      fi
    done
    [ "$conflicts" = 0 ] || die "a migration that is already on the server has been edited (listed above). Edited migrations must become new files. Nothing was changed."
    mkdir -p "$APP/db/migrations"
    added=0
    for f in "$stage"/db/migrations/*; do
      b=$(basename "$f"); t="$APP/db/migrations/$b"
      if [ ! -e "$t" ]; then cp "$f" "$t"; chmod 644 "$t"; added=$((added + 1)); fi
    done
    say "$added new migration file(s) copied."
  fi
  say "Running migrations..."
  if ! out=$("$MIGRATE" 2>&1); then
    printf '%s\n' "$out" | grep -vE '^\s*$|NOTICE|^skip' | tail -30
    die "a migration failed. The API and web apps were NOT changed. The backup taken a moment ago is in /mnt/lgerp-backups/db."
  fi
  printf '%s\n' "$out" | grep -E '^apply|rror|mismatch' || true
  printf '%s\n' "$out" | grep '^Done\.' >/dev/null || die "the migration run did not finish with 'Done.'. Nothing else was changed."
  applied=$(printf '%s\n' "$out" | grep -c '^apply' || true)
  say "Migrations finished: $applied applied."
fi

# 4. API
api_done=0
if [ "$has_api" = 1 ]; then
  say "Building the API image (a few minutes)..."
  # Tag the running image under a temporary name BEFORE building: once the build
  # takes over the :$TAG name, Docker may discard the old image.
  had_image=0
  if docker image inspect "$IMAGE:$TAG" >/dev/null 2>&1; then
    docker tag "$IMAGE:$TAG" "$IMAGE:pre-release"; had_image=1
  fi
  docker build -t "$IMAGE:$TAG" "$stage/apps/api" 2>&1 | tail -n 12 \
    || die "the API build failed. The running API was not touched."
  # the build worked, so the old image becomes the fallback ("previous")
  if [ "$had_image" = 1 ]; then
    docker tag "$IMAGE:pre-release" "$IMAGE:previous"
    docker rmi "$IMAGE:pre-release" >/dev/null 2>&1 || true
  fi
  # keep the old source beside the new one, so a rollback can restore both
  rm -rf "$APP/apps/api.prev"
  [ -d "$APP/apps/api" ] && mv "$APP/apps/api" "$APP/apps/api.prev"
  cp -a "$stage/apps/api" "$APP/apps/api"
  ensure_backup_mount
  say "Recreating the API..."
  dc up -d --force-recreate api
  if verify_api; then
    api_done=1
  else
    warn "the new API failed its checks. Putting the previous one back."
    if [ "$had_image" = 1 ]; then
      docker tag "$IMAGE:previous" "$IMAGE:$TAG"
      rm -rf "$APP/apps/api.bad"; mv "$APP/apps/api" "$APP/apps/api.bad"
      [ -d "$APP/apps/api.prev" ] && mv "$APP/apps/api.prev" "$APP/apps/api"
      dc up -d --force-recreate api
      if wait_ready 120 >/dev/null; then say "The previous API is running again."; else warn "the previous API did not come back."; diagnose_api; fi
    fi
    die "release stopped at the API. Web apps were not changed. Database changes stay (they only add). Logs: docker compose logs --tail=80 api"
  fi
fi

# 5. web apps
web_done=0; mob_done=0
if [ "$has_web" = 1 ]; then
  swap_dist "$stage/apps/web/dist" web
  swap_serve "$stage/apps/web" web
  dc restart staff
  check_sw web
  web_done=1; say "Staff app replaced and restarted (the old build is kept as dist.prev)."
fi
if [ "$has_mob" = 1 ]; then
  swap_dist "$stage/apps/mobile/dist" mobile
  swap_serve "$stage/apps/mobile" mobile
  dc restart resident
  check_sw mobile
  mob_done=1; say "Resident app replaced and restarted (the old build is kept as dist.prev)."
fi
if [ "$web_done" = 1 ] || [ "$mob_done" = 1 ]; then
  sleep 5
  [ "$web_done" = 0 ] || [ -z "$STAFF_URL" ] || curl -fsS -o /dev/null --max-time 10 "$STAFF_URL" || warn "the staff site did not answer. Check docker compose logs staff."
  [ "$mob_done" = 0 ] || [ -z "$RESIDENT_URL" ] || curl -fsS -o /dev/null --max-time 10 "$RESIDENT_URL" || warn "the resident site did not answer. Check docker compose logs resident."
fi

# 6. record
comps=""
[ "$api_done" = 1 ] && comps="$comps api"
[ "$web_done" = 1 ] && comps="$comps web"
[ "$mob_done" = 1 ] && comps="$comps mobile"
python3 - "$STATE" "$stage/manifest.json" "$has_mig" "$comps" <<'PY'
import json, sys, time
p, mpath, has_mig, comps = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4].split()
m = json.load(open(mpath))
try:
    s = json.load(open(p))
except Exception:
    s = {}
for c in comps:
    if m.get(c):
        s[c] = m[c]
if has_mig == "1" and m.get("migrations"):
    s["migrations"] = m["migrations"]
s["last"] = {"stamp": time.strftime("%Y-%m-%d %H:%M:%S"), "components": comps,
             "note": str(m.get("note", ""))[:200], "by": str(m.get("by", ""))[:60]}
json.dump(s, open(p, "w"), indent=1)
PY
printf '%s released:%s migrations=%s note="%s"\n' "$(date '+%F %T')" "${comps:- (none)}" "$has_mig" \
  "$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1])).get("note",""))' "$stage/manifest.json")" >> "$REL/history.log"
rm -rf "$stage" "$bundle"
find "$REL" -maxdepth 1 -name 'stage-*' -mtime +7 -exec rm -rf {} + 2>/dev/null || true

say "=== Release finished ==="
say "Next: open the staff site, press Ctrl+F5 once, and sign in ONCE. If anything looks wrong:  sudo $ROOT/ops/release.sh --rollback"
