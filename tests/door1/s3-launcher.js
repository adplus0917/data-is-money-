// s3-launcher.js — s3rver on :4568, same config as tests/vault/s3.js
// (same port, same data dir /tmp/dp-s3data) EXCEPT the bind address:
// tests/vault/s3.js binds "localhost", which on this machine resolves to
// ::1 only — while tests/vault/env.sh's vi() points the VIEWING role at
// http://127.0.0.1:4568, so every viewing-bucket call was refused.
// Binding "::" (dual-stack) serves both 127.0.0.1 and ::1 clients.
// s3rver itself is resolved from tests/door1/node_modules (NODE_PATH or
// the mirror layout — start-local.sh runs this file from tests/door1).
const S3rver = require("s3rver");
new S3rver({ port: 4568, address: "::", silent: true, directory: require("os").tmpdir() + "/dp-s3data" })
  .run().then(() => console.log("s3rver on 4568 (dual-stack)"));
