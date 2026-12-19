#!/usr/bin/env python3
"""Ping a Minecraft Java server with the Server List Ping protocol (no dependencies)."""
import json
import socket
import struct
import sys


def pack_varint(value):
    value &= 0xFFFFFFFF
    out = bytearray()
    while True:
        byte = value & 0x7F
        value >>= 7
        if value:
            out.append(byte | 0x80)
        else:
            out.append(byte)
            return bytes(out)


def read_varint(sock):
    result = 0
    for i in range(5):
        raw = sock.recv(1)
        if not raw:
            raise EOFError("connection closed")
        byte = raw[0]
        result |= (byte & 0x7F) << (7 * i)
        if not byte & 0x80:
            return result
    raise ValueError("varint too long")


def read_exact(sock, size):
    data = b""
    while len(data) < size:
        chunk = sock.recv(size - len(data))
        if not chunk:
            raise EOFError("connection closed")
        data += chunk
    return data


def status_ping(host, port, timeout=8.0):
    with socket.create_connection((host, port), timeout=timeout) as sock:
        sock.settimeout(timeout)
        host_bytes = host.encode("utf-8")
        handshake = (
            pack_varint(0x00)
            + pack_varint(769)
            + pack_varint(len(host_bytes))
            + host_bytes
            + struct.pack(">H", port)
            + pack_varint(1)
        )
        sock.sendall(pack_varint(len(handshake)) + handshake)
        sock.sendall(pack_varint(1) + pack_varint(0x00))
        read_varint(sock)  # packet length
        read_varint(sock)  # packet id
        str_len = read_varint(sock)
        payload = read_exact(sock, str_len).decode("utf-8", "replace")
        return json.loads(payload)


def flatten_description(desc):
    if isinstance(desc, str):
        return desc
    if isinstance(desc, dict):
        text = desc.get("text", "") or ""
        for extra in desc.get("extra", []) or []:
            text += flatten_description(extra)
        return text
    if isinstance(desc, list):
        return "".join(flatten_description(item) for item in desc)
    return ""


def main():
    host = sys.argv[1]
    port = int(sys.argv[2])
    timeout = float(sys.argv[3]) if len(sys.argv) > 3 else 8.0
    try:
        status = status_ping(host, port, timeout)
        version = status.get("version", {}) or {}
        players = status.get("players", {}) or {}
        print(
            json.dumps(
                {
                    "ok": True,
                    "host": host,
                    "port": port,
                    "version": version.get("name"),
                    "protocol": version.get("protocol"),
                    "players_online": players.get("online"),
                    "players_max": players.get("max"),
                    "motd": flatten_description(status.get("description", "")).strip(),
                }
            )
        )
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"ok": False, "host": host, "port": port, "error": str(exc)}))
        sys.exit(1)


if __name__ == "__main__":
    main()
