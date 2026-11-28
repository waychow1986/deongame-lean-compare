#!/usr/bin/env bash
# 探测 game-db（PostgreSQL）：能否连接、能否用注入的凭据认证并执行 select 1。
# 只使用平台探测工具 bash 与 python3；结果写入 $AIDH_PROBE_RESULT；不输出任何机密。
set -euo pipefail

: "${AIDH_PROBE_RESULT:?AIDH_PROBE_RESULT is required}"

timeout 25 python3 -I - <<'PY' || true
import base64, hashlib, hmac, json, os, socket, struct

result_path = os.environ["AIDH_PROBE_RESULT"]
out = {"reachable": False, "authenticated": False, "results": []}

def write():
    with open(result_path, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False)

write()  # 先写一个保守结果，任何异常退出时仍有结果

addr = os.environ.get("AIDH_DEP_GAME_DB_ADDRESS", "")
db = os.environ.get("AIDH_DEP_GAME_DB_DATABASE", "")
user = os.environ.get("AIDH_DEP_GAME_DB_USERNAME", "")
pwd = os.environ.get("AIDH_DEP_GAME_DB_PASSWORD", "")
host, _, port = addr.rpartition(":")

def recv_exact(s, n):
    buf = b""
    while len(buf) < n:
        chunk = s.recv(n - len(buf))
        if not chunk:
            raise ConnectionError("connection closed")
        buf += chunk
    return buf

def read_msg(s):
    t = recv_exact(s, 1)
    (length,) = struct.unpack("!I", recv_exact(s, 4))
    return t, recv_exact(s, length - 4)

def send(s, t, payload):
    s.sendall(t + struct.pack("!I", len(payload) + 4) + payload)

def error_fields(body):
    fields = {}
    for part in body.split(b"\x00"):
        if part:
            fields[chr(part[0])] = part[1:].decode("utf-8", "replace")
    return fields

try:
    s = socket.create_connection((host, int(port)), timeout=10)
except Exception:
    write()
    raise SystemExit(0)

out["reachable"] = True
write()

try:
    params = b"user\x00" + user.encode() + b"\x00database\x00" + db.encode() + b"\x00\x00"
    startup = struct.pack("!I", 196608) + params
    s.sendall(struct.pack("!I", len(startup) + 4) + startup)

    nonce = base64.b64encode(os.urandom(18)).decode()
    client_first_bare = "n=,r=" + nonce
    server_sig_expected = None
    authed = False
    while True:
        t, body = read_msg(s)
        if t == b"R":
            (code,) = struct.unpack("!I", body[:4])
            if code == 0:
                authed = True
            elif code == 10:  # SASL
                mechs = body[4:].split(b"\x00")
                if b"SCRAM-SHA-256" not in mechs:
                    raise RuntimeError("unsupported SASL mechanism")
                first = ("n,," + client_first_bare).encode()
                send(s, b"p", b"SCRAM-SHA-256\x00" + struct.pack("!I", len(first)) + first)
            elif code == 11:  # SASL continue
                server_first = body[4:].decode()
                attrs = dict(kv.split("=", 1) for kv in server_first.split(","))
                salt = base64.b64decode(attrs["s"])
                it = int(attrs["i"])
                salted = hashlib.pbkdf2_hmac("sha256", pwd.encode(), salt, it)
                client_key = hmac.new(salted, b"Client Key", hashlib.sha256).digest()
                stored_key = hashlib.sha256(client_key).digest()
                without_proof = "c=biws,r=" + attrs["r"]
                auth_msg = ",".join([client_first_bare, server_first, without_proof]).encode()
                client_sig = hmac.new(stored_key, auth_msg, hashlib.sha256).digest()
                proof = bytes(a ^ b for a, b in zip(client_key, client_sig))
                server_key = hmac.new(salted, b"Server Key", hashlib.sha256).digest()
                server_sig_expected = base64.b64encode(hmac.new(server_key, auth_msg, hashlib.sha256).digest()).decode()
                final = (without_proof + ",p=" + base64.b64encode(proof).decode()).encode()
                send(s, b"p", final)
            elif code == 12:  # SASL final
                final = body[4:].decode()
                if server_sig_expected is None or ("v=" + server_sig_expected) not in final:
                    raise RuntimeError("server signature mismatch")
            elif code == 5:  # MD5
                salt = body[4:8]
                inner = hashlib.md5((pwd + user).encode()).hexdigest().encode()
                digest = "md5" + hashlib.md5(inner + salt).hexdigest()
                send(s, b"p", digest.encode() + b"\x00")
            elif code == 3:  # cleartext
                send(s, b"p", pwd.encode() + b"\x00")
            else:
                raise RuntimeError("unsupported auth code %d" % code)
        elif t == b"E":
            f = error_fields(body)
            # 28P01 invalid_password, 28000 invalid_authorization, 3D000 invalid_catalog_name
            if f.get("C", "").startswith("28") or f.get("C") == "3D000":
                out["authenticated"] = False
                write()
                raise SystemExit(0)
            raise RuntimeError("server error " + f.get("C", "?"))
        elif t == b"Z":
            break
        # S (ParameterStatus), K (BackendKeyData), N (Notice) 忽略

    out["authenticated"] = authed
    write()

    send(s, b"Q", b"select 1\x00")
    ok = False
    while True:
        t, body = read_msg(s)
        if t == b"C" and body.startswith(b"SELECT"):
            ok = True
        if t == b"E":
            break
        if t == b"Z":
            break
    send(s, b"X", b"")
    s.close()
    out["authenticated"] = authed and ok
    write()
except SystemExit:
    raise
except Exception:
    # 连接已建立但协议交互失败：保持 reachable=true，authenticated 维持已得到的结论
    write()
PY

# python 超时或异常时 $AIDH_PROBE_RESULT 中已有保守结果
test -s "$AIDH_PROBE_RESULT"
