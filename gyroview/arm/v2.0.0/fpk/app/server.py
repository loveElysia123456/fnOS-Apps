#!/usr/bin/env python3
import json
import gzip
import io
import sys
from array import array
import hashlib
import time
import threading
from collections import OrderedDict
import mimetypes
import os
import re
import socketserver
import urllib.parse
from http.server import BaseHTTPRequestHandler

APP = "gyroview-arm"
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


cache = OrderedDict()
cache_lock = threading.Lock()
workers = threading.BoundedSemaphore(2)
MIB = 1024 * 1024


def box_headers(source, start, stop):
    """Read only the headers of a bounded MP4 container."""
    pos = start
    for _ in range(256):
        if pos == stop:
            return
        source.seek(pos)
        data = source.read(min(16, stop-pos))
        if len(data) < 8:
            break
        header = 8
        size = int.from_bytes(data[:4], 'big')
        if size == 1:
            header = 16
            size = int.from_bytes(data[8:16], 'big')
        elif not size:
            size = stop-pos
        if size < header or size > stop-pos:
            break
        yield data[4:8], pos, pos+header, pos+size
        pos += size
    raise ValueError("子索引边界不完整")


def playback_holes(source, start, stop):
    """Omit unplayed track payloads from the virtual moov, never from /file.
    A same-size free box keeps all offsets and the A/V track IDs intact.
    An unfamiliar box structure falls back to the unmodified index.
    """
    holes, video = [], False
    try:
        for kind, offset, body, end in box_headers(source, start, stop):
            if kind != b'trak':
                continue
            media = [(s,e) for k,_,s,e in box_headers(source, body, end) if k == b'mdia']
            if len(media) != 1:
                return []
            handlers = [(s,e) for k,_,s,e in box_headers(source,*media[0]) if k == b'hdlr']
            if len(handlers) != 1 or handlers[0][1]-handlers[0][0] < 12:
                return []
            source.seek(handlers[0][0]+8)
            handler = source.read(4)
            if len(handler) != 4:
                return []
            if handler == b'vide':
                video = True
            elif handler != b'soun' and end-offset > 4096:
                holes.append((offset, end))
    except ValueError:
        return []
    return holes if video else []


def index_tables(source, start, stop, omitted):
    """Locate only MP4 structures understood by the player. Never change /file."""
    widths = {b'stsz': 4, b'co64': 8, b'stco': 4, b'stsc': 12,
              b'stss': 4, b'stts': 8, b'ctts': 8}
    children = {b'moov': b'trak', b'trak': b'mdia', b'mdia': b'minf', b'minf': b'stbl'}
    free, fields, stats = [], [], {}
    skipped = {a for a, b in omitted}
    def walk(parent, left, right):
        for name, offset, body, end in box_headers(source, left, right):
            if offset in skipped:
                continue
            if name == children.get(parent):
                try:
                    walk(name, body, end)
                except ValueError:
                    pass
                continue
            if end-offset < 4096:
                continue
            label = name.decode('ascii','replace') if name.isalnum() else 'misc'
            stats[label] = stats.get(label, 0) + end-offset
            if name in (b'free',b'skip') or (name==b'udta' and parent in (b'moov',b'trak')):
                free.append((offset,end))
                continue
            if parent != b'stbl' or name not in widths:
                continue
            prefix = 12 if name == b'stsz' else 8
            source.seek(body)
            info = source.read(prefix)
            if len(info) != prefix:
                continue
            count = int.from_bytes(info[-4:], 'big')
            if name == b'stsz' and any(info[4:8]):
                count = 0
            width = widths[name]
            first = body+prefix
            last = first + width*count
            if last > end:
                continue
            if end-last >= 4096:
                # Payload beyond the number of valid rows is unused reserved space.
                fields.append((last,end,0,False))
            if last-first >= 4096:
                fields.append((first,last,width,name in (b'stco',b'co64')))
    try:
        walk(b'moov', start, stop)
    except ValueError:
        return [], [], {}
    if len(free)+len(fields)>128:
        return [], [], {}
    return free, fields, stats


def column_blocks(source, first, last, width, delta):
    """Byte planes compress repeated high bytes. Restart deltas every 32768 rows."""
    source.seek(first)
    while first < last:
        n = min(32768*width,last-first)
        raw = source.read(n)
        if len(raw) != n:
            raise ValueError("表格读取不完整")
        if delta:
            items = array('Q' if width==8 else 'I',raw)
            if sys.byteorder=='little':
                items.byteswap()
            mask = (1 << (8*width))-1
            prev = 0
            for i,x in enumerate(items):
                items[i]=(x-prev)&mask
                prev=x
            if sys.byteorder=='little':
                items.byteswap()
            raw = items.tobytes()
        for j in range(width):
            yield raw[j::width]
        first += n


def page_plan(source, start, stop):
    """Page only 1:1 sample/chunk tables. Other track layouts stay lossless inline."""
    tracks=[]
    def child(bounds, name):
        result=[(s,e) for typ,_,s,e in box_headers(source,*bounds) if typ==name]
        if len(result)!=1:
            raise ValueError('missing or duplicate box')
        return result[0]
    def read(bounds,n):
        if bounds[1]-bounds[0]<n:
            raise ValueError('truncated header')
        source.seek(bounds[0])
        buf=source.read(n)
        if len(buf)!=n:
            raise ValueError('short read')
        return buf
    def number(data):
        return int.from_bytes(data,'big')
    try:
        for typ,_,begin,end in box_headers(source,start,stop):
            if typ!=b'trak':
                continue
            track=(begin,end)
            media=child(track,b'mdia')
            if read(child(media,b'hdlr'),12)[8:] not in (b'vide',b'soun'):
                continue
            tkhd=read(child(track,b'tkhd'),24)
            if tkhd[0]>1:
                continue
            ident=number(tkhd[20:24] if tkhd[0] else tkhd[12:16])
            table=child(child(media,b'minf'),b'stbl')
            sizes=child(table,b'stsz')
            sz=read(sizes,12)
            count=number(sz[8:])
            if count<4096 or number(sz[4:8])!=0 or count*4>sizes[1]-sizes[0]-12:
                continue
            offsets=[(s,e,8 if k==b'co64' else 4) for k,_,s,e in box_headers(source,*table)
                     if k in (b'co64',b'stco')]
            if len(offsets)!=1:
                continue
            a,b,width=offsets[0]
            if number(read((a,b),8)[4:])!=count or count*width>b-a-8:
                continue
            layout=read(child(table,b'stsc'),20)
            if layout[4:16]!=b'\0\0\0\1'*3:
                continue
            tracks.append((ident,count,sizes[0]+12,a+8,width))
    except ValueError:
        return None
    if not tracks or len(tracks)>8 or len({t[0] for t in tracks})!=len(tracks):
        return None
    pages=(max(t[1] for t in tracks)+1535)//1536
    return pages,tracks


def page_slice(source, size, page):
    for kind,_,body,end in box_headers(source,0,size):
        if kind==b'moov':
            plan=page_plan(source,body,end)
            if plan and 0<page<plan[0]:
                pages,tracks=plan
                output=io.BytesIO()
                for ident,count,sz,at,width in tracks:
                    left=count*page//pages
                    right=count*(page+1)//pages
                    for base,w in ((sz,4),(at,width)):
                        for piece in column_blocks(source,base+left*w,base+right*w,w,base==at):
                            output.write(piece)
                return gzip.compress(output.getvalue(),compresslevel=1,mtime=0)
            break
    raise ValueError('索引分段无效')


def collect_index(source, size, compact=False):
    parts = {}
    holes = {}
    columns, stats = [], {}
    pages, sparse = None, []
    budget = 48 * MIB

    def take(offset, length, deferred=False):
        nonlocal budget
        if offset < 0 or length <= 0 or offset + length > size or length > budget:
            raise ValueError("索引超出预读范围")
        budget -= length
        if deferred:
            parts[offset, length] = None
            return
        source.seek(offset)
        data = source.read(length)
        if len(data) != length:
            raise ValueError("索引读取不完整")
        parts[offset, length] = data
        return data

    pos = 0
    movie = False
    for _ in range(128):
        if size - pos < 8:
            break
        head = take(pos, min(16, size - pos))
        length = int.from_bytes(head[:4], 'big')
        if length == 1:
            length = int.from_bytes(head[8:16], 'big')
            if length < 16:
                break
        elif length == 0:
            length = size - pos
        if length < 8 or pos + length > size:
            break
        if head[4:8] in (b'ftyp', b'moov'):
            take(pos, length, deferred=True)
            movie |= head[4:8] == b'moov'
            if head[4:8] == b'moov':
                if compact==2 and len(holes):
                    raise ValueError('不支持多个视频索引')
                begin = pos+(16 if head[:4] == b'\0\0\0\1' else 8)
                skip = playback_holes(source, begin, pos+length)
                holes[pos] = [(a,b,-1,False) for a,b in skip]
                if compact:
                    free, fields, stats = index_tables(source,begin,pos+length,skip)
                    if compact==2:
                        plan=page_plan(source,begin,pos+length)
                        if plan:
                            splits,tracks=plan
                            by_start={a:(a,b,w,d) for a,b,w,d in fields}
                            pieces=[]
                            paged=[]
                            for ident,count,sz,at,w in tracks:
                                sizes=(sz,sz+4*count,4,False)
                                offsets=(at,at+w*count,w,True)
                                if by_start.get(sz)!=sizes or by_start.get(at)!=offsets:
                                    break
                                for a,b,width,delta in (sizes,offsets):
                                    boundary=a+width*(count//splits)
                                    pieces.append((a,boundary,width,delta))
                                    pieces.append((boundary,b,0,False))
                                    del by_start[a]
                                paged.append([ident,count,w])
                            else:
                                pages=[splits,paged]
                                fields=list(by_start.values())+pieces
                    holes[pos].extend((a,b,-1,False) for a,b in free)
                    holes[pos].extend(fields)
                    holes[pos].sort()
                    columns.extend(f for f in fields if f[2])
                    if compact==2:
                        sparse.extend((a+(8 if w<0 else 0),b) for a,b,w,_ in holes[pos] if w<=0)
        pos += length
    if not movie:
        raise ValueError("未找到视频索引")
    tail = take(size - 78, 78)
    if tail.endswith(b'8db42d694ccc418790edff439fe026bf'):
        le = lambda b: int.from_bytes(b, 'little')
        start = size - le(tail[38:42])
        end = size - 78
        if tail[1] == 0 and 0 < le(tail[2:6]) <= 65536:
            length = le(tail[2:6])
            table = take(end - length, length)
            for i in range(0, length - 9, 10):
                count = le(table[i+2:i+6])
                offset = start + le(table[i+6:i+10])
                if table[i] == 1 and 0 < count <= MIB and 0 <= offset <= end-length-count:
                    take(offset, count)
        elif 0 <= start < size - 72:
            length = min(65536, size - 72 - start)
            take(size - 72 - length, length)
    omitted = sum(b-a for items in holes.values() for a,b,w,_ in items if w<=0)
    meta = [size, list(parts), omitted]
    if compact:
        meta.extend([columns,sorted(stats.items(),key=lambda x:-x[1])[:9]])
    if compact==2:
        meta.extend([sparse,pages])
    header = json.dumps(meta,separators=(',',':')).encode() + b'\n'
    if len(header)>16384:
        raise ValueError("索引描述过长")
    output = io.BytesIO()
    with gzip.GzipFile(fileobj=output, mode='wb', compresslevel=1, mtime=0) as stream:
        stream.write(header)
        zero = bytes(128*1024)
        for (offset, remaining), data in parts.items():
            if data is not None:
                stream.write(data)
                continue
            pos = offset
            for left, right, width, delta in [*holes.get(offset, []), (offset+remaining,offset+remaining,0,False)]:
                if left<pos or right<left or right>offset+remaining:
                    raise ValueError("索引范围重叠")
                source.seek(pos)
                while pos < left:
                    chunk = source.read(min(256 * 1024, left-pos))
                    if not chunk:
                        raise ValueError("索引读取不完整")
                    stream.write(chunk)
                    pos += len(chunk)
                if width>0:
                    for plane in column_blocks(source,left,right,width,delta):
                        stream.write(plane)
                    pos=right
                elif right>left:
                    if width<0:
                        stream.write((right-left).to_bytes(4,'big') + b'free')
                        pos += 8
                    if compact==2:
                        pos=right
                    while pos < right:
                        n = min(right-pos, len(zero))
                        stream.write(zero[:n])
                        pos += n
    return output.getvalue()


def fingerprint(source):
    st = os.fstat(source.fileno())
    return stat_key(st)


def stat_key(st):
    return st.st_dev, st.st_ino, st.st_mtime_ns, st.st_ctime_ns, st.st_size


def revision(key):
    return hashlib.sha256(repr(key).encode()).hexdigest()[:24]


def file_revision(target):
    # Use the same handle-based timestamps as index_bundle, even on Windows
    # where path stat and fstat can disagree about the meaning of ctime.
    with open(target, 'rb') as source:
        return revision(fingerprint(source))


def index_bundle(target, compact=False):
    with open(target, 'rb') as source:
        key = fingerprint(source)
        slot = (key, compact)
        with cache_lock:
            if slot in cache:
                cache.move_to_end(slot)
                return cache[slot], 'hit', revision(key)
        if not workers.acquire(False):
            raise ValueError("索引服务繁忙")
        try:
            payload = collect_index(source, key[-1],compact)
            if key != fingerprint(source):
                raise ValueError("文件发生变化")
            with cache_lock:
                cache[slot] = payload
                while len(cache) > 32 or sum(map(len, cache.values())) > 24 * MIB:
                    cache.popitem(last=False)
            return payload, 'miss', revision(key)
        finally:
            workers.release()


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
            if path in ("/app.js", "/player.js", "/horizon-auto.js", "/preview-motion.js"):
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
                recording = {"main": target, "second": other, "isPreview": is_preview}
                if query.get("details") == ["0"]:
                    recording["revisions"] = [file_revision(p) for p in (target,other) if p]
                    return self.send_json(200, recording)

                proxy = None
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
                        if entry.name.lower().endswith((".insv", ".lrv")) and entry.is_file(follow_symlinks=False):
                            groups.setdefault(group_key(entry.name), []).append(entry.name)
                if not is_preview and ORIGINAL_NAME.fullmatch(name):
                    previews = [n for n in groups.get(group_key(name),[]) if PREVIEW_NAME.fullmatch(n)]
                    if previews:
                        previews.sort(key=lambda n: (not n.lower().endswith(".lrv"), n.casefold()))
                        proxy = allowed(os.path.join(os.path.dirname(target),previews[0]))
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
                return self.send_json(200, {**recording,
                    "previous": neighbor(-1), "next": neighbor(1), "proxy": proxy,
                    "original": original})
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
            if path == "/api/table" and target.lower().endswith((".insv",".lrv")) and os.path.isfile(target):
                number=query.get('page',[''])[0]
                if not re.fullmatch('[0-9]{1,5}',number):
                    return self.send_json(400,{"error":"需要有效的页码"})
                with open(target,'rb') as source:
                    key=fingerprint(source)
                    if query.get('revision')!=[revision(key)]:
                        return self.send_json(409,{"error":"文件已发生变化"})
                    try:
                        data=page_slice(source,key[-1],int(number))
                    except ValueError as error:
                        return self.send_json(422,{"error":str(error)})
                    if fingerprint(source)!=key:
                        return self.send_json(409,{"error":"文件已发生变化"})
                self.send_response(200)
                self.send_header('Content-Type','application/octet-stream')
                self.send_header('Cache-Control','private, no-store')
                self.send_header('Content-Encoding','gzip')
                self.send_header('Content-Length',str(len(data)))
                self.send_header('X-Index-Revision',revision(key))
                self.end_headers()
                if self.command!='HEAD':
                    self.wfile.write(data)
                return
            if path == "/api/index" and target.lower().endswith((".insv", ".lrv")) and os.path.isfile(target):
                started = time.monotonic()
                try:
                    layout = query.get('tables')
                    payload, state, version = index_bundle(target, 2 if layout==['2'] else layout==['1'])
                except ValueError as error:
                    return self.send_json(422, {"error": str(error)})
                if 'revision' in query and query['revision']!=[version]:
                    return self.send_json(409, {"error":"素材已发生变化，请重新打开"})
                packed = query.get("packed") == ["1"]
                offset = 0
                if packed and self.headers.get("Range"):
                    match = re.fullmatch(r'bytes=(\d{1,10})-', self.headers["Range"])
                    if not match or int(match[1]) >= len(payload):
                        return self.send_json(416, {"error":"无效索引位置"})
                    if query.get("revision") != [version]:
                        return self.send_json(409, {"error":"素材已发生变化，请重新打开"})
                    offset = int(match[1])
                self.send_response(206 if offset else 200)
                self.send_header("Content-Type", "application/octet-stream")
                if packed:
                    self.send_header("Accept-Ranges", "bytes")
                    self.send_header("X-Index-Format","gzip-stream")
                    if offset:
                        self.send_header("Content-Range", f"bytes {offset}-{len(payload)-1}/{len(payload)}")
                else:
                    self.send_header("Content-Encoding", "gzip")
                self.send_header("Content-Length", str(len(payload)-offset))
                self.send_header("Cache-Control", "private, no-store, no-transform")
                self.send_header("X-Index-Cache", state)
                self.send_header("X-Index-Revision", version)
                self.send_header("X-Index-Ms", str(round((time.monotonic()-started)*1000)))
                self.end_headers()
                if self.command != 'HEAD':
                    self.wfile.write(memoryview(payload)[offset:])
                return
            if path == "/api/file" and target.lower().endswith((".insv", ".lrv")):
                return self.stream(target,query.get("revision"))
            self.send_json(404, {"error": "未找到"})
        except ConnectionError:
            # A seek or quality switch cancels the old byte range.
            self.close_connection = True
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

    def stream(self, target, expected=None):
        with open(target, "rb") as source:
            key=fingerprint(source)
            if expected is not None and expected!=[revision(key)]:
                return self.send_json(409,{"error":"素材已发生变化，请重新打开"})
            size = key[-1]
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
