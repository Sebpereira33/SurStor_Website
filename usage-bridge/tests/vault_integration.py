"""Independent encryption client against the disposable loopback test service only."""
import hashlib
import json
import os
import uuid
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from surstor_vault.vault_report import VaultClient, VaultError, derive, encode
from surstor_vault.model import validate

URL = 'http://127.0.0.1:18081'


def register(username, password):
    client = VaultClient(URL)
    vault_id = str(uuid.uuid4()); root = os.urandom(32); recovery = os.urandom(32); salt = os.urandom(32)
    base = hashlib.pbkdf2_hmac('sha256', password.encode(), salt, 600000, 32)
    def wrap(key, purpose):
        iv = os.urandom(12)
        return {'iv': encode(iv), 'ciphertext': encode(AESGCM(key).encrypt(iv, root, f'surstor/e2e/key/v1|{vault_id}|{purpose}'.encode()))}
    envelope = {'version': 1, 'vaultId': vault_id, 'kdf': {'name': 'PBKDF2-SHA256', 'iterations': 600000, 'salt': encode(salt)},
                'password': wrap(derive(base, vault_id, 'surstor/e2e/wrap/v1'), 'password'),
                'recovery': wrap(derive(recovery, vault_id, 'surstor/e2e/recovery-wrap/v1'), 'recovery')}
    session = client.request('api/auth/register', {'username': username, 'authProof': encode(derive(base, vault_id, 'surstor/e2e/auth/v1')),
          'recoveryAuthProof': encode(derive(recovery, vault_id, 'surstor/e2e/recovery-auth/v1')), 'keyEnvelope': envelope})
    client.bound = {'X-CSRF-Token': session['csrfToken'], 'X-SurStor-Account': session['user']['id']}
    client.close()


def main():
    seed = os.environ.get('SYNTHETIC_ID') or uuid.uuid4().hex
    username = 'python-' + seed[:12]; password = 'synthetic-' + seed
    register(username, password)
    client = VaultClient(URL); client.login(username, password)
    event = validate({'version': 1, 'event_id': str(uuid.uuid4()), 'occurred_at': '2026-01-01T00:00:00Z', 'provider': 'test',
       'model': 'python-encrypted-model', 'integration': 'python-test', 'usage_source': 'manual', 'usage_status': 'reported',
       'input_tokens': 1234, 'output_tokens': 99, 'cache_read_tokens': 1000, 'cache_write_tokens': 100,
       'cost': {'amount': '0.123456', 'currency': 'USD', 'kind': 'provider_reported', 'pricing_version': None}})
    assert client.upload([event]) == {'saved': 1, 'skipped': 0}
    assert client.upload([event]) == {'saved': 0, 'skipped': 1}
    try: client.upload([{**event, 'output_tokens': 100}])
    except VaultError: pass
    else: raise AssertionError('Changed payload accepted under the same ID')
    rows = client.tool('surstor_list', {'limit': 100, 'offset': 0})
    record_id = rows['items'][0]['id']
    assert rows['total'] == 1
    raw = client.tool('surstor_retrieve', {'id': record_id})
    assert 'python-encrypted-model' not in json.dumps(raw)
    assert json.loads(client.decrypt(raw, record_id)['content'])['event'] == event
    client.close()
    reopened = VaultClient(URL); reopened.login(username, password)
    assert reopened.upload([event]) == {'saved': 0, 'skipped': 1}
    from surstor_vault.agent import Agent, X25519PrivateKey
    public = X25519PrivateKey.from_private_bytes(reopened.agent_seed).public_key().public_bytes_raw()
    token = reopened.request('api/auth/upload-keys', {'name':'Codex test'})['token']
    agent = Agent('.'.join([token, reopened.keys[0], encode(public)]), URL)
    assert 'Connected' in agent.check()
    reported = {**event, 'event_id': str(uuid.uuid4()), 'model':'agent-upload-test',
                'session_id': str(uuid.uuid4()), 'integration':'codex'}
    assert agent.report(reported) == 'Usage recorded.'
    assert agent.report(reported) == 'Already reported.'
    try: agent.client.tool('surstor_list', {})
    except VaultError as error: assert '403' in str(error)
    else: raise AssertionError('Upload key could read history')
    assert reopened.upload([reported]) == {'saved':0,'skipped':1}
    assert reopened.tool('surstor_list', {})['total'] == 2
    reopened.close()
    other_username = 'other-' + uuid.uuid4().hex[:12]
    register(other_username, password)
    other = VaultClient(URL); other.login(other_username, password)
    assert other.tool('surstor_list', {'limit': 100, 'offset': 0})['total'] == 0
    try:
        result = other.tool('surstor_retrieve', {'id': record_id})
        assert result.get('content') is None
    except VaultError: pass
    other.close()
    print('PASS: independent encrypted reporter, retries, conflicts, re-login and tenant isolation.')


if __name__ == '__main__': main()
