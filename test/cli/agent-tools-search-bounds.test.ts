import { describe, expect, test } from 'bun:test';
import { mkdir, readdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { globWorkspace } from 'aidd-shared/agent/tools/glob-search';
import { type ReadDirectory, walkGlob } from 'aidd-shared/agent/tools/glob-walk';
import { executeTool } from 'aidd-shared/agent/tools/index';
import { searchStop } from 'aidd-shared/agent/tools/search-bounds';
import { grepWorkspace } from 'aidd-shared/agent/tools/shell';

import { removeTempTree } from '../../shared/src/lib/remove-temp-tree.ts';
import { testTempDir } from '../_helpers/temp.ts';

// The agent's two searches stay in the workspace and stop on time
// (audit-agent-tool-sandbox-1792504387-glob-patterns-can-enumerate-outside-the-workspace and
// ...-search-tools-lack-execution-deadlines-and-glob-ignores-cancellation). Bun.Glob took its
// pattern as written, so `../outside/*`, an absolute pattern and `link/*` through an escaping
// junction all named the outside sentinel; and neither search had a deadline, nor glob a way to
// be cancelled.

const ripgrepAvailable = Bun.which('rg') !== null;

interface Fixture {
	outside: string;
	workspace: string;
}

async function withFixture(run: (fixture: Fixture) => Promise<void>): Promise<void> {
	const workspace = await testTempDir('aidd-search-bounds-');
	const outside = join(workspace, '..', `${String(Date.now())}-aidd-search-bounds-outside`);
	await Bun.write(join(outside, 'sentinel.txt'), 'OUTSIDE-SENTINEL');
	await Bun.write(join(workspace, 'src', 'a.ts'), 'export const a = 1;\n');
	await Bun.write(join(workspace, 'src', 'deep', 'b.ts'), 'export const b = 2;\n');
	try {
		await symlink(outside, join(workspace, 'link'), 'junction');
		await run({ outside, workspace });
	} finally {
		await removeTempTree(outside).catch(() => {});
		await removeTempTree(workspace).catch(() => {});
	}
}

async function glob(pattern: string, workspace: string, path?: string): Promise<string> {
	return executeTool('glob', JSON.stringify(path ? { path, pattern } : { pattern }), workspace);
}

describe('glob stays in the workspace', () => {
	test('a parent-traversing pattern is refused and names nothing outside', async () => {
		await withFixture(async ({ workspace }) => {
			for (const pattern of ['../*/sentinel.txt', '../**/*', 'src/../../*', '{..,src}/*']) {
				const result = await glob(pattern, workspace);
				// The refusal alone: one line, naming only the pattern, never a match.
				expect(result).toBe(`ERROR: Glob pattern escapes working directory: ${pattern}`);
			}
		});
	});

	test('the exact parent-relative name is refused', async () => {
		await withFixture(async ({ outside, workspace }) => {
			const name = `../${outside.split(/[\\/]/).pop() ?? ''}/sentinel.txt`;
			const result = await glob(name, workspace);
			expect(result).toBe(`ERROR: Glob pattern escapes working directory: ${name}`);
		});
	});

	test('an absolute or rooted pattern is refused', async () => {
		await withFixture(async ({ outside, workspace }) => {
			for (const pattern of [
				join(outside, '*'),
				`${outside.replaceAll('\\', '/')}/*`,
				'/*',
			]) {
				const result = await glob(pattern, workspace);
				expect(result).toStartWith('ERROR: Absolute glob patterns are not allowed');
			}
		});
	});

	test('a junction that leads out is left unread, and nothing beyond it is named', async () => {
		await withFixture(async ({ workspace }) => {
			const result = await glob('link/*', workspace);
			expect(result).not.toContain('sentinel');
			expect(result).toContain('No files found matching pattern.');
			expect(result).toContain('1 link(s) leading outside the workspace were left out');
		});
	});

	test('ordinary patterns and path-scoped searches still work', async () => {
		await withFixture(async ({ workspace }) => {
			expect(await glob('**/*.ts', workspace)).toContain('a.ts');
			const nested = await glob('src/**/*', workspace);
			expect(nested.replaceAll('\\', '/')).toContain('src/deep/b.ts');
			expect(await glob('*.ts', workspace, 'src')).toBe('a.ts');
			expect(await glob('*.ts', workspace, '../')).toStartWith('ERROR: Path escapes');
		});
	});

	test('results stay capped at 500 files', async () => {
		const workspace = await testTempDir('aidd-search-cap-');
		try {
			await mkdir(join(workspace, 'many'), { recursive: true });
			await Promise.all(
				Array.from({ length: 501 }, (_, i) =>
					Bun.write(join(workspace, 'many', `f${String(i)}.txt`), 'x'),
				),
			);
			const result = await glob('many/*.txt', workspace);
			expect(result.split('\n').filter((line) => line.endsWith('.txt'))).toHaveLength(500);
			expect(result).toContain('... (results capped at 500 files)');
		} finally {
			await removeTempTree(workspace).catch(() => {});
		}
	}, 60_000);
});

describe('searches stop when cancelled or late', () => {
	test('a glob cancelled before it starts returns no names', async () => {
		await withFixture(async ({ workspace }) => {
			const controller = new AbortController();
			controller.abort();
			const result = await executeTool(
				'glob',
				JSON.stringify({ pattern: '**/*.ts' }),
				workspace,
				false,
				controller.signal,
			);
			expect(result).toBe('ERROR: glob aborted before it started');
		});
	});

	test('the search bound settles on its deadline, or on the abort first', async () => {
		const late = searchStop(undefined, 5);
		expect(await late.stopped).toBe('timeout');
		late.release();
		const controller = new AbortController();
		const early = searchStop(controller.signal, 60_000);
		controller.abort();
		expect(await early.stopped).toBe('aborted');
		early.release();
	});

	test('a glob that runs past its deadline reports a timeout', async () => {
		const workspace = await testTempDir('aidd-search-deadline-');
		try {
			await Promise.all(
				Array.from({ length: 2000 }, (_, i) =>
					Bun.write(join(workspace, `d${String(i % 400)}`, `f${String(i)}.txt`), 'x'),
				),
			);
			// No file matches, so the walk yields nothing until it ends: the deadline must stop it.
			const result = await globWorkspace(
				{ pattern: '**/*.nomatch' },
				workspace,
				undefined,
				1,
			);
			expect(result).toStartWith('ERROR: glob timed out after 1ms; 0 file(s) found');
		} finally {
			await removeTempTree(workspace).catch(() => {});
		}
	}, 60_000);

	test('no folder is read once the search has stopped', async () => {
		await withFixture(async ({ workspace }) => {
			// The work stops, not only the wait (Roger, mail 08036b4b): the stop settles during
			// the second read, and no third read ever starts, before the walk returns or after.
			let reads = 0;
			let stopNow = (): void => {};
			const stopped = new Promise<void>((resolve) => {
				stopNow = resolve;
			});
			const read: ReadDirectory = async (dir) => {
				reads += 1;
				if (reads === 2) stopNow();
				return await readdir(dir, { withFileTypes: true });
			};
			const walk = await walkGlob(
				{ cap: 500, dir: workspace, pattern: '**/*.nomatch', searchRel: '.', workspace },
				stopped,
				read,
			);
			expect(walk.stopped).toBe(true);
			expect(reads).toBe(2);
			await Bun.sleep(200);
			expect(reads).toBe(2);
		});
	});

	test.if(ripgrepAvailable)('a grep that runs past its deadline reports a timeout', async () => {
		await withFixture(async ({ workspace }) => {
			// rg can't start and finish within 1ms, so the deadline wins and its tree is stopped.
			const result = await grepWorkspace(
				{ pattern: 'never-present' },
				workspace,
				undefined,
				1,
			);
			expect(result).toStartWith('ERROR: grep timed out after 1ms');
		});
	});
});
