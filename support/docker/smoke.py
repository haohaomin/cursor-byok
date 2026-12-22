"""Exercise a built Docker image with disposable data and no external network."""
import json
import re
import subprocess
import sys
import time
import uuid

image = sys.argv[1]
name = 'cursor-byok-smoke-' + uuid.uuid4().hex[:12]
volume = name + '-data'
containers = []
ports = {}


def require(condition, detail):
    """Keep smoke checks active even when Python runs with -O."""
    if not condition:
        raise AssertionError(detail)


def docker(*args, check=True):
    return subprocess.run(['docker', *args], text=True, capture_output=True, check=check)


def request(container, path, method='GET', body=None):
    args = ['exec', container, 'curl', '--silent', '--show-error', '--max-time', '3',
            '--write-out', '\n%{http_code}', '--request', method]
    if body is not None:
        args += ['--header', 'Content-Type: application/json', '--data', json.dumps(body)]
    result = docker(*args, f'http://127.0.0.1:{ports[container]}' + path, check=False)
    if result.returncode:
        return 0, result.stderr
    content, status = result.stdout.rsplit('\n', 1)
    return int(status), content


def start(suffix, loopback=False, port=3000):
    container = name + suffix
    ports[container] = port
    args = ['run', '--detach', '--name', container, '--network', 'none',
            '--mount', 'type=volume,source=' + volume + ',target=/data']
    if loopback:
        args += ['--env', f'CURSOR_LISTEN_ADDR=127.0.0.1:{port}']
    docker(*args, image)
    containers.append(container)
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        if request(container, '/__byok-api__/healthz')[0] == 204:
            return container
        state = json.loads(docker('inspect', container).stdout)[0]['State']
        if not state['Running']:
            raise AssertionError('Container exited: ' + docker('logs', container).stdout)
        time.sleep(1)
    raise AssertionError('Container did not become ready')


def stop(container):
    docker('stop', '--time', '15', container)
    state = json.loads(docker('inspect', container).stdout)[0]['State']
    require(state['ExitCode'] == 0, state)


try:
    docker('volume', 'create', volume)
    container = start('-network')
    uid = docker('exec', container, 'id', '-u').stdout.strip()
    require(uid == '10001', f'unexpected container UID: {uid}')
    account = docker('exec', container, 'getent', 'passwd', 'cursor-byok').stdout.strip()
    require(account.split(':')[5] == '/data', account)
    docker('exec', container, 'test', '-d', '/data/.cursor-byok-v3')
    for path in ['/__byok-api__/', '/__byok-api__/api/models', '/byok/app/v1/models']:
        require(request(container, path)[0] == 403, path)
    print('PASS non-root startup, writable managed data, health, network management isolation', flush=True)
    stop(container)

    container = start('-console', loopback=True)
    status, html = request(container, '/__byok-api__/')
    require(status == 200 and '<html' in html, (status, html))
    assets = re.findall(r'(?:src|href)="(/__byok-api__/assets/[^\"]+)"', html)
    require(assets, html)
    for asset in assets:
        require(request(container, asset)[0] == 200, asset)
    path = '/__byok-api__/api/settings/compaction'
    status, body = request(container, path, 'PATCH', {'auto_compaction_timeout_secs': 601})
    require(status == 200 and json.loads(body)['auto_compaction_timeout_secs'] == 601, (status, body))
    docker('exec', container, 'sh', '-c', 'printf durable > /data/.cursor-byok-v3/docker-smoke-marker')
    print('PASS loopback console, built assets and settings write', flush=True)
    stop(container)

    # Both application traffic and Docker's own healthcheck must follow the new port.
    container = start('-restart', loopback=True, port=3100)
    status, body = request(container, path)
    require(status == 200 and json.loads(body)['auto_compaction_timeout_secs'] == 601, (status, body))
    marker = docker('exec', container, 'cat', '/data/.cursor-byok-v3/docker-smoke-marker').stdout
    require(marker == 'durable', f'unexpected persistence marker: {marker!r}')
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        state = json.loads(docker('inspect', container).stdout)[0]['State']
        if state['Health']['Status'] == 'healthy':
            break
        time.sleep(1)
    else:
        raise AssertionError('Docker healthcheck did not pass')
    stop(container)
    print('PASS database and managed-file persistence across replacement, Docker health, graceful shutdown', flush=True)
finally:
    for container in containers:
        result = docker('rm', '--force', container, check=False)
        if result.returncode:
            print(result.stderr, file=sys.stderr)
    result = docker('volume', 'rm', volume, check=False)
    if result.returncode:
        print(result.stderr, file=sys.stderr)
