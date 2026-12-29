#!/usr/bin/env bash
# Gate 11 helper: starts a throwaway sshd for the live SSH transport E2E and
# prints EXACTLY three lines on stdout (verify-all.sh evals them):
#   HEMA_SSH_PORT=<port>
#   HEMA_SSH_KEY=<client private key path>
#   HEMA_SSH_PIDFILE=<sshd pid file path>
# Nothing else may go to stdout; all diagnostics go to stderr.
#
# It never touches /etc/ssh or $HOME/.ssh: keys, config and logs live in a
# fresh temp dir per run (idempotent across runs). The caller stops sshd via
# the printed pid file.
set -euo pipefail

DIR="${TMPDIR:-/tmp}/hematui-sshd-$$"
LOG="$DIR/sshd.log"
USER_NAME="${USER:-$(id -un)}"
CLEAN_EXIT=0

rm -rf "$DIR"
mkdir -p "$DIR"

# Run a privileged command: directly as root, via non-interactive sudo otherwise.
run_root() {
    if [ "$(id -u)" -eq 0 ]; then
        "$@"
    else
        sudo -n "$@"
    fi
}

die() {
    echo "ci-sshd: $*" >&2
    if [ -f "$LOG" ]; then
        echo "---- tail of $LOG ----" >&2
        tail -n 40 "$LOG" >&2 || true
    fi
    exit 1
}

# Stop a half-started sshd if we bail out before reporting success.
cleanup() {
    if [ "$CLEAN_EXIT" != 1 ] && [ -f "$DIR/sshd.pid" ]; then
        kill "$(cat "$DIR/sshd.pid")" 2>/dev/null || true
    fi
}
trap cleanup EXIT

# Locate sshd by absolute path (plain users often lack /usr/sbin in PATH).
SSHD_BIN="$(command -v sshd 2>/dev/null || true)"
if [ -z "$SSHD_BIN" ] && [ -x /usr/sbin/sshd ]; then
    SSHD_BIN=/usr/sbin/sshd
fi
if [ -z "$SSHD_BIN" ]; then
    die "sshd not found (install openssh-server)"
fi
command -v ssh-keygen >/dev/null 2>&1 || die "ssh-keygen not found"

# Ubuntu's sshd refuses logins for shadow-locked accounts even with valid
# pubkey auth ("User not allowed because account is locked"). If the account
# is locked/unusable, set its password field to '*' (unusable password but NOT
# locked). Skipped when the account already has a usable status.
ensure_account_unlocked() {
    local status field
    # Prefer the shadow entry: OpenSSH (Ubuntu) refuses only password fields
    # starting with '!' (locked); '*' or a real hash allows pubkey auth.
    # `passwd -S` misreports '*' as locked, so it is only the fallback when
    # the shadow entry cannot be read.
    field="$(run_root awk -F: -v u="$USER_NAME" '$1 == u { print substr($2, 1, 1) }' /etc/shadow 2>/dev/null || true)"
    if [ -n "$field" ]; then
        if [ "$field" = "!" ]; then
            run_root usermod -p '*' "$USER_NAME" || die "account '$USER_NAME' is locked and usermod could not unlock it"
        fi
        return
    fi
    status="$(passwd -S "$USER_NAME" 2>/dev/null | awk '{print $2}')" || status=""
    if [ "$status" = "L" ] || [ "$status" = "NP" ]; then
        run_root usermod -p '*' "$USER_NAME" || die "account '$USER_NAME' is locked and usermod could not unlock it"
    fi
}
ensure_account_unlocked

# sshd needs the privilege-separation directory (Debian/Ubuntu ships it only
# once openssh-server has been configured).
if [ ! -d /run/sshd ]; then
    run_root mkdir -p /run/sshd 2>/dev/null || true
fi

ssh-keygen -q -t ed25519 -N '' -f "$DIR/host_key" || die "ssh-keygen (host key) failed"
ssh-keygen -q -t ed25519 -N '' -f "$DIR/client_key" || die "ssh-keygen (client key) failed"
cp "$DIR/client_key.pub" "$DIR/authorized_keys"

# Pick a free high port by probing with bash's /dev/tcp (no nc dependency).
port_busy() {
    (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null
}
PORT=""
for _ in 1 2 3 4 5; do
    candidate=$(( (RANDOM % 20000) + 20000 ))
    if ! port_busy "$candidate"; then
        PORT="$candidate"
        break
    fi
done
[ -n "$PORT" ] || die "could not find a free high port"

cat > "$DIR/sshd_config" <<EOF
Port $PORT
ListenAddress 127.0.0.1
HostKey $DIR/host_key
PidFile $DIR/sshd.pid
AuthorizedKeysFile $DIR/authorized_keys
PubkeyAuthentication yes
PasswordAuthentication no
KbdInteractiveAuthentication no
StrictModes no
AllowUsers $USER_NAME
UsePAM no
LogLevel VERBOSE
EOF

"$SSHD_BIN" -f "$DIR/sshd_config" -E "$LOG" || die "sshd failed to start"

# Wait until the port accepts TCP: <= 50 tries x 0.2 s.
up=0
for _ in $(seq 1 50); do
    if port_busy "$PORT"; then
        up=1
        break
    fi
    sleep 0.2
done
[ "$up" = 1 ] || die "sshd did not accept TCP connections on 127.0.0.1:$PORT"

CLEAN_EXIT=1
echo "HEMA_SSH_PORT=$PORT"
echo "HEMA_SSH_KEY=$DIR/client_key"
echo "HEMA_SSH_PIDFILE=$DIR/sshd.pid"
