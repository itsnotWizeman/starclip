#!/usr/bin/python3
"""Fixed artifact protocol. Never evaluates, imports or executes artifact content."""
import fcntl
import socket
import struct
import hashlib
import json
import os
import re
import stat
import sys

MAX = 65536
NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,95}\Z", re.ASCII)
OPS = {"probe", "artifact.read", "artifact.write", "artifact.list"}

class UncertainWrite(Exception):
    pass

def denied():
    raise ValueError("artifact_denied")

def attest(parent, canary):
    if os.getuid() == 0 or os.getgid() == 0 or set(os.environ) - {"PATH", "LANG", "PWD"} or os.getcwd() != "/job":
        denied()
    status = dict(line.split(":", 1) for line in open("/proc/self/status") if ":" in line)
    if int(status["CapEff"], 16) or int(status["CapPrm"], 16) or status["NoNewPrivs"].strip() != "1":
        denied()
    for name in ("user", "mnt", "pid", "net", "ipc", "uts"):
        if os.readlink("/proc/self/ns/" + name) == parent[name]:
            denied()
    interfaces = [line.split(":")[0].strip() for line in open("/proc/net/dev") if ":" in line]
    if interfaces != ["lo"] or os.path.lexists(canary) or os.path.exists("/home") or os.path.exists("/run"):
        denied()
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        flags = struct.unpack("H", fcntl.ioctl(sock.fileno(), 0x8913, struct.pack("256s", b"lo"))[16:18])[0]
        if flags & 1:  # IFF_UP: no loopback service should be reachable
            denied()
    routes = open("/proc/net/route").read().splitlines()
    if routes and (len(routes) != 1 or not routes[0].startswith("Iface")):
        denied()
    return {"uid": os.getuid(), "capabilities": "none", "namespaces": "separate", "network": "loopback-down", "hostCanary": "absent"}

def fname(value):
    if not isinstance(value, str) or not NAME.fullmatch(value) or ".." in value:
        denied()
    return value

def describe(fd):
    s = os.fstat(fd)
    if not stat.S_ISREG(s.st_mode) or s.st_nlink != 1 or s.st_size > MAX:
        denied()
    return s

def run(req, root):
    if not isinstance(req, dict) or req.get("op") not in OPS:
        denied()
    op = req["op"]
    expected = {"probe": {"op"}, "artifact.list": {"op"}, "artifact.read": {"op", "name"},
                "artifact.write": {"op", "name", "text"}}[op]
    if set(req) != expected:
        denied()
    if op == "probe":
        return {"ready": True}
    if op == "artifact.list":
        files = []
        for name in sorted(os.listdir(root)):
            fname(name)
            s = os.stat(name, dir_fd=root, follow_symlinks=False)
            if not stat.S_ISREG(s.st_mode) or s.st_nlink != 1 or s.st_size > MAX:
                denied()
            files.append({"name": name, "bytes": s.st_size})
        if len(files) > 32 or sum(f["bytes"] for f in files) > 1048576:
            denied()
        return {"artifacts": files}
    name = fname(req["name"])
    if op == "artifact.read":
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=root)
        with os.fdopen(fd, "rb") as f:
            describe(f.fileno())
            data = f.read(MAX + 1)
        if len(data) > MAX:
            denied()
        return {"name": name, "text": data.decode("utf-8"), "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)}
    if not isinstance(req["text"], str):
        denied()
    data = req["text"].encode("utf-8")
    if len(data) > MAX:
        denied()
    items = run({"op": "artifact.list"}, root)["artifacts"]
    if len(items) >= 32 or sum(f["bytes"] for f in items) + len(data) > 1048576:
        denied()
    fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=root)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.fsync(root)
    except BaseException:
        try:
            os.unlink(name, dir_fd=root)
        except OSError:
            pass
        raise UncertainWrite()
    return {"name": name, "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)}

def main():
    try:
        # Broker supplies only non-secret verification identifiers/host canary pathname.
        proof = attest(json.loads(sys.argv[1]), sys.argv[2])
    except Exception:
        print(json.dumps({"ok": False, "error": "containment_unverified"}))
        return
    try:
        raw = sys.stdin.buffer.read(400001)
        if len(raw) > 400000:
            denied()
        root = os.open("/job", os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            result = run(json.loads(raw), root)
        finally:
            os.close(root)
        print(json.dumps({"ok": True, "result": result, "containment": proof}, ensure_ascii=True))
    except UncertainWrite:
        print(json.dumps({"ok": False, "error": "artifact_write_uncertain", "containment": proof}))
    except (ValueError, TypeError, OSError, UnicodeError, KeyError):
        print(json.dumps({"ok": False, "error": "artifact_denied", "containment": proof}))

if __name__ == "__main__":
    main()
