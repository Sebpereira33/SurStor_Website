import json
import os
import tempfile
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey
from cryptography.exceptions import InvalidTag
from surstor_vault.agent import Agent, open_upload, seal, serve
from surstor_vault.collector import collect, install, event
from surstor_vault.vault_report import VaultError, encode

STAMP = '2026-01-01T00:00:00Z'


class AgentTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        env = patch.dict(os.environ, {'CLAUDE_CONFIG_DIR':str(self.root), 'CODEX_HOME':str(self.root)})
        env.start()
        self.addCleanup(env.stop)
        self.rows = []
        self.path = self.root/'test.jsonl'

    def report(self, row):
        self.rows.append(row)

    def run_hook(self, host):
        return collect(host, dict(hook_event_name='Stop', session_id='private-session',
                                  transcript_path=str(self.path)), lambda:self, self.root/'state')

    def test_claude_counts_and_checkpoint(self):
        with self.path.open('w') as f:
            for i in range(10):
                for count in (1,7):
                    print(json.dumps(dict(type='assistant',requestId=f'req-{i}',timestamp=STAMP,
                        message=dict(content='a private answer',model='claude-test',
                        usage=dict(input_tokens=3,cache_read_input_tokens=4,
                                   cache_creation_input_tokens=2,output_tokens=count)))),file=f)
        self.assertEqual(self.run_hook('claude-code'),10)
        self.assertEqual(self.run_hook('claude-code'),0)
        self.assertEqual([sum(r[k] for r in self.rows) for k in
          ('input_tokens','output_tokens','cache_read_tokens','cache_write_tokens')],[90,70,40,20])
        self.assertNotIn('private',json.dumps(self.rows))
        self.assertNotIn('private',next((self.root/'state').glob('*')).read_text())

    def test_codex_duplicate_total_and_cache(self):
        with self.path.open('w') as f:
            print(json.dumps(dict(type='turn_context',payload=dict(model='gpt-test'))),file=f)
            for total in (110,110,220):
                print(json.dumps(dict(type='event_msg',timestamp=STAMP,payload=dict(type='token_count',
                    info=dict(last_token_usage=dict(input_tokens=100,cached_input_tokens=90,output_tokens=10),
                              total_token_usage=dict(total_tokens=total))))),file=f)
        self.assertEqual(self.run_hook('codex'),2)
        self.assertEqual(self.rows[0]['input_tokens'],100)
        self.assertEqual(self.rows[0]['cache_read_tokens'],90)
        self.assertIsNone(self.rows[0]['cost'])
        self.assertEqual(self.run_hook('codex'),0)

    def test_failed_delivery_resumes_after_last_ack(self):
        with self.path.open('w') as f:
            for i in range(3):
                print(json.dumps(dict(type='assistant',requestId=str(i),timestamp=STAMP,
                    message=dict(model='claude-test',usage=dict(input_tokens=1,output_tokens=2)))),file=f)
        with patch.object(self,'report',side_effect=[None,VaultError('Offline')]):
            with self.assertRaises(VaultError):
                self.run_hook('claude-code')
        self.assertEqual(self.run_hook('claude-code'),2)
        self.assertEqual(self.run_hook('claude-code'),0)

    def test_preserves_other_hooks(self):
        config = self.root/'settings.json'
        old = {'hooks':{'Stop':[{'hooks':[{'type':'command','command':'my-existing-hook'}]}]}, 'other':True}
        config.write_text(json.dumps(old))
        with patch('shutil.which', return_value='/tools/my bin/surstor-agent'):
            install('claude-code')
            install('claude-code')
            self.assertEqual(len(json.loads(config.read_text())['hooks']['Stop']),2)
            install('claude-code',remove=True)
        self.assertEqual(json.loads(config.read_text()),old)

    def test_agent_ciphertext(self):
        seed = os.urandom(32)
        pub = X25519PrivateKey.from_private_bytes(seed).public_key().public_bytes_raw()
        vault = str(uuid.uuid4())
        token = 'ssu_' + encode(os.urandom(32))
        row = event('codex', str(uuid.uuid4()),'request',STAMP,'gpt-private',dict(input_tokens=41,output_tokens=10))
        first = seal(row, token, vault, pub)
        second = seal(row, token, vault, pub)
        self.assertEqual(first['sessionId'],second['sessionId'])
        self.assertNotEqual(first['content'],second['content'])
        self.assertNotIn('gpt-private',first['content'])
        wire = json.loads(first['content'])
        self.assertEqual(open_upload(wire,seed),row)
        with self.assertRaises(InvalidTag):
            open_upload(wire,os.urandom(32))
        with self.assertRaises(InvalidTag):
            open_upload({**wire,'recordId':str(uuid.uuid4())},seed)
        with self.assertRaises(VaultError):
            Agent('sst_' + token[4:] + '.' + vault + '.' + encode(pub))

    def test_mcp(self):
        import io
        lines = [dict(id=1,method='initialize'),dict(id=2,method='tools/list'),
            dict(id=3,method='tools/call',params=dict(name='surstor_report_usage',arguments={'prompt':'sensitive'}))]
        with patch('sys.stdin',io.StringIO('\n'.join(map(json.dumps,lines)))), patch('sys.stdout',new_callable=io.StringIO) as out:
            serve('custom')
        self.assertNotIn('sensitive',out.getvalue())
        replies = [json.loads(line)['result'] for line in out.getvalue().splitlines()]
        self.assertEqual(len(replies[1]['tools']),2)
        self.assertTrue(replies[2]['isError'])
