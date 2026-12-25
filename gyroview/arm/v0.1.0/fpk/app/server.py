#!/usr/bin/env python3
import json
import mimetypes
import os
import re
import socketserver
import urllib.parse
from http.server import BaseHTTPRequestHandler

APP = "gyroview-fnos"
PREFIX = "/app/" + APP
BASE = os.path.join(os.environ["TRIM_APPDEST"], "www")
SOCKET = os.path.join(os.environ["TRIM_APPDEST"], "app.sock")
PREVIEW_NAME = re.compile(r"LRV_(\d{8}_\d{6})_(?:01|11)_(\d+)(-[^.]+)?\.(?:lrv|insv)", re.I)
ORIGINAL_NAME = re.compile(r"VID_(\d{8}_\d{6})_(00|10)_(\d+)(-[^.]+)?\.insv", re.I)
ROOTS = [
    os.path.realpath(path)
    for name in ("TRIM_DATA_ACCESSIBLE_PATHS", "TRIM_DATA_SHARE_PATHS")
    for path in os.environ.get(name, "").split(":")
    if path and os.path.isdir(path)
]


def allowed(path):
    real = os.path.realpath(path)
    if not any(os.path.commonpath([real, root]) == root for root in ROOTS):
        raise PermissionError("outside authorized folders")
    return real


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def address_string(self):
        return "fnos-gateway"

    def send_json(self, status, value):
        data = json.dumps(value, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        if self.headers.get("X-Trim-Isadmin", "").lower() != "true":
            self.send_json(403, {"error": "请使用飞牛管理员账号打开应用"})
            return
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path
        if path.startswith(PREFIX):
            path = path[len(PREFIX):]
        try:
            if path in ("", "/"):
                return self.static("index.html")
            if path in ("/app.js", "/player.js", "/horizon-auto.js"):
                return self.static(path[1:])
            if path == "/api/roots":
                return self.send_json(200, {"roots": ROOTS})
            query = urllib.parse.parse_qs(parsed.query)
            target = allowed(query.get("path", [""])[0])
            if path == "/api/open":
                if not target.lower().endswith((".insv", ".lrv")) or not os.path.isfile(target):
                    return self.send_json(404, {"error": "视频文件不存在"})
                name = os.path.basename(target)
                is_preview = name.lower().endswith(".lrv") or bool(PREVIEW_NAME.fullmatch(name))
                match = re.fullmatch(r"(.*_)(00|10)(_\d+(?:-[^.]+)?\.insv)", name, re.IGNORECASE)
                other = None
                if match and not is_preview:
                    directions = ("10",) if match[2] == "00" else ("00",)
                    for direction in directions:
                        candidate = allowed(os.path.join(os.path.dirname(target), match[1] + direction + match[3]))
                        if os.path.isfile(candidate):
                            other = candidate
                            break
                # Associate camera previews only when timestamp and sequence both match.
                stem = re.fullmatch(r"(?:VID|LRV)_(\d{8}_\d{6})_(?:00|10|01|11)_(\d+)(?:-[^.]+)?\.(?:insv|lrv)", name, re.IGNORECASE)
                proxy = None
                if stem and target.lower().endswith(".insv") and not re.search(r"-([^.]+)\.insv$", name, re.I):
                    with os.scandir(os.path.dirname(target)) as siblings:
                        for entry in siblings:
                            m = re.fullmatch(r"LRV_(\d{8}_\d{6})_(?:01|11)_(\d+)\.lrv", entry.name, re.IGNORECASE)
                            if m and m[1] == stem[1] and m[2] == stem[2] and entry.is_file(follow_symlinks=False):
                                proxy = allowed(entry.path)
                                break
                # Group the two lens files of one recording into a single item.
                def group_key(filename):
                    preview = PREVIEW_NAME.fullmatch(filename)
                    if preview:
                        return ("capture_" + preview[1] + "_" + preview[2] + (preview[3] or "")).lower()
                    original = ORIGINAL_NAME.fullmatch(filename)
                    if original:
                        return ("capture_" + original[1] + "_" + original[3] + (original[4] or "")).lower()
                    m = re.fullmatch(r"(.*_)(00|10)(_\d+(?:-[^.]+)?\.insv)", filename, re.IGNORECASE)
                    return (m[1] + m[3]).lower() if m else filename.lower()
                groups = {}
                with os.scandir(os.path.dirname(target)) as directory:
                    for entry in directory:
                        if entry.is_file(follow_symlinks=False) and entry.name.lower().endswith((".insv", ".lrv")):
                            groups.setdefault(group_key(entry.name), []).append(entry.name)
                ordered = sorted(groups, key=lambda k: [int(x) if x.isdigit() else x for x in re.split(r"(\d+)", k.casefold())])
                index = ordered.index(group_key(name))
                def neighbor(offset):
                    i = index + offset
                    if not 0 <= i < len(ordered):
                        return None
                    names = sorted(groups[ordered[i]], key=lambda n: (n.lower().endswith(".lrv") or bool(PREVIEW_NAME.fullmatch(n)), not bool(re.search(r"_00_\d+(?:-[^.]+)?\.insv$", n, re.I)), n.lower()))
                    return allowed(os.path.join(os.path.dirname(target), names[0]))
                original = None
                if PREVIEW_NAME.fullmatch(name):
                    candidates = [n for n in groups[group_key(name)] if ORIGINAL_NAME.fullmatch(n)]
                    candidates.sort(key=str.casefold)
                    if candidates:
                        original = allowed(os.path.join(os.path.dirname(target), candidates[0]))
                return self.send_json(200, {"main": target, "second": other,
                    "previous": neighbor(-1), "next": neighbor(1), "proxy": proxy,
                    "original": original, "isPreview": is_preview})
            if path == "/api/list":
                entries = []
                with os.scandir(target) as directory:
                    for entry in directory:
                        if entry.is_symlink():
                            continue
                        if entry.is_dir(follow_symlinks=False):
                            entries.append({"name": entry.name, "path": entry.path, "dir": True})
                        elif entry.is_file(follow_symlinks=False) and entry.name.lower().endswith((".insv", ".lrv")):
                            entries.append({"name": entry.name, "path": entry.path, "dir": False})
                entries.sort(key=lambda item: (not item["dir"], item["name"].lower()))
                return self.send_json(200, {"entries": entries})
            if path == "/api/file" and target.lower().endswith((".insv", ".lrv")):
                return self.stream(target)
            self.send_json(404, {"error": "未找到"})
        except (OSError, ValueError, PermissionError) as error:
            self.send_json(403, {"error": str(error)})

    def static(self, name):
        with open(os.path.join(BASE, name), "rb") as source:
            data = source.read()
        self.send_response(200)
        self.send_header("Content-Type", mimetypes.guess_type(name)[0] or "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def stream(self, target):
        with open(target, "rb") as source:
            size = os.fstat(source.fileno()).st_size
            start, end = 0, size - 1
            header = self.headers.get("Range")
            if header:
                match = re.fullmatch(r"bytes=(\d*)-(\d*)", header.strip())
                if not match or (not match[1] and not match[2]) or size == 0:
                    self.send_response(416)
                    self.send_header("Content-Range", "bytes */" + str(size))
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                if match[1]:
                    start = int(match[1])
                    end = min(int(match[2]), end) if match[2] else end
                else:
                    start = max(0, size - int(match[2]))
                if start >= size or end < start:
                    self.send_response(416)
                    self.send_header("Content-Range", "bytes */" + str(size))
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
            self.send_response(206 if header else 200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Length", str(max(0, end - start + 1)))
            if header:
                self.send_header("Content-Range", "bytes %d-%d/%d" % (start, end, size))
            self.end_headers()
            if self.command == "HEAD":
                return
            source.seek(start)
            remaining = max(0, end - start + 1)
            while remaining:
                chunk = source.read(min(1024 * 1024, remaining))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remaining -= len(chunk)


class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True


if __name__ == "__main__":
    if os.path.exists(SOCKET):
        os.unlink(SOCKET)
    with Server(SOCKET, Handler) as server:
        os.chmod(SOCKET, 0o660)
        server.serve_forever()
