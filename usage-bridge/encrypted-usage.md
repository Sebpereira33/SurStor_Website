# Encrypted usage reporting

Create a new workspace on the dashboard and save the recovery code privately.
Existing email logins and device tokens are retired. Start with an empty account.

## Browser

Select **Connect & import**, choose JSON or JSON Lines, check the number of
events and select **Encrypt and save**. Import only the usage fields described
in [the event contract](event-contract.md). Omit prompts, tool arguments,
responses and credentials. Each request needs a stable UUID. Include cache reads
and writes in the input count. Missing prices are excluded from totals.

## Interactive Python reporter

From a trusted terminal with Python 3.11 or later, install the reporter from the
website source. Use the exact HTTPS origin that serves your dashboard. Do not add
the /vault/ path to the origin.

```sh
python3 -m pip install "https://github.com/Sebpereira33/SurStor_Website/archive/refs/heads/main.zip#subdirectory=usage-bridge"
surstor-vault-report --url https://surstor-dashboard-surstor.testing.lt --username YOUR_USERNAME --check
surstor-vault-report --url https://surstor-dashboard-surstor.testing.lt --username YOUR_USERNAME --file usage.json
```

The terminal prompts for the password. It authenticates using a derived proof,
unlocks your encryption keys locally and encrypts each event before upload.
Never place your password or recovery code in an agent configuration. The
reporter uses the Vault gateway. Automatic collection and the old upload token
endpoint are unavailable. Export a usage file from your tools first.

Identical retries are skipped. Correct conflicting IDs before reimporting.
Use a single uploader per account. Simultaneous imports can leave duplicate
encrypted records even though the dashboard deduplicates totals.
Records are permanent in this release. The pilot supports up to 2,000 records
per account and 1,000 events per file (1 MiB). The server can see usernames,
request times, encrypted record sizes and opaque session identifiers.
