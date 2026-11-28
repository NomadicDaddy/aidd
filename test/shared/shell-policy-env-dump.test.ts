import { describe, expect, test } from 'bun:test';

import { checkBashWorkspacePolicy } from '../../shared/src/agent/tools/shell-policy';
import { dumpsEnvironment } from '../../shared/src/agent/tools/shell-policy-env';

// The environment-dump check matched `printenv` only when a home variable or the end of the
// command followed it. A redirect, a flag, a second name, or any other command that prints the
// environment went through, although the policy's own comment says a whole-environment dump is
// denied. The tool environment is stripped of provider keys, so what leaked was the home paths.
describe('shell workspace policy - environment dumps', () => {
	const cwd = '/workspace/project';
	const verdict = (command: string) => checkBashWorkspacePolicy(command, cwd);

	test.each([
		'printenv',
		'printenv > out.txt',
		'printenv>out.txt',
		'printenv 2>&1',
		'printenv -0',
		'printenv HOME',
		'printenv PATH HOME',
		'printenv PATH USERPROFILE',
		'printenv | sort',
		'env',
		'env > out.txt',
		'env | sort',
		'env -0',
		'/usr/bin/env',
		'set',
		'set > out.txt',
		'set | grep HOME',
		'export -p',
		'export',
		'declare -p',
		'declare -x',
		'typeset -p',
		'ls && env',
		'FOO=1 env',
	])('denies %s', (command) => {
		expect(verdict(command)).not.toBeNull();
	});

	test.each([
		'printenv PATH',
		'printenv NODE_ENV',
		'env FOO=1 ls',
		'env -u FOO ls',
		'env NODE_ENV=test bun test',
		'set -e',
		'set -euo pipefail',
		'set +x',
		'export FOO=1',
		'export FOO',
		'echo environment',
		'ls envs',
		'cat settings.txt',
	])('allows %s', (command) => {
		expect(verdict(command)).toBeNull();
	});
});

// audit-secret-handling-retention-1792503635-environment-dump-detection-misses-wrappers-groups-
// and-escaped-command-names: only the first word was judged, so a dump behind a wrapper or inside
// a group or loop went through. The check now judges every command position (Roger #70418,
// Morticia #70416). The decoded-name cases (`print\env`, `e''nv`, a path or `.exe`) were already
// refused before this change and stay as controls. It is lexical; a launched program can still
// read its own environment, and buildToolSubprocessEnv is the credential boundary.
describe('shell workspace policy - environment dumps at every command position', () => {
	const cwd = '/workspace/project';
	const home = ['HOME', 'USERPROFILE'];

	test.each([
		'command env',
		'time env',
		'builtin set',
		'command export -p',
		'{ env; }',
		'while true; do env; done',
		'print\\env',
		'/usr/bin/env',
		'env.exe',
		"e''nv",
		'"printenv"',
		'env -0',
		'env -i',
		'if true; then printenv; fi',
		// A deliberate over-deny: it only prints env's path, but the lookup isn't special-cased.
		'command -v env',
	])('refuses %s as an environment dump', (command) => {
		expect(dumpsEnvironment(command, home)).toBe(true);
		expect(checkBashWorkspacePolicy(command, cwd)).toContain('dump the environment');
	});

	test.each([
		'printenv PATH',
		'command printenv NODE_ENV',
		'env FOO=1 ls',
		'env -u FOO ls',
		'time env NODE_ENV=test bun test',
		'command ls',
		'set -e',
	])('still allows %s', (command) => {
		expect(dumpsEnvironment(command, home)).toBe(false);
	});

	// Morticia #70416 asked about eval: the policy already refuses it whole, before this check.
	test.each(['eval env', "eval 'set'"])('refuses %s as a disallowed construct', (command) => {
		expect(checkBashWorkspacePolicy(command, cwd)).toContain('disallowed shell construct');
	});
});
