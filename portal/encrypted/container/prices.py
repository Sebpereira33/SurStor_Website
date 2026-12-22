"""Collect public text rates. No access to events, credentials or user identifiers is needed."""
import json
import os
import re
import sys
import tempfile
from datetime import date, datetime, timezone
from decimal import Decimal
from pathlib import Path
from urllib.request import Request, urlopen

LITE = 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json'
MODELS = 'https://models.dev/api.json'
PROVIDERS = {'openai': 'openai', 'anthropic': 'anthropic', 'gemini': 'google',
             'moonshot': 'moonshotai',
             'deepseek': 'deepseek', 'xai': 'xai', 'mistral': 'mistral', 'groq': 'groq'}
FIELDS = {'input': 'input_cost_per_token', 'output': 'output_cost_per_token',
          'cache_read': 'cache_read_input_token_cost', 'cache_write': 'cache_creation_input_token_cost'}
OUTPUT = Path('/data/pricing/catalog.json')
SEED = Path(__file__).with_name('prices.json')


def fetch(url):
    request = Request(url, headers={'User-Agent':'SurStor-PriceSync/1.0 (+https://www.surstor.net/)', 'Accept':'application/json'})
    with urlopen(request, timeout=25) as response:
        if not response.geturl().startswith('https://'):
            raise ValueError('Insecure pricing feed')
        return json.loads(response.read(32 * 1024 * 1024), parse_float=Decimal)


def rates(primary, comparison, suffix=''):
    # Store integer microdollars per million tokens. Never treat an absent cache rate as free.
    result = {}
    for field, source in FIELDS.items():
        value = primary.get(source + suffix)
        check = comparison.get(field)
        if value is None or check is None:
            if field.startswith('cache_'):
                continue
            raise ValueError('Missing rate')
        units = Decimal(str(value)) * 10**12
        if units != Decimal(str(check)) * 10**6 or units != int(units) or not 0 <= units <= 10**10:
            raise ValueError('Rate mismatch or invalid units')
        result[field] = int(units)
    if not result['input'] or not result['output']:
        raise ValueError('Unavailable standard text rate')
    return result


def normalize(lite, models, today):
    table = {}
    for raw, entry in lite.items():
        if not isinstance(entry, dict) or entry.get('mode') not in ('chat', 'responses'):
            continue
        slug = entry.get('litellm_provider')
        provider = PROVIDERS.get(slug)
        if not provider:
            continue
        name = raw.removeprefix(slug + '/')
        if not re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,127}', name) or re.search(
                r'image|audio|tts|realtime|live-|deep-research|vision|computer-use', name):
            continue
        model = models.get(provider, {}).get('models', {}).get(name)
        if not model or (model.get('release_date') or '') > today:
            continue
        try:
            comparison = model['cost']
            tiers = [{'above': 0, **rates(entry, comparison)}]
            thresholds = {int(m[1])*1000 for k in entry
                          if (m := re.fullmatch(r'input_cost_per_token_above_(\d+)k_tokens', k))}
            # Do not silently apply a short-context rate past an unsupported threshold.
            if not comparison.get('tiers') and comparison.get('context_over_200k'):
                comparison = {**comparison, 'tiers': [
                    {'tier': {'type':'context', 'size':200000}, **comparison['context_over_200k']}]}
            for block in comparison.get('tiers', []):
                size = block['tier']['size']
                if block['tier']['type'] != 'context' or size not in thresholds:
                    raise ValueError('Unsupported context tier')
                thresholds.remove(size)
                tiers.append({'above': size, **rates(entry, block, f'_above_{size//1000}k_tokens')})
            if thresholds:
                continue
            table[provider + '/' + name] = sorted(tiers, key=lambda t: t['above'])
        except (ArithmeticError, ValueError, TypeError, KeyError):
            continue
    return dict(sorted(table.items()))


def update(previous, table, today):
    if len(table) < 20 or any(not any(k.startswith(p + '/') for k in table)
                              for p in ('openai', 'anthropic', 'google')):
        raise ValueError('Incomplete pricing feed')
    versions = previous['versions']
    if versions and (today < previous['checked'] or len(table) < len(versions[-1]['rates']) * .8):
        raise ValueError('Stale or incomplete catalog')
    # Preserve the first observation of each UTC day and never backdate a new rate.
    if previous.get('checked') == today:
        return previous
    gap = versions and (date.fromisoformat(today) - date.fromisoformat(previous['checked'])).days > 1
    if not versions or gap or versions[-1]['rates'] != table:
        if versions:
            versions = [*versions[:-1], {**versions[-1], 'through':previous['checked']}]
        versions = [*versions, {'from': today, 'rates': table}]
    return {'checked':today, 'versions':versions}


def save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode='w', dir=path.parent, delete=False, encoding='utf8') as out:
        json.dump(data, out, separators=(',', ':'), allow_nan=False)
        out.write('\n')
        out.flush()
        os.fsync(out.fileno())
    os.replace(out.name, path)


def sync():
    today = datetime.now(timezone.utc).date().isoformat()
    current = json.loads((OUTPUT if OUTPUT.exists() else SEED).read_text())
    if not OUTPUT.exists():
        save(OUTPUT, current)
    if current['checked'] < today:
        table = normalize(fetch(LITE), fetch(MODELS), today)
        save(OUTPUT, update(current, table, today))
    elif current['checked'] == today and current['versions'][-1]['from'] == today:
        # A deployment can add coverage after today's sync. Only fill missing
        # keys for a single day, without rewriting prices already observed.
        seed = json.loads(SEED.read_text())
        if seed['checked'] == today:
            rates = current['versions'][-1]['rates']
            additions = seed['versions'][-1]['rates']
            if additions.keys() - rates.keys():
                current['versions'][-1]['rates'] = {**additions, **rates}
                save(OUTPUT, current)


if __name__ == '__main__':
    try:
        sync()
    except Exception as error:
        print('Keeping last validated public prices:', type(error).__name__, file=sys.stderr)
        sys.exit(1)
