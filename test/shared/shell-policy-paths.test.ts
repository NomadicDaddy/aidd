import { describe, expect, test } from 'bun:test';

import { checkBashWorkspacePolicy } from '../../shared/src/agent/tools/shell-policy';
import {
	isPathWithinWorkspaceRoot,
	normalizePosixDrivePath,
} from '../../shared/src/agent/tools/shell-policy-paths.ts';

// An assignment's right-hand side was judged as one path, so `ab:..` resolved as a harmless
// in-workspace name while bash read a list whose second element left the workspace.
describe('shell workspace policy - colon lists in assignments', () => {
	const cwd = '/workspace/project';
	const verdict = (command: string) => checkBashWorkspacePolicy(command, cwd);

	test.each([
		'CDPATH=ab:..; cd outside; cat sentinel.txt',
		'CDPATH=ab:~; cd .aidd; cat config.json',
		'CDPATH=ab:/c/fakehome; cd .aidd; cat config.json',
		'CDPATH=src; cd x',
		'"CDPATH"=src; cd x',
		'PATH=ab:../outside/inner:/usr/bin; sentineltool',
		'PATH=ab:/usr/bin tool',
		'PATH=x://usr/bin tool',
		'OTHER=ab:../outside tool',
		'x=a:~/y',
	])('denies %s', (command) => {
		expect(verdict(command)).toContain('ERROR');
	});

	test('says what an assigned CDPATH does', () => {
		expect(verdict('CDPATH=src; cd x')).toContain("changes where 'cd' resolves");
	});

	test.each([
		'PATH=node_modules/.bin:src tool',
		'DATABASE_URL=sqlite:data/x.db tool',
		'API_URL=https://example.com/x tool',
		'git show HEAD~1',
		'rg CDPATH src',
	])('allows %s', (command) => {
		expect(verdict(command)).toBeNull();
	});
});

// A short option's value can be attached, as in `-C../outside`. Flags were dropped whole, so the
// path inside one was never judged and tar, sort, grep and curl read or wrote outside.
describe('shell workspace policy - attached short-option values', () => {
	const cwd = '/workspace/project';
	const verdict = (command: string) => checkBashWorkspacePolicy(command, cwd);

	test.each([
		'tar -cf - -C../outside x',
		'sort -o../outside/x in.txt',
		'sort -o/etc/x in.txt',
		'grep -f../outside/x y',
		'curl -o../outside/x file:///y',
		'tar -xC../outside f',
		'sort -oC:/x in.txt',
		'tar -cf - -C/ etc/passwd',
		'tar -xC/etc f',
		'tar -xvC/etc/ssh f',
		// Indistinguishable from `-xC/etc` without knowing the program: refused, with a hint.
		'sort -osrc/out.txt in.txt',
		'gcc -Isrc/include a.c',
	])('denies %s', (command) => {
		expect(verdict(command)).toContain('ERROR');
	});

	test('tells the agent to pass an attached value separately', () => {
		expect(verdict('sort -osrc/out.txt in.txt')).toContain('pass it as a separate argument');
	});

	test.each([
		'ls -la',
		'git log --oneline -5',
		'sort -o src/out.txt in.txt',
		'sort -o./src/out.txt in.txt',
		'gcc -I src/include a.c',
		'tar -cf - -Csrc a.txt',
		'sed -i.bak s/a/b/ src/a.txt',
		"awk -F'[/]' '{print $1}' src/a.txt",
	])('allows %s', (command) => {
		expect(verdict(command)).toBeNull();
	});
});

describe('normalizePosixDrivePath', () => {
	test('rewrites WSL-style /mnt/<drive> paths on win32', () => {
		expect(normalizePosixDrivePath('/mnt/d/applications/deeper', 'win32')).toBe(
			'd:/applications/deeper',
		);
		expect(normalizePosixDrivePath('/mnt/c', 'win32')).toBe('c:/');
	});

	test('rewrites Git-Bash-style /<drive> paths on win32', () => {
		expect(
			normalizePosixDrivePath('/d/applications/deeper/node_modules/.bin/tsc', 'win32'),
		).toBe('d:/applications/deeper/node_modules/.bin/tsc');
	});

	test('leaves non-drive POSIX paths and relative paths alone', () => {
		expect(normalizePosixDrivePath('/usr/bin/env', 'win32')).toBe('/usr/bin/env');
		expect(normalizePosixDrivePath('/tmp/x', 'win32')).toBe('/tmp/x');
		expect(normalizePosixDrivePath('src/index.ts', 'win32')).toBe('src/index.ts');
	});

	test('is a no-op off win32 (a real /d directory must not be rewritten)', () => {
		expect(normalizePosixDrivePath('/d/applications/deeper', 'linux')).toBe(
			'/d/applications/deeper',
		);
		expect(normalizePosixDrivePath('/mnt/d/x', 'linux')).toBe('/mnt/d/x');
	});
});

describe('isPathWithinWorkspaceRoot win32 drive spellings', () => {
	const root = 'D:\\workspace\\sample-app';

	test('accepts Git-Bash and WSL spellings of workspace paths', () => {
		expect(
			isPathWithinWorkspaceRoot(
				'/d/workspace/sample-app/node_modules/.bin/tsc',
				root,
				'win32',
			),
		).toBe(true);
		expect(isPathWithinWorkspaceRoot('/mnt/d/workspace/sample-app/src', root, 'win32')).toBe(
			true,
		);
	});

	test('still rejects genuinely outside paths in either spelling', () => {
		expect(isPathWithinWorkspaceRoot('/mnt/c/toolchains/bun/bin/bun.exe', root, 'win32')).toBe(
			false,
		);
		expect(isPathWithinWorkspaceRoot('/c/other/project', root, 'win32')).toBe(false);
		expect(isPathWithinWorkspaceRoot('/mnt/d/workspace/other', root, 'win32')).toBe(false);
	});
});
