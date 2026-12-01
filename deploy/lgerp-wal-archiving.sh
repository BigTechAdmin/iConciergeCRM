#!/usr/bin/env bash
# =============================================================================
# lgerp-wal-archiving.sh: a one hour recovery point (the Market Leadership
# Requirements, ML-43; build 13e).
#
# The nightly backup alone can lose up to a day of work. With continuous
# archiving, PostgreSQL copies each completed write-ahead log segment to the
# backup store as soon as it fills, or after five minutes at most, so a restore
# can be taken to any minute since the last base backup.
#
# Run on the DATABASE SERVER, as root, by the person who looks after it. It
# changes the database's configuration, never its data. RUNBOOK.md section 7.4
# says what it does and how to restore with it.
#
#   lgerp-wal-archiving.sh enable      switch archiving on (needs a database
#                                      restart, which it asks before doing)
#   lgerp-wal-archiving.sh basebackup  take a base backup (weekly from cron)
#   lgerp-wal-archiving.sh status      what the database says about archiving
#   lgerp-wal-archiving.sh prune DAYS  remove base backups and segments older
#                                      than DAYS (default 35), keeping the
#                                      newest base backup whatever its age
#
# Settings (environment):
#   WAL_DIR     where segments go       (default /mnt/lgerp-backups/wal)
#   BASE_DIR    where base backups go   (default /mnt/lgerp-backups/base)
#   PGSERVICE   how to reach PostgreSQL as a superuser (default: sudo -u postgres)
# =============================================================================
set -euo pipefail
WAL_DIR="${WAL_DIR:-/mnt/lgerp-backups/wal}"
BASE_DIR="${BASE_DIR:-/mnt/lgerp-backups/base}"
PSQL=(sudo -u postgres psql -X -q -v ON_ERROR_STOP=1 -At)
say() { printf '%s\n' "$*"; }
die() { printf 'STOPPED: %s\n' "$*" >&2; exit 1; }

case "${1:-status}" in
  enable)
    mkdir -p "$WAL_DIR" "$BASE_DIR"
    chown postgres:postgres "$WAL_DIR" "$BASE_DIR"
    chmod 700 "$WAL_DIR" "$BASE_DIR"
    say "Archiving segments to $WAL_DIR (each copied once; an existing file is never overwritten)."
    "${PSQL[@]}" -c "ALTER SYSTEM SET wal_level = 'replica'"
    "${PSQL[@]}" -c "ALTER SYSTEM SET archive_mode = 'on'"
    "${PSQL[@]}" -c "ALTER SYSTEM SET archive_timeout = '5min'"
    "${PSQL[@]}" -c "ALTER SYSTEM SET archive_command = 'test ! -f $WAL_DIR/%f && cp %p $WAL_DIR/%f.tmp && mv $WAL_DIR/%f.tmp $WAL_DIR/%f'"
    say "archive_mode only takes effect when PostgreSQL restarts. The API will be unavailable for a few seconds."
    read -r -p "Restart PostgreSQL now? Type yes: " ok
    [ "$ok" = "yes" ] || { say "Not restarted. Restart PostgreSQL in a quiet moment, then run: $0 basebackup"; exit 0; }
    systemctl restart postgresql
    sleep 3
    "${PSQL[@]}" -c "SELECT pg_switch_wal()" >/dev/null
    say "Archiving is on. Now take the first base backup: $0 basebackup"
    ;;
  basebackup)
    stamp="$(date -u +%Y%m%dT%H%M%SZ)"
    dest="$BASE_DIR/$stamp"
    mkdir -p "$dest"; chown postgres:postgres "$dest"
    sudo -u postgres pg_basebackup -D "$dest" -Ft -z -X none -c fast -l "lgerp $stamp" || die "the base backup failed; nothing was removed."
    say "Base backup taken: $dest"
    ;;
  status)
    "${PSQL[@]}" -c "SELECT 'archive_mode='||current_setting('archive_mode')||' archive_timeout='||current_setting('archive_timeout')||' archived='||archived_count||' last='||COALESCE(last_archived_time::text,'never')||' failed='||failed_count||' last_failed='||COALESCE(last_failed_time::text,'never') FROM pg_stat_archiver"
    say "Newest base backup: $(ls -1 "$BASE_DIR" 2>/dev/null | tail -1 || echo none)"
    ;;
  prune)
    days="${2:-35}"
    newest="$(ls -1 "$BASE_DIR" 2>/dev/null | tail -1 || true)"
    [ -n "$newest" ] || die "there is no base backup, so nothing is pruned."
    find "$BASE_DIR" -mindepth 1 -maxdepth 1 -type d -mtime +"$days" ! -name "$newest" -exec rm -rf {} +
    oldest_kept="$(ls -1 "$BASE_DIR" | head -1)"
    find "$WAL_DIR" -type f -mtime +"$days" ! -newer "$BASE_DIR/$oldest_kept" -delete
    say "Pruned base backups and segments older than $days days; kept from $oldest_kept."
    ;;
  *) die "use enable, basebackup, status or prune." ;;
esac
