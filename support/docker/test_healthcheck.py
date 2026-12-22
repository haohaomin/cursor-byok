"""Exercise the container probe without sending requests to any service."""
from pathlib import Path
import subprocess
import tempfile
import unittest


class HealthcheckTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.bin = temporary.name
        curl = Path(self.bin) / 'curl'
        curl.write_text('#!/bin/sh\nprintf "%s\\n" "$@"\n')
        curl.chmod(0o700)

    def probe(self, listen):
        env = {'PATH': self.bin}
        if listen is not None:
            env['CURSOR_LISTEN_ADDR'] = listen
        return subprocess.run(['/bin/sh', Path(__file__).with_name('healthcheck.sh')],
                              env=env, text=True, capture_output=True)

    def test_local_target(self):
        for listen, target in [
            (None, '127.0.0.1:3000'),
            ('0.0.0.0:3100', '127.0.0.1:3100'),
            ('127.0.0.2:0080', '127.0.0.2:0080'),
            ('[::]:65535', '[::1]:65535'),
            ('[::2]:3100', '[::2]:3100'),
            ('[fe80::1%2]:3000', '[fe80::1%252]:3000'),
        ]:
            with self.subTest(listen=listen):
                result = self.probe(listen)
                self.assertEqual(result.returncode, 0, result.stderr)
                args = result.stdout.splitlines()
                self.assertEqual(args[args.index('--noproxy') + 1], '*')
                self.assertEqual(args[-1], f'http://{target}/__byok-api__/healthz')

    def test_bad_port_never_calls_curl(self):
        for port in ('', '0', '000', '-1', '65536', '9' * 30, '80/path', '1e3'):
            with self.subTest(port=port):
                result = self.probe('127.0.0.1:' + port)
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assertEqual(result.stdout, '')
