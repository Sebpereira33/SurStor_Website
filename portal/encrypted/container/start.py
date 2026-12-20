"""One pod, loopback-only Java gateway, nginx edge. No secrets in logs or argv."""
import base64
import os
from pathlib import Path
import signal
import subprocess
import sys
import time


def main():
    encoded = os.environ.pop('SURSTOR_MASTER_KEY_B64', '')
    try:
        raw = base64.b64decode(encoded, validate=True)
        if len(raw) != 32:
            raise ValueError()
    except Exception:
        sys.exit('Set SURSTOR_MASTER_KEY_B64 to a base64-encoded 32-byte key in the hosting secret settings. Startup refused.')
    origin = os.environ.get('SURSTOR_PUBLIC_ORIGIN', '')
    if not origin:
        sys.exit('Set SURSTOR_PUBLIC_ORIGIN to the exact HTTPS origin. Startup refused.')
    os.umask(0o077)
    key_dir = Path('/tmp/surstor-secrets')
    key_dir.mkdir(mode=0o700, exist_ok=True)
    key_file = key_dir / 'master-key'
    # This is an ephemeral copy of the separately managed secret, never a generated replacement.
    with key_file.open('wb') as target:
        target.write(raw)
    key_file.chmod(0o600)
    del raw, encoded
    data = Path(os.environ.get('SURSTOR_DATA_DIR', '/data/accounts'))
    data.mkdir(parents=True, exist_ok=True, mode=0o700)
    children = []
    stopping = False
    price_job = None
    next_check = 0

    def stop(_signal=None, _frame=None):
        nonlocal stopping
        if stopping:
            return
        stopping = True
        if price_job and price_job.poll() is None:
            price_job.terminate()
        # Stop accepting requests, then Java's existing shutdown hook flushes the tenant roots.
        for child in reversed(children):
            if child.poll() is None:
                child.send_signal(signal.SIGTERM)

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    # Dashboard signups use an email as their identifier. Standalone Vault keeps its username flow.
    os.environ['SURSTOR_REGISTRATION_MODE'] = 'email'
    try:
        children.append(subprocess.Popen(['java', '-jar', '/opt/surstor/surstor-node.jar', 'accounts',
            '--bind', '127.0.0.1', '--port', '8090', '--data-dir', str(data),
            '--master-key-file', str(key_file), '--public-origin', origin, '--base-path', '/vault',
            '--max-open-vaults', '4', '--max-accounts', '100'], cwd='/opt/surstor'))
        children.append(subprocess.Popen(['nginx', '-g', 'daemon off;']))
        while not stopping and all(child.poll() is None for child in children):
            # Refresh independently of login, traffic and the health of upstream feeds.
            now = time.time()
            if price_job is not None:
                result = price_job.poll()
                if result is not None:
                    next_check = ((int(now) // 86400 + 1) * 86400 if result == 0 else now + 6 * 3600)
                    price_job = None
                elif time.monotonic() > deadline:
                    price_job.kill()
            elif now >= next_check:
                try:
                    price_job = subprocess.Popen([sys.executable, '-B', '/opt/surstor/prices.py'], env={})
                    deadline = time.monotonic() + 120
                except OSError:
                    next_check = now + 6 * 3600
                    print('Pricing update unavailable. Retrying in six hours.', file=sys.stderr)
            time.sleep(0.2)
        failed = not stopping
        stop()
        for child in children:
            child.wait(timeout=75)
        return 1 if failed else 0
    finally:
        for child in children:
            if child.poll() is None:
                child.kill(); child.wait()
        if price_job and price_job.poll() is None:
            price_job.kill()
            price_job.wait()
        key_file.unlink(missing_ok=True)


if __name__ == '__main__':
    sys.exit(main())
