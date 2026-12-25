#!/bin/bash
base="/var/apps/gyroview-fnos/target/www"
path="${REQUEST_URI%%\?*}"
path="${path#*index.cgi}"
case "$path" in
  ""|"/") file="index.html"; mime="text/html; charset=utf-8" ;;
  "/player.js") file="player.js"; mime="application/javascript; charset=utf-8" ;;
  "/app.js") file="app.js"; mime="application/javascript; charset=utf-8" ;;
  *) printf 'Status: 404 Not Found\r\nContent-Type: text/plain\r\n\r\nNot found\n'; exit 0 ;;
esac
if [ ! -f "$base/$file" ]; then
  printf 'Status: 404 Not Found\r\nContent-Type: text/plain\r\n\r\nNot found\n'
  exit 0
fi
printf 'Content-Type: %s\r\nX-Content-Type-Options: nosniff\r\n\r\n' "$mime"
cat "$base/$file"
