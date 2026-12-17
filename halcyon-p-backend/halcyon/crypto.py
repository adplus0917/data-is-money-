# halcyon/crypto.py
from __future__ import annotations
import json, time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from nacl.signing import SigningKey, VerifyKey
from nacl.exceptions import BadSignatureError

COMMAND_MAX_AGE_S = 2.0

@dataclass
class KeyStore:
    signing_key: SigningKey = field(default_factory=SigningKey.generate)
    verify_key: VerifyKey = None
    seen_nonces: set[str] = field(default_factory=set)
    rotated_at: float = field(default_factory=time.time)

    def __post_init__(self):
        self.verify_key = self.signing_key.verify_key

    def rotate(self) -> VerifyKey:
        self.signing_key = SigningKey.generate()
        self.verify_key = self.signing_key.verify_key
        self.seen_nonces.clear()
        self.rotated_at = time.time()
        return self.verify_key

def canonical(payload: dict) -> bytes:
    return json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()

def sign_command(keystore: KeyStore, command_id: str, aircraft_id: str,
                 payload: dict, nonce: str) -> dict:
    body = {
        "command_id": command_id,
        "aircraft_id": aircraft_id,
        "issued_at": datetime.now(timezone.utc).isoformat(),
        "nonce": nonce,
        "payload": payload,
    }
    sig = keystore.signing_key.sign(canonical(body)).signature.hex()
    body["signature"] = sig
    return body

def verify_command(keystore: KeyStore, cmd: dict) -> tuple[bool, str]:
    try:
        sig = bytes.fromhex(cmd["signature"])
        body = {k: v for k, v in cmd.items() if k != "signature"}
        keystore.verify_key.verify(canonical(body), sig)
    except (KeyError, BadSignatureError, ValueError):
        return False, "bad_signature"

    issued = datetime.fromisoformat(cmd["issued_at"])
    age = (datetime.now(timezone.utc) - issued).total_seconds()
    if age > COMMAND_MAX_AGE_S:
        return False, "stale_command"
    if age < -COMMAND_MAX_AGE_S:
        return False, "future_command"

    if cmd["nonce"] in keystore.seen_nonces:
        return False, "replayed_nonce"
    keystore.seen_nonces.add(cmd["nonce"])
    return True, "ok"
