#!/usr/bin/env bash
# CubeADE sandbox desktop bootstrap.
# Runs INSIDE a Debian/Ubuntu-ish CubeSandbox to expose a browser-viewable desktop:
#   Xvfb :1  <-  x11vnc (5900)  <-  websockify/noVNC (DESKTOP_PORT, default 6080)
# Idempotent: steps already running are skipped. Tolerant: individual failures are logged, not fatal.
set -u

DESKTOP_PORT="${DESKTOP_PORT:-6080}"
DISPLAY_NUM="${DESKTOP_DISPLAY_NUM:-1}"
VNC_PORT="${VNC_PORT:-5900}"
export DEBIAN_FRONTEND=noninteractive

log() { echo "[cubeade-desktop] $*"; }

have() { command -v "$1" >/dev/null 2>&1; }

# ---------- 1. install packages (best effort, never hang) ----------
need_pkgs=""
for p in Xvfb x11vnc websockify xterm; do
  if ! have "$p"; then
    case "$p" in
      Xvfb) need_pkgs="$need_pkgs xvfb" ;;
      x11vnc) need_pkgs="$need_pkgs x11vnc" ;;
      websockify) need_pkgs="$need_pkgs websockify" ;;
      xterm) need_pkgs="$need_pkgs xterm" ;;
    esac
  fi
done
if ! have xterm && ! have xfce4-terminal; then
  need_pkgs="$need_pkgs xfce4-terminal"
fi
if [ ! -d /usr/share/novnc ] && ! have novnc_proxy; then
  need_pkgs="$need_pkgs novnc"
fi

if [ -n "$need_pkgs" ]; then
  if have apt-get; then
    log "installing:$need_pkgs"
    timeout 150 apt-get update -qq >/dev/null 2>&1 || log "apt-get update failed (continuing)"
    # shellcheck disable=SC2086
    timeout 150 apt-get install -y -qq --no-install-recommends $need_pkgs >/dev/null 2>&1 || log "apt-get install failed for:$need_pkgs (continuing)"
  else
    log "apt-get not available; skipping package install (need:$need_pkgs)"
  fi
fi

# ---------- 2. Xvfb ----------
if pgrep -f "Xvfb :${DISPLAY_NUM}" >/dev/null 2>&1 || pgrep -x "Xvfb" >/dev/null 2>&1; then
  log "Xvfb already running on :${DISPLAY_NUM}"
elif have Xvfb; then
  log "starting Xvfb :${DISPLAY_NUM}"
  nohup Xvfb ":${DISPLAY_NUM}" -screen 0 1280x800x24 -nolisten tcp >/tmp/cubeade-xvfb.log 2>&1 &
  sleep 1
else
  log "Xvfb not installed; cannot start a display"
  exit 1
fi

export DISPLAY=":${DISPLAY_NUM}"

# ---------- 3. x11vnc ----------
if pgrep -f "x11vnc.*rfbport ${VNC_PORT}" >/dev/null 2>&1; then
  log "x11vnc already running on :${VNC_PORT}"
elif have x11vnc; then
  log "starting x11vnc on :${VNC_PORT}"
  nohup x11vnc -display ":${DISPLAY_NUM}" -forever -shared -rfbport "${VNC_PORT}" -nopw -quiet >/tmp/cubeade-x11vnc.log 2>&1 &
  sleep 1
else
  log "x11vnc not installed; browser desktop will not work"
  exit 1
fi

# ---------- 4. websockify / noVNC ----------
WEB_ROOT=""
if [ -d /usr/share/novnc ]; then
  WEB_ROOT="/usr/share/novnc"
fi

if pgrep -f "websockify.*${DESKTOP_PORT}" >/dev/null 2>&1; then
  log "websockify already running on :${DESKTOP_PORT}"
elif have websockify; then
  log "starting websockify on :${DESKTOP_PORT} (web root: ${WEB_ROOT:-none})"
  if [ -n "$WEB_ROOT" ]; then
    nohup websockify --web "$WEB_ROOT" "${DESKTOP_PORT}" "localhost:${VNC_PORT}" >/tmp/cubeade-websockify.log 2>&1 &
  else
    nohup websockify "${DESKTOP_PORT}" "localhost:${VNC_PORT}" >/tmp/cubeade-websockify.log 2>&1 &
  fi
  sleep 1
elif have novnc_proxy; then
  log "starting novnc_proxy on :${DESKTOP_PORT}"
  nohup novnc_proxy --vnc "localhost:${VNC_PORT}" --listen "${DESKTOP_PORT}" >/tmp/cubeade-websockify.log 2>&1 &
  sleep 1
else
  log "websockify/novnc_proxy not installed; browser desktop unavailable"
fi

# ---------- 5. a terminal so the desktop is not empty ----------
if have xfce4-terminal; then
  pgrep -f xfce4-terminal >/dev/null 2>&1 || (DISPLAY=":${DISPLAY_NUM}" nohup xfce4-terminal >/dev/null 2>&1 &)
elif have xterm; then
  pgrep -x xterm >/dev/null 2>&1 || (DISPLAY=":${DISPLAY_NUM}" nohup xterm -geometry 110x34+20+20 >/dev/null 2>&1 &)
fi

# ---------- 6. summary ----------
echo "----"
echo "Xvfb display :${DISPLAY_NUM}"
echo "VNC          : localhost:${VNC_PORT}"
if curl -fs -o /dev/null --max-time 3 "http://127.0.0.1:${DESKTOP_PORT}/" 2>/dev/null; then
  echo "noVNC        : http://127.0.0.1:${DESKTOP_PORT}/vnc.html?autoconnect=1&resize=scale  (OK)"
else
  echo "noVNC        : http://127.0.0.1:${DESKTOP_PORT}/  (not answering yet - check /tmp/cubeade-websockify.log)"
fi
exit 0
