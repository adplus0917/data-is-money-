# tests/test_crypto_replay.py
from halcyon.crypto import KeyStore, sign_command, verify_command

def test_replay_rejected_and_keys_rotate():
    ks = KeyStore()
    cmd = sign_command(ks, "c1", "ac1", {"maneuver": "hold"}, "n1")
    assert verify_command(ks, cmd)[0]
    ok, reason = verify_command(ks, cmd)
    assert not ok and reason == "replayed_nonce"

def test_forged_signature_rejected():
    ks = KeyStore()
    cmd = sign_command(ks, "c1", "ac1", {"maneuver": "hold"}, "n1")
    cmd["payload"]["maneuver"] = "drop_profile"
    ok, reason = verify_command(ks, cmd)
    assert not ok and reason == "bad_signature"
