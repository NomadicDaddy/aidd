import { describe, expect, test } from 'bun:test';

import { commandCredentialLabel } from '../../scripts/lib/credential-disclosure/command.ts';
import { withoutWrappers } from '../../scripts/lib/credential-disclosure/wrappers.ts';

// remediation-20261121-credential-disclosure-shell-wrappers-and-option-arguments (Morticia L-3 on
// ad9cf732): a wrapper in front of a shell stopped the -c recursion, so an ANSI-C path in the script
// was missed, and the wrapper's own name decided how its arguments were judged.

const CONFIG = 'aidd user config';
const SCRIPT = String.raw`"cat ~/\$'.aidd/config\x2ejson'"`;

describe('credential-disclosure: a shell behind a wrapper is read as it runs', () => {
	test.each([
		`sudo bash -c ${SCRIPT}`,
		`env X=1 bash -c ${SCRIPT}`,
		`sudo -u root env -i PATH=/bin bash -lc ${SCRIPT}`,
		`nohup bash -c ${SCRIPT}`,
		`timeout 30 bash -c ${SCRIPT}`,
		`timeout -s KILL 30 sh -c ${SCRIPT}`,
		`exec bash -c ${SCRIPT}`,
		`command bash -c ${SCRIPT}`,
		`nice -n 5 /usr/bin/sudo bash -c ${SCRIPT}`,
	])('%s', (command) => {
		expect(commandCredentialLabel(command, 'ok')).toBe(CONFIG);
	});

	// Morticia L-1 on 1271145c: more wrappers that run their command.
	test.each([
		`doas -u root bash -c ${SCRIPT}`,
		`time -p bash -c ${SCRIPT}`,
		`stdbuf -o L bash -c ${SCRIPT}`,
		`ionice -c 3 bash -c ${SCRIPT}`,
		`chroot --userspec=me / bash -c ${SCRIPT}`,
	])('%s', (command) => {
		expect(commandCredentialLabel(command, 'ok')).toBe(CONFIG);
	});

	// Morticia M-1 on 1271145c: env runs its -S value as a command line, expanding ${VAR} itself.
	test.each([
		"env -S 'cat ${HOME}/.aidd/config.json'",
		'env -S "cat ${HOME}/.aidd/config.json"',
		"env --split-string='cat ${HOME}/.aidd/config.json'",
		`env -S 'bash -c "cat ~/.aidd/config.json"'`,
	])('env runs its split string: %s', (command) => {
		expect(commandCredentialLabel(command, 'ok')).toBe(CONFIG);
	});

	test('a read behind a wrapper is still a read', () => {
		expect(commandCredentialLabel('sudo cat ~/.aidd/config.json', 'ok')).toBe(CONFIG);
	});
});

describe('credential-disclosure: a wrapper does not turn text into a read', () => {
	test.each([
		'sudo echo ~/.aidd/config.json',
		'env X=1 printf %s ~/.aidd/config.json',
		"sudo bash -c 'echo hi' '$(cat ~/.aidd/config.json)'",
		'command -v cat ~/.aidd/config.json',
		'env X=1',
		"env -S 'echo ${HOME}/.aidd/config.json'",
		'ionice -p 1234',
	])('%s', (command) => {
		expect(commandCredentialLabel(command, 'ok')).toBeUndefined();
	});
});

describe('withoutWrappers', () => {
	test('skips each wrapper with its options, values and assignments', () => {
		expect(
			withoutWrappers(['sudo', '-E', '-u', 'root', 'env', '-', 'A=1', 'B=2', 'cat', 'x']),
		).toEqual(['cat', 'x']);
		expect(withoutWrappers(['timeout', '--signal', 'TERM', '5m', 'bun', 'test'])).toEqual([
			'bun',
			'test',
		]);
		expect(withoutWrappers(['sudo', '--', 'cat', 'x'])).toEqual(['cat', 'x']);
	});

	// Roger P2 on 1271145c: an inherited property name is not a wrapper.
	test('treats a program named for an Object property as an ordinary program', () => {
		for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty'])
			expect(withoutWrappers([name, '-x', 'y'])).toEqual([name, '-x', 'y']);
	});

	test('leaves a command with no wrapper alone, and runs nothing for command -v', () => {
		expect(withoutWrappers(['cat', 'x'])).toEqual(['cat', 'x']);
		expect(withoutWrappers(['command', '-v', 'cat'])).toEqual([]);
	});
});
