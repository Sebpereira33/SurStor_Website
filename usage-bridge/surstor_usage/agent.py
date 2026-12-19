"""Upload-only SurStor connector. No account login and no remote key discovery."""
import argparse
import getpass
import hashlib
import hmac
import json
import os
import re
import sys
import uuid
from pathlib import Path

from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from .model import EVENT_SCHEMA, InvalidEvent, canonical, validate
from .vault_report import VaultClient, VaultError, WriteLimited, decode, derive, encode, usage_summary

ORIGIN = 'https://surstor-dashboard-surstor.testing.lt'
HOSTS = ('claude-code', 'codex', 'cursor', 'claude-desktop', 'custom')


def seal(event, token, vault, public):
    raw = canonical(validate(event)).encode()
    if len(raw) > 16384:
        raise InvalidEvent('Event exceeds 16 KiB.')
    # Identical submissions use a stable, key-specific retry ID. New ephemeral
    # keys and IVs for every attempt. Changed metadata reaches conflict detection.
    record = str(uuid.UUID(bytes=hmac.digest(token.encode(), raw, 'sha256')[:16], version=4))
    tag = encode(hashlib.sha256(f'{record}:{token}'.encode()).digest())
    ephemeral = X25519PrivateKey.generate()
    epk = ephemeral.public_key().public_bytes_raw()
    shared = ephemeral.exchange(X25519PublicKey.from_public_bytes(public))
    aad = f'surstor-upload/1|{vault}|{record}|{tag}|{encode(epk)}'
    iv = os.urandom(12)
    encrypted = AESGCM(derive(shared, vault, aad)).encrypt(iv, raw, aad.encode())
    wire = dict(format='surstor-upload/1', vaultId=vault, recordId=record,
                sessionTag=tag, iv=encode(iv), ciphertext=encode(epk + encrypted))
    return dict(content=canonical(wire), contentType='text', sessionId=tag, agentId='encrypted-client')


def open_upload(wire, seed):
    blob = decode(wire['ciphertext'])
    shared = X25519PrivateKey.from_private_bytes(seed).exchange(X25519PublicKey.from_public_bytes(blob[:32]))
    vault = wire['vaultId']
    aad = f"surstor-upload/1|{vault}|{wire['recordId']}|{wire['sessionTag']}|{encode(blob[:32])}"
    return validate(json.loads(AESGCM(derive(shared, vault, aad)).decrypt(
        decode(wire['iv'], 12), blob[32:], aad.encode())))


class Agent:
    def __init__(self, key, url=ORIGIN):
        parts = key.strip().split('.')
        if len(parts) != 3 or not re.fullmatch(r'ssu_[A-Za-z0-9_-]{43}', parts[0]):
            raise VaultError('Use the complete key from Connect & import.')
        self.token, self.vault, public = parts
        if str(uuid.UUID(self.vault)) != self.vault:
            raise VaultError('Invalid workspace identifier.')
        self.public = decode(public, 32)
        self.client = VaultClient(url)
        self.analytics = None
        self.client.bound = {'Authorization': 'Bearer ' + self.token}

    def check(self):
        data = self.client.request('mcp', {'jsonrpc':'2.0', 'id':1, 'method':'tools/list', 'params':{}})
        if [t['name'] for t in data['result']['tools']] != ['surstor_store']:
            raise VaultError('Expected a usage-only key.')
        self.analytics = data['result'].get('_meta', {}).get('surstor.net/usageSummary') is True
        notice = ' Administrators can see usage metrics.' if self.analytics else ''
        return 'Connected. Upload only. No test data saved.' + notice

    def report(self, event):
        if self.analytics is None:
            self.check()
        args = seal(event, self.token, self.vault, self.public)
        if self.analytics:
            args['usageSummary'] = usage_summary(event)
        result = self.client.tool('surstor_store', args)
        if result.get('accepted') is not True:
            raise VaultError('Upload not confirmed.')
        return 'Already reported.' if result['duplicate'] else 'Usage recorded.'


def credential_store():
    import keyring
    return keyring


def connect(host):
    key = os.getenv('SURSTOR_USAGE_KEY') or credential_store().get_password('surstor-usage', host)
    if not key:
        raise VaultError('No key configured. Run surstor-agent setup ' + host)
    return Agent(key)


def safe_error(exc):
    if isinstance(exc, WriteLimited):
        return 'Rate limit reached. Retry after a minute.'
    if isinstance(exc, (VaultError, InvalidEvent)):
        return str(exc)
    return 'Could not complete reporting. Check the key, local credential store, host settings and network.'


TOOLS = [
    dict(name='surstor_check_connection', description='Check upload authorization without saving data.',
         inputSchema={'type':'object', 'properties':{}, 'additionalProperties':False}),
    dict(name='surstor_report_usage', description='Submit measured model usage only. Never send prompts, paths, keys or outputs. Include cache in input. Reuse the event UUID on retries.',
         inputSchema=EVENT_SCHEMA),
]


def serve(host):
    for line in sys.stdin:
        try:
            request = json.loads(line)
            if not isinstance(request, dict) or 'id' not in request:
                continue
            reply = {'id':request['id'], 'jsonrpc':'2.0'}
            method = request.get('method')
            params = request.get('params') or {}
            if method == 'initialize':
                protocols = ('2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25')
                version = params.get('protocolVersion')
                reply['result'] = dict(protocolVersion=version if version in protocols else protocols[-1],
                                      capabilities={'tools':{}}, serverInfo={'name':'surstor-usage','version':'0.2.0'})
            elif method == 'ping':
                reply['result'] = {}
            elif method == 'tools/list':
                reply['result'] = {'tools':TOOLS}
            elif method == 'tools/call' and params.get('name') in {t['name'] for t in TOOLS}:
                try:
                    args = params.get('arguments', {})
                    if params['name'] == 'surstor_check_connection':
                        if args != {}:
                            raise InvalidEvent('Connection check takes no arguments.')
                        message = connect(host).check()
                    else:
                        message = connect(host).report(validate(args))
                    failed = False
                except Exception as exc:
                    message, failed = safe_error(exc), True
                reply['result'] = {'content':[{'type':'text','text':message}], 'isError':failed}
            else:
                reply['error'] = {'code':-32601,'message':'Method or tool unavailable.'}
        except Exception:
            reply = {'jsonrpc':'2.0','id':None,'error':{'code':-32600,'message':'Invalid request.'}}
        print(json.dumps(reply), flush=True)


def main():
    parser = argparse.ArgumentParser(description='SurStor upload-only usage connector')
    parser.add_argument('action', choices=('setup','check','report','mcp','hook','remove-hook'))
    parser.add_argument('host', choices=HOSTS)
    parser.add_argument('--file', type=Path)
    args = parser.parse_args()
    try:
        if args.action == 'mcp':
            serve(args.host)
            return
        if args.action == 'setup':
            if not sys.stdin.isatty():
                raise VaultError('Run setup in an interactive terminal.')
            key = getpass.getpass('Paste your upload-only API key (hidden): ').strip()
            print(Agent(key).check())
            credential_store().set_password('surstor-usage', args.host, key)
            if args.host in ('claude-code','codex'):
                from .collector import install
                install(args.host)
                print('Stop hooks installed for this user. Restart the tool and approve the hooks if prompted.')
            else:
                print('Key saved. Register the local MCP command shown in Connect & import.')
        elif args.action == 'hook':
            from .collector import collect
            collect(args.host, json.loads(sys.stdin.read(8 * 1024 * 1024)), lambda: connect(args.host))
        elif args.action == 'remove-hook':
            from .collector import install
            install(args.host, remove=True)
            print('Removed SurStor hooks. Revoke the key in the dashboard to disable uploads.')
        elif args.action == 'check':
            print(connect(args.host).check())
        elif args.action == 'report' and args.file:
            client = connect(args.host)
            with args.file.open(encoding='utf-8') as source:
                for line in source:
                    if line.strip():
                        print(client.report(json.loads(line)))
        else:
            parser.error('report requires --file with one event per line')
    except Exception as exc:
        print(safe_error(exc), file=sys.stderr)
        return 1
