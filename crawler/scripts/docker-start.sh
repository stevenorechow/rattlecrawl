#!/bin/sh
# Entry point of the Docker image: sets the extractor, starts a virtual
# display for the full browser unless that is turned off, then the server.
[ -f /etc/rattlecrawl.env ] && export $(cat /etc/rattlecrawl.env)
if [ "$RATTLECRAWL_FULL_BROWSER" != 0 ] && command -v Xvfb >/dev/null; then
  Xvfb :99 -screen 0 1366x1024x24 -nolisten tcp >/dev/null 2>&1 &
  # Wait up to 5 s for the display's socket.
  i=0
  while [ ! -S /tmp/.X11-unix/X99 ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done
  [ -S /tmp/.X11-unix/X99 ] && export DISPLAY=:99
fi
exec node dist/cli.js serve
