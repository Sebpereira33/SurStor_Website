"""Opt-in local transcript readers. Persist offsets and hashes, never conversations."""
import hashlib
import json
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import tempfile
import uuid
from decimal import Decimal

from .model import validate, identifier
from .vault_report import VaultError


def atomic(path, data):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with tempfile.NamedTemporaryFile('w', dir=path.parent, delete=False, encoding='utf-8') as f:
        json.dump(data, f, indent=2)
        f.write('\n')
    os.replace(f.name, path)


def home(host):
    if host == 'codex':
        return Path(os.getenv('CODEX_HOME') or Path.home() / '.codex')
    if host == 'claude-code':
        return Path(os.getenv('CLAUDE_CONFIG_DIR') or Path.home() / '.claude')
    raise VaultError('Automatic collection supports Claude Code and Codex.')


def install(host, remove=False):
    path = home(host) / ('hooks.json' if host == 'codex' else 'settings.json')
    if path.is_symlink():
        raise VaultError('Settings are symlinked. Configure the Stop hook manually.')
    exe = shutil.which('surstor-agent')
    if not exe:
        raise VaultError('Add surstor-agent to your PATH before installing hooks.')
    args = [str(Path(exe).absolute()), 'hook', host]
    command = subprocess.list2cmdline(args) if os.name == 'nt' else shlex.join(args)
    if os.name == 'nt' and host == 'claude-code':
        command = "& '" + args[0].replace("'", "''") + "' hook claude-code"
    old = path.read_bytes() if path.exists() else None
    config = json.loads(old) if old is not None else {}
    hooks = config.setdefault('hooks', {})
    for name in ('Stop','SubagentStop'):
        groups = hooks.setdefault(name, [])
        groups[:] = [g for g in groups if not (len(g.get('hooks', [])) == 1 and
            g['hooks'][0].get('command') == command)]
        if not remove:
            entry = {'type':'command','command':command,'timeout':60}
            if os.name == 'nt' and host == 'claude-code':
                entry['shell'] = 'powershell'
            groups.append({'hooks':[entry]})
        if not groups:
            del hooks[name]
    if old is not None:
        backup = path.with_name(path.name + '.before-surstor')
        if not backup.exists():
            with os.fdopen(os.open(backup, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as out:
                out.write(old)
        if path.read_bytes() != old:
            raise VaultError('Settings changed. Retry setup.')
    atomic(path, config)


def event(host, session, request, stamp, model, usage, price=None):
    inp, out = usage.get('input_tokens'), usage.get('output_tokens')
    if type(inp) is not int or type(out) is not int:
        return None
    claude = host == 'claude-code'
    read = usage.get('cache_read_input_tokens' if claude else 'cached_input_tokens')
    write = usage.get('cache_creation_input_tokens') if claude else None
    if claude:
        inp += (read or 0) + (write or 0)
    if not model or model == '<synthetic>':
        return None
    cost = None
    if isinstance(price, (float,int)) and not isinstance(price,bool) and 0 <= price < 1e9:
        cost = dict(amount=format(Decimal(str(price)), '.6f'), currency='USD', kind='estimated',
                    pricing_version='host-reported')
    return validate(dict(version=1, event_id=str(uuid.uuid5(uuid.NAMESPACE_URL, 'surstor/' + host + '/' + request)),
        session_id=session, occurred_at=stamp, provider='anthropic' if claude else 'openai',
        integration=host, model=model, usage_source='harness_event', usage_status='reported',
        input_tokens=inp, output_tokens=out, cache_read_tokens=read, cache_write_tokens=write, cost=cost))


def collect(host, hook, client, state_dir=None):
    if hook.get('hook_event_name') not in ('Stop', 'SubagentStop'):
        return 0
    filename = hook.get('agent_transcript_path') if hook['hook_event_name'] == 'SubagentStop' else hook.get('transcript_path')
    if not filename:
        return 0
    root = home(host).expanduser().resolve()
    path = Path(filename).expanduser().resolve()
    if not path.is_relative_to(root) or path.suffix != '.jsonl' or not path.is_file():
        raise VaultError('Expected a JSONL transcript inside the tool configuration directory.')
    session = str(uuid.uuid5(uuid.NAMESPACE_URL, host + '/' + str(hook.get('session_id') or path.stem)))
    ident = hashlib.sha256((session + str(path)).encode()).hexdigest()
    checkpoint = (state_dir or Path.home()/'.surstor'/'positions') / (ident + '.json')
    state = json.loads(checkpoint.read_text()) if checkpoint.exists() else {}
    if state.get('offset',0) > path.stat().st_size:
        state = {}
    batch = {}
    with path.open('rb') as source:
        source.seek(state.get('offset',0))
        while True:
            line = source.readline()
            if not line.endswith(b'\n'):
                break
            state['offset'] = source.tell()
            try:
                row = json.loads(line)
            except ValueError:
                continue
            if not isinstance(row,dict):
                continue
            stamp = row.get('timestamp')
            if host == 'claude-code':
                if row.get('type') != 'assistant' or not row.get('requestId'):
                    continue
                msg = row.get('message') or {}
                key = row['requestId']
                item = event(host,session,key,stamp,msg.get('model'),msg.get('usage') or {},row.get('costUSD'))
            else:
                data = row.get('payload')
                if not isinstance(data,dict):
                    continue
                if row.get('type') == 'turn_context':
                    state['model'] = identifier(data['model']) if data.get('model') else None
                    continue
                if row.get('type') != 'event_msg' or data.get('type') != 'token_count':
                    continue
                info = data.get('info') or {}
                total = (info.get('total_token_usage') or {}).get('total_tokens')
                if type(total) is not int or total <= 0 or state.get('total') == total:
                    continue
                key = ident + '/' + str(total)
                item = event(host,session,key,stamp,data.get('model') or state.get('model'),
                             info.get('last_token_usage') or {},data.get('cost_usd'))
                if item:
                    state['total'] = total
            if item:
                # Ordering by last occurrence permits a durable checkpoint after each
                # acknowledged request, even when a long session hits the write limit.
                batch.pop(key, None)
                batch[key] = (item, state.copy())
    if batch:
        reporter = client()
        for item, position in batch.values():
            reporter.report(item)
            atomic(checkpoint, position)
    atomic(checkpoint,state)
    return len(batch)
