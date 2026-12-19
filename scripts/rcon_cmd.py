#!/usr/bin/env python3
"""Send one console command to the local Paper server through RCON."""
import socket
import struct
import sys
import time


def rcon_command(host, port, password, command, timeout=10.0):
    with socket.create_connection((host, port), timeout=timeout) as sock:
        sock.settimeout(timeout)

        def send(rid, ptype, body):
            payload = struct.pack("<ii", rid, ptype) + body.encode("utf-8") + b"\x00\x00"
            sock.sendall(struct.pack("<i", len(payload)) + payload)

        def recv():
            raw = b""
            while len(raw) < 4:
                chunk = sock.recv(4 - len(raw))
                if not chunk:
                    raise ConnectionError("connection closed")
                raw += chunk
            (length,) = struct.unpack("<i", raw)
            data = b""
            while len(data) < length:
                chunk = sock.recv(length - len(data))
                if not chunk:
                    raise ConnectionError("connection closed")
                data += chunk
            rid, ptype = struct.unpack("<ii", data[:8])
            return rid, ptype, data[8:-2].decode("utf-8", "replace")

        send(1, 3, password)
        rid, _, _ = recv()
        if rid == -1:
            raise PermissionError("RCON login failed")
        send(2, 2, command)
        deadline = time.time() + timeout
        while time.time() < deadline:
            rid, ptype, body = recv()
            if rid == 2 and ptype == 0:
                return body
        return ""


def main():
    if len(sys.argv) != 5:
        print("usage: rcon_cmd.py <host> <port> <password> <command>")
        return 2
    host, port, password, command = sys.argv[1], int(sys.argv[2]), sys.argv[3], sys.argv[4]
    try:
        print(rcon_command(host, port, password, command))
    except Exception as exc:  # noqa: BLE001
        print("rcon error:", exc, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
