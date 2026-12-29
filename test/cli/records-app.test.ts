import { afterEach, expect, spyOn, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { runRecordsCommand } from '../../cli/src/commands/records.ts';
import { readAppDeclaration } from '../../shared/src/metadata/app-declaration.ts';
import { appDeclaration } from '../_helpers/declared-app.ts';
import { projectState, recordsProject } from '../_helpers/records-project.ts';

let printed: string[] = [];
const spies = (['log', 'error'] as const).map((name) =>
	spyOn(console, name).mockImplementation((...parts: unknown[]) => {
		printed.push(parts.join(' '));
	}),
);
afterEach(() => {
	for (const spy of spies) spy.mockRestore();
});

test('aidd records app checks, then files the declaration a run reads', async () => {
	const project = await recordsProject();
	await mkdir(join(project, 'fixtures', 'library'), { recursive: true });
	const from = join(project, 'declaration.json');
	await writeFile(from, JSON.stringify(appDeclaration()));
	const argv = ['app', '--project-dir', project, '--from', from];
	const before = await projectState(project);

	expect(await runRecordsCommand(argv)).toBe(0);
	expect(await projectState(project)).toEqual(before);
	expect(printed.join('\n')).toContain('records app app: CHECK ONLY');
	const next = printed.find((line) => line.includes('to apply, add: ')) ?? '';
	expect(next).toContain('--expect app.json=absent');

	printed = [];
	const apply = next.split('to apply, add: ')[1]?.split(' ') ?? [];
	expect(await runRecordsCommand([...argv, ...apply])).toBe(0);
	expect(await readAppDeclaration(project)).toEqual({
		declaration: appDeclaration(),
		kind: 'declared',
	});
	expect(await readFile(join(project, '.aidd', 'app.json'), 'utf8')).toEndWith('}\n');
});
