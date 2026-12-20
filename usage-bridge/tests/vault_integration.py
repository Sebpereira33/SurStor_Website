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
    username = 'python-' + seed[:12] + '@example.com'; password = 'synthetic-' + seed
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
    # Simple mode has its own key and accepts measured metadata only.
    simple_token = reopened.request('api/auth/simple-keys', {'name':'Remote test','publicKey':encode(public)})['token']
    remote = VaultClient(URL)
    remote.bound = {'Authorization':'Bearer ' + simple_token}
    def rpc(method, params, client=remote, path='api/usage-mcp'):
        return client.request(path, {'jsonrpc':'2.0', 'id':1, 'method':method, 'params':params})['result']
    def denied(client, path):
        try: rpc('tools/list', {}, client, path)
        except VaultError as error:
            # VaultClient translates cookie-based 401s into a login error.
            expected = 'Upload key rejected (401)' if 'Authorization' in client.bound else 'Authentication failed.'
            assert str(error).startswith(expected)
        else: raise AssertionError('Incorrect credential accepted')
    denied(remote, 'mcp')
    denied(agent.client, 'api/usage-mcp')
    denied(reopened, 'api/usage-mcp')
    denied(VaultClient(URL), 'api/usage-mcp')
    tampered = VaultClient(URL)
    tampered.bound = {'Authorization':'Bearer ' + simple_token.split('.')[0] + '.' + encode(os.urandom(32))}
    denied(tampered, 'api/usage-mcp')
    assert rpc('initialize', {'protocolVersion':'2025-11-25','capabilities':{},'clientInfo':{'name':'test','version':'1'}})['serverInfo']['name'] == 'surstor-usage'
    assert {t['name'] for t in rpc('tools/list', {'_meta':{}})['tools']} == {'surstor_check_connection','surstor_report_usage'}
    assert not rpc('tools/call', {'name':'surstor_check_connection'})['isError']
    for name in ('surstor_list', 'surstor_store', 'surstor_export'):
        try: rpc('tools/call', {'name':name, 'arguments':{}})
        except VaultError as error: assert '403' in str(error)
        else: raise AssertionError('Simple key could access vault tools')
    measured = {**event, 'event_id':str(uuid.uuid4()), 'model':'remote-simple-test', 'integration':'remote-mcp'}
    def report(fields):
        return rpc('tools/call', {'name':'surstor_report_usage', 'arguments':fields, '_meta':{'progressToken':1}})
    for invalid in ({'prompt':'never-echo'}, {'input_tokens':1}, {'output_tokens':-1}, {'model':'ssm_never-echo'},
                    {'usage_status':'estimated'}, {'usage_source':'invalid'}, {'occurred_at':'2999-01-01T00:00:00Z'},
                    {'cost':{**event['cost'], 'notes':'never-echo'}}):
        error = report({**measured, **invalid})
        assert error['isError'] and 'never-echo' not in json.dumps(error)
    assert reopened.tool('surstor_list', {})['total'] == 2
    minimal = {k:v for k,v in measured.items() if k not in ('version','usage_status')}
    assert report(minimal)['structuredContent'] == {'accepted':True,'duplicate':False}
    assert report(measured)['structuredContent'] == {'accepted':True,'duplicate':True}
    assert reopened.upload([measured]) == {'saved':0,'skipped':1}
    assert reopened.tool('surstor_list', {})['total'] == 3
    print('PASS: remote MCP, scoped credentials, validation, encryption and idempotent retries.')
    reopened.close()
    other_username = 'other-' + uuid.uuid4().hex[:12] + '@example.com'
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
