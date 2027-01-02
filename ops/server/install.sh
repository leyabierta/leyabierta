#!/usr/bin/env bash
# Install or update the root-owned half of the deployment. Run by hand as root
# from a checkout you have read: nothing on the server applies it by itself.
#
#   sudo ops/server/install.sh <pipeline-user>
#
# It does not start the timers nor touch any container (see DEPLOY.md).
set -euo pipefail

USER_NAME=${1:?usage: install.sh <pipeline-user>}
id "$USER_NAME" >/dev/null
[ "$(id -u)" -eq 0 ] || { echo "run as root" >&2; exit 1; }
HERE=$(dirname "$(readlink -f "$0")")

install -d -m 0755 /etc/leyabierta
install -m 0644 "$HERE/../../docker-compose.yml" /etc/leyabierta/docker-compose.yml
install -m 0755 "$HERE/leyabierta-deploy" "$HERE/leyabierta-docker" /usr/local/sbin/
install -m 0755 "$HERE/docker-shim" /usr/local/bin/docker
install -m 0644 "$HERE"/leyabierta-deploy@.service "$HERE"/*.timer /etc/systemd/system/

# The directory is root's, so the pipeline user can lock the file, not replace it.
# The pipeline lock is the pipeline user's, and has to exist before the first run
# so that a deploy after a reboot finds the same file.
cat > /etc/tmpfiles.d/leyabierta.conf <<EOF
d /run/leyabierta 0755 root root -
f /run/leyabierta/deploy.lock 0660 root $USER_NAME -
f /run/lock/leyabierta-pipeline.lock 0644 $USER_NAME root -
EOF
systemd-tmpfiles --create /etc/tmpfiles.d/leyabierta.conf

sudoers=$(mktemp)
trap 'rm -f "$sudoers"' EXIT
cat > "$sudoers" <<EOF
Defaults!/usr/local/sbin/leyabierta-docker env_keep += "LEYES_PUSH_TOKEN", !use_pty
$USER_NAME ALL=(root) NOPASSWD: /usr/local/sbin/leyabierta-docker
EOF
visudo -cqf "$sudoers"
install -m 0440 "$sudoers" /etc/sudoers.d/leyabierta-docker

systemctl daemon-reload
echo "installed; enable with: systemctl enable --now leyabierta-deploy-api.timer"
