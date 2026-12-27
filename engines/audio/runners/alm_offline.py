"""Keeps a model on this computer. With `ALM_OFFLINE=1` nothing in this Python reaches anything but the computer itself.

The libraries are told to stay offline too, by variables of their own. This is for the one that doesn't listen. It is no wall against
somebody who wants out: the director chose this Python, and what is in it is theirs.
"""
import ipaddress
import os
import socket


class Offline(OSError):
    """Something wanted to leave this computer."""

    def __init__(self):
        super().__init__("ALM's models stay on this computer.")


def is_here(address):
    """Whether this leads back to this computer. Whoever isn't sure doesn't go."""
    host = address[0] if isinstance(address, tuple) and address else address
    if isinstance(host, (bytes, bytearray)):
        host = bytes(host).decode("ascii", "replace")
    if not isinstance(host, str):
        return False
    if host.lower() == "localhost":
        return True
    try:
        return ipaddress.ip_address(host.split("%")[0]).is_loopback
    except ValueError:
        return False


def stay_here():
    """Puts itself in front of every way out. A second time changes nothing."""
    if os.environ.get("ALM_OFFLINE") != "1" or getattr(socket.socket, "alm_stays_here", False):
        return
    plain_connect, plain_connect_ex, plain_create = socket.socket.connect, socket.socket.connect_ex, socket.create_connection
    outside = {socket.AF_INET, socket.AF_INET6}

    def connect(self, address):
        if self.family in outside and not is_here(address):
            raise Offline()
        return plain_connect(self, address)

    def connect_ex(self, address):
        if self.family in outside and not is_here(address):
            raise Offline()
        return plain_connect_ex(self, address)

    # Before anybody is asked where that name leads.
    def create_connection(address, *more, **named):
        if not is_here(address):
            raise Offline()
        return plain_create(address, *more, **named)

    socket.socket.connect, socket.socket.connect_ex, socket.create_connection = connect, connect_ex, create_connection
    socket.socket.alm_stays_here = True
