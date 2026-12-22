import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import prices


class CatalogTest(unittest.TestCase):
    def test_moonshot_requires_matching_usd_rates_including_cache(self):
        primary = {'litellm_provider':'moonshot', 'mode':'chat', 'input_cost_per_token':2e-6,
                   'output_cost_per_token':1e-5, 'cache_read_input_token_cost':2e-7}
        lite = {'moonshot/kimi-k3.1-pro':primary}
        cost = {'input':2, 'output':10, 'cache_read':0.2}
        models = {'moonshotai':{'models':{'kimi-k3.1-pro':{'cost':cost}}}}
        self.assertEqual(prices.normalize(lite, models, '2026-12-22'),
                         {'moonshotai/kimi-k3.1-pro':[{'above':0,'input':2000000,
                                                       'output':10000000,'cache_read':200000}]})
        cost['cache_read'] = 0.3
        self.assertEqual(prices.normalize(lite, models, '2026-12-22'), {})

    def test_same_day_deployment_only_adds_missing_rates(self):
        day = prices.datetime.now(prices.timezone.utc).date().isoformat()
        def catalog(start, rates):
            return {'checked':day, 'versions':[{'from':start, 'rates':rates}]}
        with tempfile.TemporaryDirectory() as folder:
            target, seed = Path(folder)/'current.json', Path(folder)/'seed.json'
            prices.save(seed, catalog(day, {'old':2, 'moonshotai/kimi-k3':3}))
            with patch.object(prices, 'OUTPUT', target), patch.object(prices, 'SEED', seed):
                prices.save(target, catalog(day, {'old':1}))
                prices.sync()
                self.assertEqual(json.loads(target.read_text()), catalog(day, {'old':1, 'moonshotai/kimi-k3':3}))
                previous = catalog('2026-01-01', {'old':1})
                prices.save(target, previous)
                prices.sync()
                self.assertEqual(json.loads(target.read_text()), previous)

    def test_rates_use_consistent_units_and_exclude_disagreements(self):
        primary = {'litellm_provider':'openai', 'mode':'chat', 'input_cost_per_token':2.5e-6,
                   'output_cost_per_token':15e-6, 'cache_read_input_token_cost':2.5e-7}
        model = {'cost':{'input':2.5, 'output':15, 'cache_read':0.25}}
        models = {'openai':{'models':{'demo':model}}}
        def read():
            return prices.normalize({'demo':primary}, models, '2026-12-15')
        self.assertEqual(read()['openai/demo'][0],
                         {'above':0,'input':2500000,'output':15000000,'cache_read':250000})
        model['cost']['input'] = 25
        self.assertEqual(read(), {})
        model['cost']['input'] = 2.5
        primary['input_cost_per_token_above_200k_tokens'] = 5e-6
        self.assertEqual(read(), {})

    def test_daily_versions_and_outage(self):
        seed = Path(__file__).resolve().parents[3]/'src/analytics/prices.json'
        initial = json.loads(seed.read_text())
        rates = initial['versions'][0]['rates']
        previous = {'versions':[{'from':'2025-01-01','rates':rates}], 'checked':'2025-01-01'}
        same = prices.update(previous, rates, '2025-01-02')
        self.assertEqual(len(same['versions']), 1)
        changed = prices.update(same, {**rates, 'openai/example':rates['openai/gpt-5.4']}, '2025-01-03')
        self.assertEqual(len(changed['versions']), 2)
        self.assertEqual(changed['versions'][0], {**previous['versions'][0], 'through':'2025-01-02'})
        after_outage = prices.update(previous, rates, '2025-01-05')
        self.assertEqual(after_outage['versions'][0]['through'], '2025-01-01')
        self.assertRaises(ValueError, prices.update, changed, {}, '2025-01-04')
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder)/'prices.json'
            prices.save(target, previous)
            with patch.object(prices, 'OUTPUT', target), patch.object(prices, 'fetch', side_effect=TimeoutError):
                self.assertRaises(TimeoutError, prices.sync)
            self.assertEqual(json.loads(target.read_text()), previous)
