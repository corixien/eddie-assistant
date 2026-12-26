#!/usr/bin/env bash
# Richtet Eddie auf Debian 13 (oder Ubuntu 24.04+) ein. Mehrfach ausführbar.
#
#   sudo bash install-server.sh [--signal] [--no-tailscale] [--no-apt-rule] [--no-systemd]
#                               [--source <ordner>] [--ref <branch|tag>]
#
# Legt an:
#   Benutzer eddie          führt Eddie aus (ohne Root-Rechte)
#   Benutzer eddie-keeper   hält Tresor und Browser; eddie kann seine Dateien nicht lesen
#   /opt/eddie              Programm (gehört root, für eddie nur lesbar)
set -euo pipefail

REPO=https://github.com/corixien/eddie-assistant.git
REF=main
SOURCE=""
SYSTEMD=1
TAILSCALE=1
APT_RULE=1
SIGNAL=0
DIR=/opt/eddie

while [[ $# -gt 0 ]]; do
  case $1 in
    --source) SOURCE=$2; shift 2 ;;
    --ref) REF=$2; shift 2 ;;
    --no-systemd) SYSTEMD=0; shift ;;
    --no-tailscale) TAILSCALE=0; shift ;;
    --no-apt-rule) APT_RULE=0; shift ;;
    --signal) SIGNAL=1; shift ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "Unbekannte Option: $1" >&2; exit 2 ;;
  esac
done

[[ $EUID -eq 0 ]] || { echo "Bitte mit sudo ausführen." >&2; exit 1; }
command -v apt-get >/dev/null || { echo "Nur Debian und Ubuntu werden unterstützt." >&2; exit 1; }

say() { printf '\n== %s\n' "$*"; }

say "Pakete"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ca-certificates curl git xz-utils sudo procps >/dev/null
# Fernsteuerung des Bildschirms (wirkt nur, wenn der Rechner eine X11-Oberfläche hat)
apt-get install -y -qq --no-install-recommends imagemagick xdotool >/dev/null
. /etc/os-release
CHROMIUM=""
if [[ ${ID:-} == debian ]]; then
  apt-get install -y -qq chromium fonts-noto-color-emoji >/dev/null
  CHROMIUM=$(command -v chromium)
fi

say "Node 24"
NODE=$(command -v node || true)
if [[ -z $NODE ]] || (( $("$NODE" -p 'process.versions.node.split(".")[0]') < 24 )); then
  case $(uname -m) in
    x86_64) ARCH=x64 ;;
    aarch64) ARCH=arm64 ;;
    *) echo "Prozessor $(uname -m) wird nicht unterstützt." >&2; exit 1 ;;
  esac
  TMP=$(mktemp -d)
  BASE=https://nodejs.org/dist/latest-v24.x
  curl -fsSL "$BASE/SHASUMS256.txt" -o "$TMP/SHASUMS256.txt"
  FILE=$(grep -o "node-v24[0-9.]*-linux-$ARCH\.tar\.xz" "$TMP/SHASUMS256.txt" | head -1)
  curl -fsSL "$BASE/$FILE" -o "$TMP/$FILE"
  (cd "$TMP" && grep " $FILE\$" SHASUMS256.txt | sha256sum -c - >/dev/null)
  rm -rf /usr/local/lib/eddie-node && mkdir -p /usr/local/lib/eddie-node
  tar -xJf "$TMP/$FILE" -C /usr/local/lib/eddie-node --strip-components=1
  rm -rf "$TMP"
  NODE=/usr/local/lib/eddie-node/bin/node
  export PATH=/usr/local/lib/eddie-node/bin:$PATH
fi
NPM=$(dirname "$NODE")/npm
[[ -x $NPM ]] || NPM=$(command -v npm)
echo "Node $("$NODE" --version)"

say "Benutzer"
getent group eddie-sock >/dev/null || groupadd --system eddie-sock
id eddie >/dev/null 2>&1 || useradd --create-home --shell /bin/bash eddie
id eddie-keeper >/dev/null 2>&1 || useradd --system --home-dir /var/lib/eddie-keeper --shell /usr/sbin/nologin --gid eddie-sock eddie-keeper
usermod -aG eddie-sock eddie
install -d -o eddie-keeper -g eddie-sock -m 0700 /var/lib/eddie-keeper
chmod 0750 /home/eddie

say "Programm nach $DIR"
if [[ -n $SOURCE ]]; then
  rm -rf "$DIR" && mkdir -p "$DIR"
  (cd "$SOURCE" && tar -cf - --exclude=node_modules --exclude=.git package.json package-lock.json server shared desktop/package.json) | tar -xf - -C "$DIR"
elif [[ -d $DIR/.git ]]; then
  git -C "$DIR" fetch -q --depth 1 origin "$REF" && git -C "$DIR" checkout -q -f FETCH_HEAD
else
  git clone -q --depth 1 --branch "$REF" "$REPO" "$DIR"
fi
(cd "$DIR" && ELECTRON_SKIP_BINARY_DOWNLOAD=1 "$NPM" ci --omit=dev --workspace server --no-audit --no-fund --loglevel=error)
chown -R root:root "$DIR"
chmod -R go-w "$DIR"

if [[ -z $CHROMIUM ]]; then
  say "Chromium über Playwright (Ubuntu liefert es nur als Snap)"
  PLAYWRIGHT_BROWSERS_PATH=$DIR/browsers "$NODE" "$DIR/node_modules/playwright-core/cli.js" install --with-deps chromium
  CHROMIUM=$(find "$DIR/browsers" -type f \( -name chrome -o -name headless_shell \) | head -1)
  chmod -R go+rX "$DIR/browsers"
  # Ubuntu erlaubt die Browser-Sandbox nur mit einem AppArmor-Profil
  if [[ -d /etc/apparmor.d ]] && command -v apparmor_parser >/dev/null; then
    printf 'abi <abi/4.0>,\ninclude <tunables/global>\nprofile eddie-chromium %s/browsers/**/{chrome,headless_shell} flags=(unconfined) {\n  userns,\n}\n' "$DIR" >/etc/apparmor.d/eddie-chromium
    apparmor_parser -r /etc/apparmor.d/eddie-chromium || echo "AppArmor-Profil konnte nicht geladen werden"
  fi
fi

say "Claude-Programm"
CLAUDE=$(find "$DIR/node_modules/@anthropic-ai" -maxdepth 2 -type f -name claude | grep -m1 linux || true)
[[ -n $CLAUDE ]] && ln -sf "$CLAUDE" /usr/local/bin/claude

say "Einstellungen"
SETTINGS=/home/eddie/.eddie/settings.json
if [[ ! -f $SETTINGS ]]; then
  install -d -o eddie -g eddie -m 0700 /home/eddie/.eddie
  cat >"$SETTINGS" <<EOF
{
  "keeper": { "socket": "/run/eddie-keeper/keeper.sock" },
  "backup": { "dir": "/home/eddie/sicherung" }
}
EOF
  chown eddie:eddie "$SETTINGS" && chmod 0600 "$SETTINGS"
fi

say "Befehl eddie und eddie-update"
cat >/usr/local/bin/eddie <<EOF
#!/bin/sh
# Befehle laufen immer als Benutzer eddie
if [ "\$(id -un)" = eddie ]; then exec env EDDIE_HOME=/home/eddie/.eddie $NODE $DIR/server/src/main.ts "\$@"; fi
exec sudo -u eddie -H env EDDIE_HOME=/home/eddie/.eddie $NODE $DIR/server/src/main.ts "\$@"
EOF
cat >/usr/local/bin/eddie-update <<EOF
#!/bin/sh
set -e
[ "\$(id -u)" = 0 ] || exec sudo "\$0" "\$@"
curl -fsSL https://raw.githubusercontent.com/corixien/eddie-assistant/$REF/install/install-server.sh -o /tmp/eddie-install.sh
bash /tmp/eddie-install.sh --no-tailscale "\$@"
systemctl restart eddie-keeper eddie
EOF
chmod 0755 /usr/local/bin/eddie /usr/local/bin/eddie-update

if (( APT_RULE )); then
  say "Eddie darf nach Rückfrage Pakete aus den offiziellen Quellen installieren"
  # nur Paketnamen: keine Pfade und keine lokalen .deb-Dateien
  cat >/etc/sudoers.d/eddie-apt <<'EOF'
eddie ALL=(root) NOPASSWD: /usr/bin/apt-get ^update$
eddie ALL=(root) NOPASSWD: /usr/bin/apt-get ^install -y [a-z0-9][a-z0-9+.-]*( [a-z0-9][a-z0-9+.-]*)*$
EOF
  chmod 0440 /etc/sudoers.d/eddie-apt
  visudo -cf /etc/sudoers.d/eddie-apt >/dev/null || { rm /etc/sudoers.d/eddie-apt; echo "sudo ist zu alt für diese Regel, übersprungen."; }
else
  rm -f /etc/sudoers.d/eddie-apt
fi

# Prozesse dürfen nicht in den Speicher anderer Prozesse schauen
echo "kernel.yama.ptrace_scope = 1" >/etc/sysctl.d/90-eddie.conf
sysctl -q -p /etc/sysctl.d/90-eddie.conf 2>/dev/null || true

if (( SIGNAL )); then
  say "signal-cli"
  apt-get install -y -qq qrencode >/dev/null
  URL=$(curl -fsSL https://api.github.com/repos/AsamK/signal-cli/releases/latest | grep -o 'https://[^"]*Linux-native\.tar\.gz' | head -1)
  [[ -n $URL ]] || { echo "Kein passendes signal-cli gefunden." >&2; exit 1; }
  curl -fsSL "$URL" | tar -xzf - -C /usr/local/bin
  echo "Verknüpfen: sudo -u eddie -H signal-cli link -n Eddie   (den Link als QR-Code in Signal scannen, siehe docs/SERVER.md)"
fi

if (( SYSTEMD )); then
  say "Dienste"
  cat >/etc/systemd/system/eddie-keeper.service <<EOF
[Unit]
Description=Eddie Keeper (Tresor und Browser)

[Service]
User=eddie-keeper
Group=eddie-sock
RuntimeDirectory=eddie-keeper
RuntimeDirectoryMode=0750
Environment=HOME=/var/lib/eddie-keeper
ExecStart=$NODE $DIR/server/src/keeper/main.ts --socket /run/eddie-keeper/keeper.sock --data /var/lib/eddie-keeper --browser $CHROMIUM
Restart=always
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true
ProtectSystem=strict
ReadWritePaths=/var/lib/eddie-keeper

[Install]
WantedBy=multi-user.target
EOF
  cat >/etc/systemd/system/eddie.service <<EOF
[Unit]
Description=Eddie
After=network-online.target eddie-keeper.service
Wants=network-online.target eddie-keeper.service

[Service]
User=eddie
Group=eddie
SupplementaryGroups=eddie-sock
Environment=EDDIE_HOME=/home/eddie/.eddie
WorkingDirectory=$DIR
ExecStart=$NODE $DIR/server/src/main.ts start
Restart=always
RestartSec=5
PrivateTmp=true
# der X-Bildschirm für die Fernsteuerung, falls es einen gibt
BindReadOnlyPaths=-/tmp/.X11-unix

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable -q eddie-keeper eddie
  systemctl restart eddie-keeper eddie
fi

if (( TAILSCALE )) && ! command -v tailscale >/dev/null; then
  say "Tailscale (für den Zugriff von unterwegs)"
  curl -fsSL https://tailscale.com/install.sh | sh
fi

say "Fertig"
cat <<'EOF'
Noch zu tun (Anleitung: docs/SERVER.md):
  1. Claude anmelden:        sudo -u eddie -H claude        (dann /login)
  2. Unterwegs erreichbar:   sudo tailscale up && sudo tailscale funnel --bg 4517
                             und die angezeigte https-Adresse als publicUrl eintragen
  3. Prüfen:                 eddie doctor --claude
  4. Gerät koppeln:          eddie pair
EOF
