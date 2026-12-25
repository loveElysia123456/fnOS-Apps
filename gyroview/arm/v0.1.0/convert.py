import hashlib
import io
from pathlib import Path
import re
import sys
import tarfile

source = Path(sys.argv[1])
target = Path(__file__).resolve().parent / "original" / "gyroview-fnos-v0.1.0-arm-test.fpk"
target.parent.mkdir(exist_ok=True)
if target.exists():
    raise FileExistsError(target)
if hashlib.sha256(source.read_bytes()).hexdigest() != "b3d5f835bef8a0109323fe567ca212fe8f274d10e77f0076312c6088b6e1c61d":
    raise ValueError("Expected the original x86_64 v1.0.1 FPK")
with tarfile.open(source, "r:gz") as original:
    members = original.getmembers()
    manifest_data = original.extractfile("manifest").read().decode("utf-8")
    app_data = original.extractfile("app.tgz").read()
    digest = hashlib.md5(app_data).hexdigest()
    assert re.search(rf"^checksum *= {digest}$", manifest_data, re.M)
    assert re.search(r"^version *= 1\.0\.1$", manifest_data, re.M)
    manifest_data, arch_count = re.subn(r"^arch *= x86_64\n", "", manifest_data, flags=re.M)
    manifest_data, platform_count = re.subn(r"^platform[ \t]*=[ \t]*$", "platform              = arm", manifest_data, flags=re.M)
    assert (arch_count, platform_count) == (1, 1)
    manifest_data, version_count = re.subn(
        r"^(version *= )1\.0\.1$", r"\g<1>0.1.0", manifest_data, flags=re.M
    )
    manifest_data, name_count = re.subn(
        r"^(display_name *= .+)$",
        lambda match: match[1] + " (ARM \u6d4b\u8bd5\u7248)",
        manifest_data,
        flags=re.M,
    )
    assert (version_count, name_count) == (1, 1)
    replacement = manifest_data.encode("utf-8")
    with tarfile.open(target, "w:gz") as packed:
        for member in members:
            if member.name == "manifest":
                member = member.replace()
                member.size = len(replacement)
                payload = io.BytesIO(replacement)
            else:
                payload = original.extractfile(member) if member.isfile() else None
            packed.addfile(member, payload)

# Preserve the release gzip timestamp.
with target.open("r+b") as stream:
    stream.seek(4)
    stream.write((1796203091).to_bytes(4, "little"))

with tarfile.open(source, "r:gz") as original, tarfile.open(target, "r:gz") as packed:
    assert original.getnames() == packed.getnames()
    for member in packed.getmembers():
        before = original.getmember(member.name)
        assert (member.type, member.mode, member.uid, member.gid, member.linkname) == (
            before.type, before.mode, before.uid, before.gid, before.linkname
        ), member.name
        if member.name.startswith("cmd/"):
            assert member.mode & 0o111
        if member.isfile() and member.name != "manifest":
            assert packed.extractfile(member).read() == original.extractfile(before).read(), member.name
    assert packed.extractfile("manifest").read() == replacement
    with tarfile.open(fileobj=io.BytesIO(app_data), mode="r:gz") as app:
        for member in app.getmembers():
            if member.isfile():
                data = app.extractfile(member).read()
                assert not data.startswith((b"\x7fELF", b"MZ")), member.name
                if member.name == "server.py":
                    compile(data, member.name, "exec")
        print("Verified app payload:", ", ".join(app.getnames()))
print("Verified manifest, application checksum, unchanged payload and executable modes")
print("SHA-256:", hashlib.sha256(target.read_bytes()).hexdigest())
