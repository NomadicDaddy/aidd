import { describe, expect, test } from 'bun:test';
import { readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { executeTool } from 'aidd-shared/agent/tools/index';

import { testTempDir } from '../_helpers/temp.ts';
import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';

// The native tools checked only that a path stayed inside the workspace, so read_file, grep and
// bash all returned a project's own .env to the model, and from there to the provider. A
// recognized credential store is now refused by every tool that reads, without its content.
// Every fixture holds a synthetic marker, never a credential.

const MARKER = 'SYNTHETIC-MARKER-not-a-credential';
const EXAMPLE = 'EXAMPLE-MARKER-placeholder';

const ripgrepAvailable = await (async (): Promise<boolean> => {
	try {
		const proc = Bun.spawn(['rg', '--version'], { stderr: 'ignore', stdout: 'ignore' });
		return (await proc.exited) === 0;
	} catch {
		return false;
	}
})();

/** File symlinks need Developer Mode or elevation on Windows; the link case runs where they work. */
const fileLinksAvailable = await (async (): Promise<boolean> => {
	const dir = await testTempDir('aidd-link-probe-');
	try {
		await writeFile(join(dir, 'target'), '', 'utf8');
		await symlink(join(dir, 'target'), join(dir, 'link'), 'file');
		return true;
	} catch {
		return false;
	} finally {
		await removeTempTree(dir);
	}
})();

/** Whether the temp volume gives `.env` the 8.3 short name `ENV~1`; NTFS can be set not to. */
const shortNamesAvailable = await (async (): Promise<boolean> => {
	if (process.platform !== 'win32') return false;
	const dir = await testTempDir('aidd-short-probe-');
	try {
		await writeFile(join(dir, '.env'), '', 'utf8');
		await readFile(join(dir, 'ENV~1'), 'utf8');
		return true;
	} catch {
		return false;
	} finally {
		await removeTempTree(dir);
	}
})();

async function withStores(run: (cwd: string) => Promise<void>): Promise<void> {
	const cwd = await testTempDir('aidd-credential-store-');
	try {
		await writeFile(join(cwd, '.env'), `TOKEN=${MARKER}\n`, 'utf8');
		await writeFile(join(cwd, '.env.local'), `TOKEN=${MARKER}\n`, 'utf8');
		await writeFile(join(cwd, '.env.production.local'), `TOKEN=${MARKER}\n`, 'utf8');
		await writeFile(join(cwd, '.env.example'), `TOKEN=${EXAMPLE}\n`, 'utf8');
		await writeFile(join(cwd, '.env.local.example'), `TOKEN=${EXAMPLE}\n`, 'utf8');
		await writeFile(join(cwd, 'app.ts'), `const name = '${EXAMPLE}';\n`, 'utf8');
		await run(cwd);
	} finally {
		await removeTempTree(cwd);
	}
}

function tool(name: string, args: Record<string, unknown>, cwd: string): Promise<string> {
	return executeTool(name, JSON.stringify(args), cwd);
}

describe('native tools refuse credential stores', () => {
	test('read_file refuses every dotenv store, and reads the templates and source', async () => {
		await withStores(async (cwd) => {
			for (const path of ['.env', '.env.local', '.env.production.local']) {
				const result = await tool('read_file', { path }, cwd);
				expect(result).toContain('credential store (dotenv)');
				expect(result).not.toContain(MARKER);
			}
			expect(await tool('bash', { command: 'cat .env.production.local' }, cwd)).toContain(
				'names a credential store',
			);
			expect(await tool('read_file', { path: '.env.example' }, cwd)).toContain(EXAMPLE);
			expect(await tool('read_file', { path: '.env.local.example' }, cwd)).toContain(EXAMPLE);
			expect(await tool('read_file', { path: 'app.ts' }, cwd)).toContain(EXAMPLE);
		});
	});

	test('every tool refuses a direnv .envrc, and reads its checked-in example', async () => {
		await withStores(async (cwd) => {
			// remediation-20261112-direnv-envrc-is-not-a-credential-store.
			await writeFile(join(cwd, '.envrc'), `export TOKEN=${MARKER}\n`, 'utf8');
			await writeFile(join(cwd, '.envrc.example'), `export TOKEN=${EXAMPLE}\n`, 'utf8');
			const read = await tool('read_file', { path: '.envrc' }, cwd);
			expect(read).toContain('credential store (direnv envrc)');
			expect(read).not.toContain(MARKER);
			const edit = await tool(
				'edit_file',
				{ new_string: 'x', old_string: 'export', path: '.envrc' },
				cwd,
			);
			expect(edit).toContain('credential store');
			expect(await readFile(join(cwd, '.envrc'), 'utf8')).toBe(`export TOKEN=${MARKER}\n`);
			const bash = await tool('bash', { command: 'cat .envrc' }, cwd);
			expect(bash).toContain('names a credential store');
			expect(bash).not.toContain(MARKER);
			if (ripgrepAvailable) {
				const grep = await tool('grep', { path: '.envrc', pattern: 'TOKEN' }, cwd);
				expect(grep).toContain('credential store');
				expect(grep).not.toContain(MARKER);
			}
			expect(await tool('read_file', { path: '.envrc.example' }, cwd)).toContain(EXAMPLE);
		});
	});

	test('edit_file refuses a store, so a miss cannot probe its content', async () => {
		await withStores(async (cwd) => {
			const result = await tool(
				'edit_file',
				{ new_string: 'x', old_string: 'TOKEN=', path: '.env' },
				cwd,
			);
			expect(result).toContain('credential store');
			expect(await readFile(join(cwd, '.env'), 'utf8')).toBe(`TOKEN=${MARKER}\n`);
		});
	});

	test.if(ripgrepAvailable)(
		'grep refuses a named store and leaves stores out of a search',
		async () => {
			await withStores(async (cwd) => {
				const named = await tool('grep', { path: '.env', pattern: 'TOKEN' }, cwd);
				expect(named).toContain('credential store');
				expect(named).not.toContain(MARKER);
				// rg skips dotfiles unless a glob names them, so the plain search shows the source
				// and the .env* search is the one that reaches the stores and the template.
				const plain = await tool('grep', { pattern: 'MARKER' }, cwd);
				expect(plain).not.toContain(MARKER);
				expect(plain).toContain(`app.ts:1:const name = '${EXAMPLE}';`);
				const dotenv = await tool('grep', { include: '.env*', pattern: 'MARKER' }, cwd);
				expect(dotenv).not.toContain(MARKER);
				expect(dotenv).toContain(`.env.example:1:TOKEN=${EXAMPLE}`);
			});
		},
	);

	test('bash refuses a store by name, by glob and from a cd folder, and runs the rest', async () => {
		await withStores(async (cwd) => {
			for (const command of [
				'cat .env',
				'cat .env.local',
				'cat .en*',
				'cd . && cat ./.env',
			]) {
				const result = await tool('bash', { command }, cwd);
				expect(result).toContain('names a credential store');
				expect(result).not.toContain(MARKER);
			}
			expect(await tool('bash', { command: 'cat .env.example app.ts' }, cwd)).toContain(
				EXAMPLE,
			);
		});
	});

	// NTFS opens `.env::$DATA` as the file's own data, and drops a trailing dot or space; realpath
	// keeps every one of those spellings, so the store was classified by the name as written.
	test.if(process.platform === 'win32')(
		'another spelling Windows opens as a store is refused everywhere',
		async () => {
			await withStores(async (cwd) => {
				for (const path of ['.env::$DATA', '.env.', '.env ', '.env.local:x']) {
					const results = [
						await tool('read_file', { path }, cwd),
						await tool(
							'edit_file',
							{ new_string: 'x', old_string: 'TOKEN=', path },
							cwd,
						),
						await tool('grep', { path, pattern: 'TOKEN' }, cwd),
						await tool('bash', { command: `cat '${path}'` }, cwd),
					];
					for (const result of results) {
						expect(result).toContain('credential store');
						expect(result).not.toContain(MARKER);
					}
				}
				expect(await readFile(join(cwd, '.env'), 'utf8')).toBe(`TOKEN=${MARKER}\n`);
				// The template's own trailing-dot spelling is still the template, not a store.
				const template = await tool('bash', { command: "cat '.env.example.'" }, cwd);
				expect(template).not.toContain('credential store');
			});
		},
	);

	// The JavaScript realpath keeps an 8.3 short name, so `ENV~1` read .env as an unknown file.
	test.if(shortNamesAvailable)(
		'the 8.3 short name of a store is refused everywhere',
		async () => {
			await withStores(async (cwd) => {
				const path = 'ENV~1';
				expect(await readFile(join(cwd, path), 'utf8')).toBe(`TOKEN=${MARKER}\n`);
				for (const result of [
					await tool('read_file', { path }, cwd),
					await tool('edit_file', { new_string: 'x', old_string: 'TOKEN=', path }, cwd),
					await tool('grep', { path, pattern: 'TOKEN' }, cwd),
					await tool('bash', { command: `cat '${path}'` }, cwd),
				]) {
					expect(result).toContain('credential store');
					expect(result).not.toContain(MARKER);
				}
				expect(await readFile(join(cwd, '.env'), 'utf8')).toBe(`TOKEN=${MARKER}\n`);
			});
		},
	);

	test.if(fileLinksAvailable)('a link to a store is refused by where it leads', async () => {
		await withStores(async (cwd) => {
			await symlink(join(cwd, '.env'), join(cwd, 'notes.txt'), 'file');
			for (const result of [
				await tool('read_file', { path: 'notes.txt' }, cwd),
				await tool('bash', { command: 'cat notes.txt' }, cwd),
			]) {
				expect(result).toContain('credential store');
				expect(result).not.toContain(MARKER);
			}
		});
	});
});
