# Vault browser client

React/TypeScript workspace for the account gateway in `../backend`. It includes
registration/login/recovery, browser encryption, artifact browsing, local search
and comparison, evidence verification, ciphertext export and key backup.

Run the complete application using the repository-root `docker compose up --build
--wait`, then open `http://127.0.0.1:18081/vault/`. The frontend image includes
its nginx proxy and expects the gateway on shared loopback port8090.

`npm test` runs the 23 client crypto/auth/transport tests. `npm run build` checks
TypeScript and builds static assets. Browser and restore workflows are described
in `../docs/development.md` and automated by the root scripts.

Client keys and decrypted records stay in memory. Do not add localStorage,
analytics payloads or server search that leaks plaintext. Protocol contract:
`../docs/e2e-protocol.md`. Account mode is the default and only packaged UI mode.
