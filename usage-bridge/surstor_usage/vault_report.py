"""Explicit, interactive encrypted Vault usage upload. No background credential storage."""
import argparse
import base64
import getpass
import hashlib
import hmac
import http.cookiejar
import json
import os
import re
import sys
import time
import uuid
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, build_opener, HTTPCookieProcessor, HTTPRedirectHandler

from .model import validate, canonical, InvalidEvent


class WriteLimited(ValueError):
    pass


class VaultError(ValueError):
    """Safe error, never includes submitted values, response bodies, or local paths."""


def encode(value):
    return base64.urlsafe_b64encode(value).decode('ascii').rstrip('=')


def decode(value, size=None):
    if not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,100000}', value):
        raise VaultError('Invalid encrypted response.')
    raw = base64.urlsafe_b64decode(value + '=' * (-len(value) % 4))
    if encode(raw) != value or (size is not None and len(raw) != size):
        raise VaultError('Invalid encrypted response.')
    return raw


def derive(raw, vault_id, label):
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF
    return HKDF(algorithm=hashes.SHA256(), length=32, salt=vault_id.encode(), info=label.encode()).derive(raw)


def origin(value):
    parsed = urlsplit(value)
    if (parsed.username or parsed.password or parsed.query or parsed.fragment or parsed.path not in ('', '/')
            or not parsed.hostname or parsed.scheme != 'https' and not (parsed.scheme == 'http' and parsed.hostname in ('127.0.0.1', '::1'))):
        raise VaultError('Use an HTTPS origin without a path or credentials. HTTP is allowed only on loopback for tests.')
    return value.rstrip('/')


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise VaultError('The server redirected the request. Use its exact HTTPS origin.')


def usage_summary(event):
    """Only share reporting metrics. Date is UTC. The server hashes the retry ID per account."""
    row = validate(event)
    result = {key: row.get(key) for key in (
        'event_id', 'provider', 'model', 'integration', 'usage_status',
        'input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens')}
    result['occurred_at'] = row['occurred_at'][:10] + 'T00:00:00Z'
    if row['cost']:
        result['cost'] = {k: row['cost'][k] for k in ('currency', 'amount', 'kind')}
    return result


class VaultClient:
    def __init__(self, url):
        self.origin = origin(url)
        self.opener = build_opener(HTTPCookieProcessor(http.cookiejar.CookieJar()), NoRedirect())
        self.bound = {}
        self.keys = None
        self.counter = 0
        self.analytics = False

    def request(self, path, body):
        req = Request(self.origin + '/vault/' + path, data=canonical(body).encode(), method='POST',
                      headers={'Content-Type': 'application/json', 'Accept': 'application/json', 'Origin': self.origin, **self.bound})
        try:
            with self.opener.open(req, timeout=60) as response:
                raw = response.read(2 * 1024 * 1024 + 1)
                if len(raw) > 2 * 1024 * 1024:
                    raise VaultError('Response exceeds the safe size limit.')
                return json.loads(raw)
        except HTTPError as error:
            status = error.code
            error.close()
            if status == 429 and path == 'mcp' and body.get('params', {}).get('name') == 'surstor_store':
                raise WriteLimited() from None
            if status == 401 and 'Authorization' in self.bound:
                raise VaultError('Upload key rejected (401). Check for expiration or revocation.') from None
            if status == 401:
                raise VaultError('Authentication failed. Check your Vault email or username and password.') from None
            raise VaultError(f'Vault request failed (HTTP {status}). A save may already exist; rerun the reporter to check before retrying.') from None
        except URLError:
            raise VaultError('Could not reach the Vault. A save may already exist; rerun to check before retrying.') from None

    def login(self, username, password):
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM
        challenge = self.request('api/auth/challenge', {'username': username})
        if set(challenge) != {'version', 'vaultId', 'kdf'} or challenge['version'] != 1:
            raise VaultError('Unsupported Vault challenge.')
        vault_id = challenge['vaultId']
        if str(uuid.UUID(vault_id)) != vault_id:
            raise VaultError('Invalid Vault identifier.')
        kdf = challenge['kdf']
        if set(kdf) != {'name', 'iterations', 'salt'} or kdf['name'] != 'PBKDF2-SHA256' or kdf['iterations'] != 600000:
            raise VaultError('Unsupported password derivation.')
        base = hashlib.pbkdf2_hmac('sha256', password.encode(), decode(kdf['salt'], 32), 600000, 32)
        proof = encode(derive(base, vault_id, 'surstor/e2e/auth/v1'))
        session = self.request('api/auth/login', {'username': username, 'authProof': proof})
        self.analytics = session.get('usageAnalytics') is True
        envelope = session['keyEnvelope']
        if envelope['vaultId'] != vault_id or envelope['kdf'] != kdf or envelope['version'] != 1:
            raise VaultError('Account key envelope changed. Sign in again.')
        root = AESGCM(derive(base, vault_id, 'surstor/e2e/wrap/v1')).decrypt(
            decode(envelope['password']['iv'], 12), decode(envelope['password']['ciphertext'], 48),
            f'surstor/e2e/key/v1|{vault_id}|password'.encode())
        self.bound = {'X-CSRF-Token': session['csrfToken'], 'X-SurStor-Account': session['user']['id']}
        self.agent_seed = derive(root, vault_id, 'surstor/agent/recipient/v1')
        self.keys = (vault_id, derive(root, vault_id, 'surstor/e2e/content/v1'), derive(root, vault_id, 'surstor/e2e/session/v1'))

    def tool(self, name, args):
        self.counter += 1
        reply = self.request('mcp', {'jsonrpc': '2.0', 'id': self.counter, 'method': 'tools/call', 'params': {'name': name, 'arguments': args}})
        if reply.get('id') != self.counter or 'error' in reply or reply.get('result', {}).get('isError'):
            raise VaultError('Vault operation failed. Check existing records before retrying a save.')
        return reply['result']['structuredContent']

    def encrypt(self, event):
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM
        if not self.keys:
            raise VaultError('Unlock the Vault first.')
        vault_id, content_key, session_key = self.keys
        session = f"usage/{event['occurred_at'][:10]}/{event['event_id'][:2]}"
        payload = {'content': canonical({'format': 'surstor-usage/1', 'event': event}), 'contentType': 'tool-result',
                   'sessionId': session, 'agentId': event['integration'], 'modelVersion': event['model']}
        tag = encode(hmac.new(session_key, session.encode(), hashlib.sha256).digest())
        record_id = str(uuid.uuid4()); iv = os.urandom(12)
        aad = f'surstor/e2e/artifact/v1|{vault_id}|{record_id}|{tag}'.encode()
        wire = {'format': 'surstor-e2e/1', 'vaultId': vault_id, 'recordId': record_id, 'sessionTag': tag,
                'iv': encode(iv), 'ciphertext': encode(AESGCM(content_key).encrypt(iv, canonical(payload).encode(), aad))}
        return {'content': canonical(wire), 'contentType': 'text', 'sessionId': tag, 'agentId': 'encrypted-client'}

    def submission(self, event):
        args = self.encrypt(event)
        if self.analytics:
            args['usageSummary'] = usage_summary(event)
        return args

    def decrypt(self, record, expected_id):
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM
        if record['metadata']['cell2Id'] != expected_id:
            raise VaultError('Record identity failed authentication.')
        wire = json.loads(record['content'])
        if set(wire) != {'format', 'vaultId', 'recordId', 'sessionTag', 'iv', 'ciphertext'} or wire['format'] not in ('surstor-e2e/1','surstor-upload/1') or wire['vaultId'] != self.keys[0] or record['metadata']['sessionId'] != wire['sessionTag']:
            raise VaultError('Record identity failed authentication.')
        if str(uuid.UUID(wire['recordId'])) != wire['recordId']:
            raise VaultError('Invalid record identifier.')
        if wire['format'] == 'surstor-upload/1':
            from .agent import open_upload
            return {'content':canonical({'format':'surstor-usage/1', 'event':open_upload(wire, self.agent_seed)})}
        aad = f"surstor/e2e/artifact/v1|{wire['vaultId']}|{wire['recordId']}|{wire['sessionTag']}".encode()
        payload = json.loads(AESGCM(self.keys[1]).decrypt(decode(wire['iv'], 12), decode(wire['ciphertext']), aad))
        expected = encode(hmac.new(self.keys[2], payload['sessionId'].encode(), hashlib.sha256).digest())
        if not hmac.compare_digest(expected, wire['sessionTag']):
            raise VaultError('Record session failed authentication.')
        return payload

    def existing(self):
        found = {}; seen = set(); total = None; offset = 0
        while total is None or offset < total:
            page = self.tool('surstor_list', {'offset': offset, 'limit': 100})
            if page['total'] > 2000 or page['offset'] != offset or total is not None and total != page['total']:
                raise VaultError('Record list changed or exceeds pilot capacity. Retry after reporting stops.')
            total = page['total']
            if not page['items'] and offset < total:
                raise VaultError('Incomplete record list.')
            for item in page['items']:
                if item['id'] in seen:
                    raise VaultError('Record list changed. Retry after reporting stops.')
                seen.add(item['id'])
                payload = self.decrypt(self.tool('surstor_retrieve', {'id': item['id']}), item['id'])
                try:
                    content = json.loads(payload['content'])
                except (ValueError, TypeError):
                    continue
                if not isinstance(content, dict) or content.get('format') != 'surstor-usage/1':
                    continue
                if set(content) != {'format', 'event'}:
                    raise VaultError('An existing usage record is invalid.')
                event = validate(content['event']); value = canonical(event)
                old = found.get(event['event_id'])
                if old is not None and old != value:
                    raise VaultError('Conflicting event IDs already exist. Inspect the dashboard before reporting more.')
                found[event['event_id']] = value
            offset += len(page['items'])
        return found, total

    def upload(self, events):
        found, count = self.existing()
        fresh = {}
        for raw in events:
            event = validate(raw); event_id = event['event_id']; value = canonical(event)
            if event_id in found and found[event_id] != value or event_id in fresh and canonical(fresh[event_id]) != value:
                raise VaultError('An event_id has different metadata. Correct the file; nothing from this batch was saved.')
            if event_id not in found:
                fresh[event_id] = event
        if count + len(fresh) > 2000:
            raise VaultError('This import exceeds the pilot capacity of 2,000 records.')
        for event in fresh.values():
            try:
                self.tool('surstor_store', self.submission(event))
            except WriteLimited:
                print('Write limit reached. Resuming in one minute.', file=sys.stderr)
                time.sleep(61)
                self.tool('surstor_store', self.submission(event))
        return {'saved': len(fresh), 'skipped': len(events) - len(fresh)}

    def close(self):
        try:
            if self.bound:
                self.request('api/auth/logout', {})
        finally:
            self.keys = None; self.agent_seed = None; self.bound = {}; self.opener = None


def read_events(path):
    raw = Path(path).read_bytes()
    if len(raw) > 1048576:
        raise VaultError('The file must be at most 1 MiB.')
    text = raw.decode('utf-8-sig')
    try:
        data = json.loads(text); rows = data if isinstance(data, list) else [data]
    except ValueError:
        rows = [json.loads(line) for line in text.splitlines() if line.strip()]
    if not 1 <= len(rows) <= 1000:
        raise VaultError('Use between 1 and 1,000 events.')
    return [validate(row) for row in rows]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--url', required=True)
    parser.add_argument('--username', required=True, help='Verified email or Vault username')
    parser.add_argument('--file')
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    if not args.check and not args.file:
        parser.error('Provide --file or --check')
    client = None
    try:
        import cryptography  # noqa: F401
        if not sys.stdin.isatty():
            raise VaultError("Use an interactive terminal to enter your Vault password securely.")
        events = read_events(args.file) if args.file and not args.check else []
        client = VaultClient(args.url)
        client.login(args.username, getpass.getpass('Vault password (never uploaded): '))
        if args.check:
            print('Vault unlocked. Connection OK. No events written.')
        else:
            print(json.dumps(client.upload(events)))
    except ImportError:
        print('Install surstor-vault-report with its cryptography dependency.', file=sys.stderr)
        raise SystemExit(1)
    except (VaultError, InvalidEvent) as error:
        print(str(error), file=sys.stderr)
        raise SystemExit(1)
    except Exception:
        print('Reporting could not be confirmed. Check the file, connection and account. Rerun to check existing records before retrying.', file=sys.stderr)
        raise SystemExit(1)
    finally:
        if client:
            try: client.close()
            except Exception: print('Server logout could not be confirmed; the session expires automatically.', file=sys.stderr)


if __name__ == '__main__':
    main()
