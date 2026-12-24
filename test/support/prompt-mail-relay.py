#!/usr/bin/env python3
"""prompt-mail-relay.py <host> <port>: a loopback port in front of the test mail server that acknowledges at once.

GreenMail writes one answer in several small pieces, and the kernel holds the second back until the first
is acknowledged, which the reading side puts off for 40 ms: every SELECT, LIST and STATUS of a test costs
those 40 ms and well under one of work. This end acknowledges each piece as it reads it (TCP_QUICKACK, which
Node cannot ask for). Bytes pass through unchanged, and an end or a reset of either side reaches the other.

One command waits. GreenMail takes a folder's UIDVALIDITY from the second it is made in, so a folder deleted and
made again within a second would come back as the same one. Its slowness used to hide that; here a CREATE
after a DELETE or a RENAME goes on in the next second.

Prints its port on one line, and ends with its caller (when standard input closes).
"""
import re, selectors, socket, struct, sys, threading, time

QUICKACK = 12  # TCP_QUICKACK (Linux); one read wide, so it is asked for again after every read
FOLDER = re.compile(rb"^\S+ (CREATE|DELETE|RENAME) ", re.I | re.M)
freed = 0  # the second a folder's name last became free in, on any connection


def in_a_later_second(command: bytes) -> None:
    """Holds a CREATE until the second after the last DELETE or RENAME."""
    global freed
    for verb in FOLDER.findall(command):
        if verb.upper() == b"CREATE":
            time.sleep(max(0.0, freed + 1 - time.time()))
        else:
            freed = int(time.time())


def pump(client: socket.socket, server: socket.socket) -> None:
    """Both directions of one connection, until either side is over."""
    sel = selectors.DefaultSelector()
    sel.register(client, selectors.EVENT_READ, server)
    sel.register(server, selectors.EVENT_READ, client)
    open_ways = 2
    try:
        while open_ways:
            for key, _ in sel.select():
                data = key.fileobj.recv(1 << 16)
                if data:
                    key.fileobj.setsockopt(socket.IPPROTO_TCP, QUICKACK, 1)
                    if key.fileobj is client:
                        in_a_later_second(data)
                    key.data.sendall(data)
                else:
                    sel.unregister(key.fileobj)
                    key.data.shutdown(socket.SHUT_WR)
                    open_ways -= 1
    except OSError:
        for s in (client, server):  # a reset on one side is a reset on the other, not a quiet end
            s.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
    finally:
        client.close()
        server.close()


def main() -> None:
    target = (sys.argv[1], int(sys.argv[2]))
    door = socket.create_server(("127.0.0.1", 0), backlog=256)
    print(door.getsockname()[1], flush=True)

    def serve() -> None:
        while True:
            client, _ = door.accept()
            try:
                server = socket.create_connection(target, timeout=10)
            except OSError:
                client.close()
                continue
            server.settimeout(None)
            for s in (client, server):
                s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                s.setsockopt(socket.IPPROTO_TCP, QUICKACK, 1)
            threading.Thread(target=pump, args=(client, server), daemon=True).start()

    threading.Thread(target=serve, daemon=True).start()
    sys.stdin.read()


main()
