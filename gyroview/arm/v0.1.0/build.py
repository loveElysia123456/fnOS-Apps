"""Build an ARM FPK from the files in fpk/ using Python 3.12."""
import gzip
import hashlib
import io
import json
from pathlib import Path
import re
import tarfile

ROOT = Path(__file__).resolve().parent
META = json.loads((ROOT / "layout.json").read_text(encoding="utf-8"))

def pack(layer, app=None):
    output = io.BytesIO()
    base = ROOT / "fpk"
    if app is None:
        base /= "app"
    with gzip.GzipFile(filename=layer["filename"], fileobj=output, mode="wb",
                       mtime=layer["time"], compresslevel=9) as gz:
        with tarfile.open(fileobj=gz, mode="w") as archive:
            for name, directory, mode, timestamp in layer["entries"]:
                member = tarfile.TarInfo(name)
                member.mode = int(mode, 8)
                member.mtime = timestamp
                member.uid = member.gid = META["uid"]
                member.uname = member.gname = META["owner"]
                if directory:
                    member.type = tarfile.DIRTYPE
                    archive.addfile(member)
                    continue
                data = app if name == "app.tgz" else (base / name).read_bytes()
                if name == "manifest":
                    digest = hashlib.md5(app).hexdigest().encode()
                    data, count = re.subn(rb"(?m)^checksum *= .*$", b"checksum              = " + digest, data)
                    if count != 1:
                        raise ValueError("Missing or duplicate checksum")
                member.size = len(data)
                archive.addfile(member, io.BytesIO(data))
    return output.getvalue()

if __name__ == "__main__":
    payload = pack(META["app"])
    package = pack(META["package"], payload)
    dest = ROOT / "dist" / META["name"]
    dest.parent.mkdir(exist_ok=True)
    if dest.exists() and dest.read_bytes() != package:
        raise FileExistsError(f"Move the previous build first: {dest.name}")
    dest.write_bytes(package)
    print("Built", dest.name)
