"""Remove only resources owned by this run of the Docker smoke test."""
import sys


def remove_resources(docker, containers, volume, *, primary_failed):
    failures = []
    commands = [('rm', '--force', item) for item in containers] + [('volume', 'rm', volume)]
    for args in commands:
        try:
            result = docker(*args, check=False)
        except OSError as error:
            failures.append(f'{args[-1]}: {error}')
            continue
        if result.returncode:
            failures.append(f'{args[-1]}: {result.stderr.strip() or f"exit {result.returncode}"}')
    if failures:
        message = 'Docker smoke cleanup failed:\n' + '\n'.join(failures)
        if not primary_failed:
            raise SystemExit(message)
        # Keep the main smoke failure as the exit reason, but do not hide leaks.
        print(message, file=sys.stderr)
