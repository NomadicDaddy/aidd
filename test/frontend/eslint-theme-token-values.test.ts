import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

const FRONTEND = resolve(import.meta.dir, '../../frontend');

const SOURCES = {
	callback: "import { useCallback } from 'react';\nexport const f = useCallback;\n",
	className: "export const css = 'bg-[hsl(var(--background))]';\n",
	context: 'export const read = (React) => React.useContext;\n',
	direct: "export const css = 'var(--background)';\n",
	plainHsl: "export const css = 'hsl(210 40% 98%)';\n",
	string: "export const css = 'hsl(var(--background))';\n",
	template: 'export const css = (alpha) => `hsl( var(--background) / ${alpha})`;\n',
};

type SourceName = keyof typeof SOURCES;

// ESLint resolves the frontend's plugins from the working folder, so it runs there.
function lintMessages(): Record<SourceName, string[]> {
	const script = [
		"import { ESLint } from 'eslint';",
		// With CI set, typescript-eslint reads the file from disk once instead of the text given here.
		"process.env.TSESTREE_SINGLE_RUN = 'false';",
		`const sources = ${JSON.stringify(SOURCES)};`,
		'const eslint = new ESLint();',
		'const found = {};',
		'for (const [name, code] of Object.entries(sources)) {',
		"\tconst [result] = await eslint.lintText(code, { filePath: 'src/App.tsx' });",
		"\tfound[name] = result.messages.filter((m) => m.ruleId === 'no-restricted-syntax' && m.severity === 2).map((m) => m.message);",
		'}',
		'console.log(JSON.stringify(found));',
	].join('\n');
	const run = Bun.spawnSync([process.execPath, '-e', script], {
		cwd: FRONTEND,
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (run.exitCode !== 0) throw new Error(run.stderr.toString());
	return JSON.parse(run.stdout.toString()) as Record<SourceName, string[]>;
}

describe('the frontend lint configuration', () => {
	test('refuses hsl() around a theme token and keeps its React rules', () => {
		const found = lintMessages();
		for (const name of ['className', 'string', 'template'] as const) {
			expect(found[name], name).toEqual([
				expect.stringContaining('Theme tokens hold a complete CSS color.'),
			]);
		}
		expect(found.direct).toEqual([]);
		expect(found.plainHsl).toEqual([]);
		expect(found.callback).toEqual([expect.stringContaining('do not import `useCallback`')]);
		expect(found.context).toEqual([expect.stringContaining('`React.useContext(Context)`')]);
	}, 60_000);
});
