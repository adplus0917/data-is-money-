// Test helper: overwrite one staging object with different bytes, to
// prove the ingest worker catches a checksum mismatch between what the
// pull recorded (sha256_upload) and what staging actually holds.
// Usage (with STAGING_* env sourced): node tests/door1/tamper.js <staging-key>
const s3 = require("../../vault/lib/s3");
(async () => {
  const key = process.argv[2];
  if (!key) { console.error("usage: tamper.js <staging-key>"); process.exit(2); }
  await s3.need("staging").put(key, Buffer.from("TAMPERED — these bytes are not what the seller sent.\n"));
  console.log("tampered staging object:", key);
})().catch((e) => { console.error(e.message); process.exit(1); });
