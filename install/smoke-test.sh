#!/usr/bin/env bash
# Prüft nach einer Installation ohne systemd (CI, Container): Trennung der Benutzer, Keeper, Server.
#   sudo bash install-server.sh --no-systemd --no-tailscale --source . && sudo bash smoke-test.sh
set -euo pipefail
NODE=/usr/local/lib/eddie-node/bin/node
[[ -x $NODE ]] || NODE=$(command -v node)
fail() { echo "FEHLER: $*" >&2; exit 1; }

install -d -o eddie-keeper -g eddie-sock -m 0750 /run/eddie-keeper
# Container erlauben keine Browser-Sandbox
runuser -u eddie-keeper -- env HOME=/var/lib/eddie-keeper EDDIE_BROWSER_NO_SANDBOX=1 \
  "$NODE" /opt/eddie/server/src/keeper/main.ts --socket /run/eddie-keeper/keeper.sock --data /var/lib/eddie-keeper --browser "$(command -v chromium)" &
KEEPER=$!
for _ in $(seq 50); do [[ -S /run/eddie-keeper/keeper.sock ]] && break; sleep 0.2; done
[[ -S /run/eddie-keeper/keeper.sock ]] || fail "Keeper startet nicht"

runuser -u eddie -- env HOME=/home/eddie EDDIE_HOME=/home/eddie/.eddie "$NODE" /opt/eddie/server/src/main.ts start &
SERVER=$!
trap 'kill $SERVER $KEEPER 2>/dev/null || true' EXIT
for _ in $(seq 50); do curl -fsS http://127.0.0.1:4517/health >/dev/null 2>&1 && break; sleep 0.2; done
curl -fsS http://127.0.0.1:4517/health >/dev/null || fail "Server antwortet nicht"

echo "== Trennung"
runuser -u eddie -- ls /var/lib/eddie-keeper >/dev/null 2>&1 && fail "eddie kann die Keeper-Daten lesen"
runuser -u eddie -- cat /var/lib/eddie-keeper/transport.pem >/dev/null 2>&1 && fail "eddie kann den Schlüssel lesen"
test -f /var/lib/eddie-keeper/transport.pem || fail "Keeper hat keinen Schlüssel angelegt"
runuser -u eddie -- test -w /opt/eddie/server/src/main.ts && fail "eddie kann das Programm ändern"
echo "ok"

echo "== eddie doctor"
OUT=$(runuser -u eddie -- eddie doctor || true)
echo "$OUT"
grep -q "Browser für Eddie gefunden" <<<"$OUT" || fail "Keeper nicht erreichbar oder kein Browser"

echo "== Koppeln"
runuser -u eddie -- eddie pair >/dev/null || fail "eddie pair"
echo "Alles in Ordnung"
