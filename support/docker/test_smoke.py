"""Run the production smoke entry point against deterministic Docker replies."""
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import unittest
from unittest import mock

SMOKE = Path(__file__).with_name('smoke.py')


def run_fixture(persisted):
    """Model ready containers and a persisted setting, without a Docker daemon."""
    def run(command, **kwargs):
        _, action, *args = command
        output = ''
        if action == 'inspect':
            output = json.dumps([{'State': {'ExitCode': 0, 'Health': {'Status': 'healthy'}}}])
        elif action == 'exec':
            container, executable, *arguments = args
            if executable == 'curl':
                url = arguments[-1]
                if url.endswith('/healthz'):
                    output = '\n204'
                elif container.endswith('-network'):
                    output = '\n403'
                elif url.endswith('/api/settings/compaction'):
                    value = persisted if container.endswith('-restart') else 601
                    output = json.dumps({'auto_compaction_timeout_secs': value}) + '\n200'
                elif url.endswith('/__byok-api__/'):
                    output = '<html><script src="/__byok-api__/assets/a.js"></script></html>\n200'
                else:
                    output = '\n200'
            elif executable == 'id':
                output = '10001\n'
            elif executable == 'getent':
                output = 'cursor-byok:x:10001:10001::/data:/bin/sh\n'
            elif executable == 'cat':
                output = 'durable'
        return subprocess.CompletedProcess(command, 0, output, '')

    with mock.patch.object(subprocess, 'run', run), mock.patch.object(sys, 'argv', [str(SMOKE), 'fixture']):
        runpy.run_path(str(SMOKE), run_name='__main__')


class SmokeTest(unittest.TestCase):
    def test_restart_check_with_and_without_python_optimization(self):
        env = os.environ.copy()
        env.pop('PYTHONOPTIMIZE', None)
        for flags in ([], ['-O']):
            for persisted in (600, 601):
                with self.subTest(flags=flags, persisted=persisted):
                    result = subprocess.run([sys.executable, *flags, __file__, 'fixture', str(persisted)],
                                            text=True, capture_output=True, env=env)
                    if persisted == 601:
                        self.assertEqual(result.returncode, 0, result.stderr)
                        self.assertIn('PASS database and managed-file persistence', result.stdout)
                    else:
                        self.assertNotEqual(result.returncode, 0)
                        self.assertIn('600', result.stderr)
                        self.assertNotIn('PASS database and managed-file persistence', result.stdout)


if __name__ == '__main__':
    if sys.argv[1:2] == ['fixture']:
        run_fixture(int(sys.argv[2]))
    else:
        unittest.main()
