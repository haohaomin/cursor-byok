"""Cleanup is part of the acceptance result, without masking a primary error."""
from contextlib import redirect_stderr
from io import StringIO
from subprocess import CompletedProcess
import unittest

from smoke_cleanup import remove_resources


class CleanupTest(unittest.TestCase):
    def setUp(self):
        self.calls = []
        self.failures = set()

    def docker(self, *args, check):
        self.assertFalse(check)
        self.calls.append(args)
        if args[-1] in self.failures:
            if args[0] == 'volume':
                raise OSError('volume unavailable')
            return CompletedProcess(args, 1, '', 'container busy')
        return CompletedProcess(args, 0, '', '')

    def clean(self, primary_failed=False):
        remove_resources(self.docker, ['first', 'second'], 'data', primary_failed=primary_failed)

    def test_succeeds_only_when_all_resources_are_removed(self):
        self.clean()
        self.assertEqual(self.calls, [('rm', '--force', 'first'), ('rm', '--force', 'second'),
                                      ('volume', 'rm', 'data')])

    def test_reports_all_failures_after_attempting_every_resource(self):
        self.failures.update(['first', 'data'])
        with self.assertRaises(SystemExit) as error:
            self.clean()
        self.assertEqual([call[-1] for call in self.calls], ['first', 'second', 'data'])
        self.assertIn('first: container busy', str(error.exception))
        self.assertIn('data: volume unavailable', str(error.exception))

    def test_primary_failure_survives_cleanup_errors(self):
        self.failures.add('data')
        stderr = StringIO()
        with redirect_stderr(stderr), self.assertRaisesRegex(ValueError, 'original failure'):
            try:
                raise ValueError('original failure')
            finally:
                self.clean(primary_failed=True)
        self.assertIn('data: volume unavailable', stderr.getvalue())
