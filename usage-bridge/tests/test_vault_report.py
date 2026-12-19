import json
import unittest
import uuid
from unittest.mock import patch
from surstor_vault.vault_report import VaultClient, VaultError, encode, derive, origin
from surstor_vault.model import validate


def sample(**extra):
    return validate(dict(version=1, event_id='12345678-1234-4321-8123-123456789012', occurred_at='2026-01-01T00:00:00Z',
                         provider='test', model='private-model-71', integration='test-agent', usage_source='manual',
                         usage_status='reported', input_tokens=100, output_tokens=20, **extra))


class VaultReporterTests(unittest.TestCase):
    def client(self):
        client = VaultClient('https://example.test')
        vault_id = str(uuid.uuid4()); root = bytes(range(32))
        client.keys = (vault_id, derive(root, vault_id, 'surstor/e2e/content/v1'), derive(root, vault_id, 'surstor/e2e/session/v1'))
        return client

    def test_usage_summary_is_separate_and_limited_to_enabled_hosts(self):
        event = sample(session_id=str(uuid.uuid4()), project_id=str(uuid.uuid4()),
                       cost=dict(currency='USD', kind='estimated', amount='0.42', pricing_version='internal-1'))
        client = self.client()
        self.assertNotIn('usageSummary', client.submission(event))
        client.analytics = True
        args = client.submission(event)
        row = args.pop('usageSummary')
        self.assertEqual(row['cost'], dict(currency='USD', kind='estimated', amount='0.420000'))
        self.assertEqual(row['input_tokens'], event['input_tokens'])
        self.assertTrue(row['occurred_at'].endswith('T00:00:00Z'))
        self.assertFalse({'session_id', 'project_id', 'usage_source'} & row.keys())
        self.assertNotIn(event['model'], json.dumps(args))

    def test_encryption_round_trip(self):
        client = self.client(); event = sample(); wire = client.encrypt(event)
        self.assertNotIn('private-model-71', json.dumps(wire)); self.assertNotIn('input_tokens', json.dumps(wire))
        record = {'content': wire['content'], 'metadata': {'cell2Id': 'id', 'sessionId': wire['sessionId']}}
        result = client.decrypt(record, 'id')
        self.assertEqual(json.loads(result['content'])['event'], event)
        with self.assertRaises(VaultError): client.decrypt(record, 'another-id')
        with self.assertRaises(Exception): self.client().decrypt(record, 'id')

    def test_identical_retries_skip_and_conflicts_fail_before_any_write(self):
        from surstor_vault.model import canonical
        client = self.client(); event = sample()
        with patch.object(client, 'existing', return_value=({event['event_id']: canonical(event)}, 1)), patch.object(client, 'tool') as call:
            self.assertEqual(client.upload([event]), {'saved': 0, 'skipped': 1}); call.assert_not_called()
            changed = dict(event, output_tokens=21)
            with self.assertRaises(VaultError): client.upload([changed])
            call.assert_not_called()

    def test_url_security(self):
        for url in ['http://example.test', 'https://user:pass@example.test', 'https://example.test/path', 'https://example.test/?token=x']:
            with self.assertRaises(VaultError): origin(url)
        self.assertEqual(origin('http://127.0.0.1:18081/'), 'http://127.0.0.1:18081')

    def test_no_token_or_password_fields_in_store(self):
        wire = self.client().encrypt(sample())
        self.assertEqual(set(wire), {'content', 'contentType', 'sessionId', 'agentId'})
        self.assertEqual(wire['agentId'], 'encrypted-client')


if __name__ == '__main__': unittest.main()
