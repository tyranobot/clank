"""Notifications on a phone or a browser that is not showing Clank.

An alert is normally seen only on a display that is open. A phone that keeps
Clank on its Home Screen (or a desktop browser) can also be sent it as a
notification, through the push service its own maker runs: Apple's for an
iPhone, Google's for Chrome, Mozilla's for Firefox. The page subscribes when
a person taps the bell and allows notifications; the address and keys the
browser hands over are kept in `.cache/push.json`.

What is sent is the line a display would show, sealed so that only that
browser can read it: the push service carries it and cannot (RFC 8291). The
service is shown who is sending by a key pair made here on first use (VAPID,
RFC 8292). A notification is only ever shown; nothing here makes a sound or
speaks beyond what the phone does for any notification.
"""

import base64
import json
import logging
import os
import time
from collections.abc import Callable
from pathlib import Path
from urllib.parse import urlsplit

import httpx
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

log = logging.getLogger("uvicorn.error")

PUSH_FILE = "push.json"
MAX_SUBSCRIPTIONS = 8
MAX_ENDPOINT_LENGTH = 1000
MAX_TITLE = 80
MAX_BODY = 240
RECORD_SIZE = 4096
# How long a push service keeps a notification for a phone that is off.
KEEP_SECONDS = 4 * 3600
TOKEN_SECONDS = 12 * 3600
TIMEOUT_SECONDS = 10
# The push services a subscription may name: the browsers' own, and no other
# address, so that a page cannot make this server call wherever it likes.
SERVICES = (
    "web.push.apple.com",
    "fcm.googleapis.com",
    "updates.push.services.mozilla.com",
    ".push.apple.com",
    ".notify.windows.com",
    ".push.services.mozilla.com",
)
# Who a push service may write to about misuse. No person's address is given.
DEFAULT_CONTACT = "mailto:clank@example.invalid"


def encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def decode(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def public_bytes(key: ec.EllipticCurvePrivateKey) -> bytes:
    return key.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )


def derive(salt: bytes, secret: bytes, info: bytes, length: int) -> bytes:
    return HKDF(algorithm=hashes.SHA256(), length=length, salt=salt, info=info).derive(secret)


def seal(
    message: bytes,
    browser_key: bytes,
    shared_secret: bytes,
    own_key: ec.EllipticCurvePrivateKey | None = None,
    salt: bytes | None = None,
) -> bytes:
    """A message sealed for one browser, as RFC 8291 lays out ("aes128gcm").
    `own_key` and `salt` are made fresh each time; they are given only to
    check this against the RFC's own example."""
    own_key = own_key or ec.generate_private_key(ec.SECP256R1())
    salt = salt or os.urandom(16)
    theirs = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), browser_key)
    ours = public_bytes(own_key)
    agreed = own_key.exchange(ec.ECDH(), theirs)
    material = derive(shared_secret, agreed, b"WebPush: info\x00" + browser_key + ours, 32)
    key = derive(salt, material, b"Content-Encoding: aes128gcm\x00", 16)
    nonce = derive(salt, material, b"Content-Encoding: nonce\x00", 12)
    # One record, and the mark that it is the last.
    sealed = AESGCM(key).encrypt(nonce, message + b"\x02", None)
    return salt + RECORD_SIZE.to_bytes(4, "big") + bytes([len(ours)]) + ours + sealed


def allowed_service(endpoint: str) -> bool:
    parts = urlsplit(endpoint)
    host = parts.hostname or ""
    return (
        parts.scheme == "https"
        and len(endpoint) <= MAX_ENDPOINT_LENGTH
        and any(host == name or (name.startswith(".") and host.endswith(name)) for name in SERVICES)
    )


class Push:
    def __init__(self, path: Path, client: httpx.AsyncClient, contact: str = "") -> None:
        self.path = path
        self.client = client
        self.contact = contact or DEFAULT_CONTACT
        self.key: ec.EllipticCurvePrivateKey | None = None
        # [{endpoint, p256dh, auth, display, added}]
        self.subscriptions: list[dict] = []
        self.load()

    def load(self) -> None:
        try:
            kept = json.loads(self.path.read_text(encoding="utf-8"))
            self.key = ec.derive_private_key(
                int.from_bytes(decode(kept["private"]), "big"), ec.SECP256R1()
            )
            self.subscriptions = [
                one for one in kept.get("subscriptions", []) if isinstance(one, dict)
            ][:MAX_SUBSCRIPTIONS]
        except (OSError, ValueError, KeyError, TypeError):
            self.key = None
            self.subscriptions = []

    def save(self) -> None:
        private = self.own_key().private_numbers().private_value.to_bytes(32, "big")
        self.path.write_text(
            json.dumps({"private": encode(private), "subscriptions": self.subscriptions}, indent=1),
            encoding="utf-8",
        )
        self.path.chmod(0o600)

    def own_key(self) -> ec.EllipticCurvePrivateKey:
        """The key pair that says who is sending, made the first time it is wanted."""
        if self.key is None:
            self.key = ec.generate_private_key(ec.SECP256R1())
            self.save()
        return self.key

    def public_key(self) -> str:
        return encode(public_bytes(self.own_key()))

    def has(self, endpoint: str) -> bool:
        return any(one["endpoint"] == endpoint for one in self.subscriptions)

    def subscribe(self, display: str | None, endpoint: str, p256dh: str, auth: str) -> None:
        """Keep a browser's subscription. Raises ValueError if it is not one."""
        if not allowed_service(endpoint):
            raise ValueError("That is not a push service this server sends to")
        try:
            if len(decode(p256dh)) != 65 or len(decode(auth)) != 16:
                raise ValueError
        except (ValueError, TypeError):
            raise ValueError("The subscription's keys are not well made") from None
        self.subscriptions = [one for one in self.subscriptions if one["endpoint"] != endpoint]
        self.subscriptions.append(
            {
                "endpoint": endpoint,
                "p256dh": p256dh,
                "auth": auth,
                "display": display or "",
                "added": int(time.time()),
            }
        )
        # The oldest goes when there are too many.
        del self.subscriptions[:-MAX_SUBSCRIPTIONS]
        self.save()

    def unsubscribe(self, endpoint: str) -> None:
        before = len(self.subscriptions)
        self.subscriptions = [one for one in self.subscriptions if one["endpoint"] != endpoint]
        if len(self.subscriptions) != before:
            self.save()

    def token(self, endpoint: str) -> str:
        """Who is sending, signed for one push service (RFC 8292)."""
        parts = urlsplit(endpoint)
        head = encode(json.dumps({"typ": "JWT", "alg": "ES256"}, separators=(",", ":")).encode())
        claims = encode(
            json.dumps(
                {
                    "aud": f"{parts.scheme}://{parts.netloc}",
                    "exp": int(time.time()) + TOKEN_SECONDS,
                    "sub": self.contact,
                },
                separators=(",", ":"),
            ).encode()
        )
        signed = self.own_key().sign(f"{head}.{claims}".encode(), ec.ECDSA(hashes.SHA256()))
        r, s = decode_dss_signature(signed)
        return f"{head}.{claims}.{encode(r.to_bytes(32, 'big') + s.to_bytes(32, 'big'))}"

    async def send(self, subscription: dict, message: dict) -> bool:
        """Send one notification to one browser. A subscription the service
        says is gone is forgotten. Whether it was taken."""
        endpoint = subscription["endpoint"]
        body = seal(
            json.dumps(message, separators=(",", ":")).encode(),
            decode(subscription["p256dh"]),
            decode(subscription["auth"]),
        )
        try:
            reply = await self.client.post(
                endpoint,
                content=body,
                headers={
                    "Content-Encoding": "aes128gcm",
                    "Content-Type": "application/octet-stream",
                    "TTL": str(KEEP_SECONDS),
                    "Urgency": "normal",
                    "Authorization": f"vapid t={self.token(endpoint)}, k={self.public_key()}",
                },
                timeout=TIMEOUT_SECONDS,
                follow_redirects=False,
            )
        except httpx.HTTPError as error:
            log.warning("a notification could not be sent: %s", type(error).__name__)
            return False
        if reply.status_code in (404, 410):
            self.unsubscribe(endpoint)
        if reply.status_code >= 300:
            log.warning("a push service refused a notification: %s", reply.status_code)
        return reply.status_code < 300

    async def tell(
        self,
        title: str,
        body: str,
        tag: str = "",
        dashboard: str = "",
        may_see: Callable[[str], bool] = lambda display: True,
    ) -> int:
        """Send a notification to every subscribed browser whose display may
        see it. How many took it."""
        message = {
            "title": title[:MAX_TITLE],
            "body": body[:MAX_BODY],
            "tag": tag[:80],
            "dashboard": dashboard,
        }
        sent = 0
        for subscription in list(self.subscriptions):
            if may_see(subscription.get("display", "")):
                sent += await self.send(subscription, message)
        return sent
