import { describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { projectAppUrl } from '../../shared/src/metadata/app-address.ts';
import {
	declaredCommandLine,
	fixtureFolder,
	parseAppDeclaration,
	readAppDeclaration,
} from '../../shared/src/metadata/app-declaration.ts';
import { planApp } from '../../shared/src/metadata/records/plan-app.ts';
import { readProjectSnapshot } from '../../shared/src/metadata/records/snapshot.ts';
import { appDeclaration, declaredAppProject } from '../_helpers/declared-app.ts';
import { recordsProject } from '../_helpers/records-project.ts';

const problemOf = (value: unknown): string => {
	const read = parseAppDeclaration(JSON.stringify(value));
	return read.kind === 'invalid' ? read.problem : '';
};

describe('the app declaration', () => {
	test('is read from .aidd/app.json', async () => {
		const declaration = appDeclaration();
		const project = await declaredAppProject(declaration);
		expect(await readAppDeclaration(project)).toEqual({ declaration, kind: 'declared' });
		expect(await readAppDeclaration(await declaredAppProject(null))).toEqual({
			kind: 'absent',
		});
	});

	test('names what is missing or wrong', () => {
		expect(problemOf({ ...appDeclaration(), port: undefined })).toContain('port');
		expect(problemOf({ ...appDeclaration(), command: [] })).toContain('command');
		expect(problemOf({ ...appDeclaration(), dataArguments: ['--library'] })).toContain(
			'{dataDir}',
		);
		expect(problemOf({ ...appDeclaration(), readme: 'x' })).toContain('readme');
		expect(parseAppDeclaration('{')).toEqual({
			kind: 'invalid',
			problem: 'it is not valid JSON',
		});
	});

	test.each(['bun "x"', 'a$b', 'a`b', 'a\\b', 'a\nb'])(
		'refuses the argument %j, which a shell would read differently',
		(argument) => {
			expect(problemOf(appDeclaration({ command: ['bun', argument] }))).toContain(
				'command.1',
			);
		},
	);

	test.each(['.', '..', '../other', '/etc', 'C:/data', 'a//b', 'fixtures/../..', ''])(
		'refuses the fixture %j',
		(fixture) => {
			expect(problemOf(appDeclaration({ fixture }))).toContain('fixture');
		},
	);

	test('finds the fixture only when it is a folder of the project', async () => {
		const project = await declaredAppProject(null);
		expect(await fixtureFolder(project, appDeclaration())).not.toBeNull();
		expect(await fixtureFolder(project, appDeclaration({ fixture: 'gone' }))).toBeNull();
		expect(await fixtureFolder(project, appDeclaration({ fixture: 'server.ts' }))).toBeNull();
	});

	test('quotes an argument with a space or a shell character', () => {
		const declaration = appDeclaration({ command: ['bun', 'a&b', 'x.ts'] });
		expect(declaredCommandLine(declaration, 'D:/my data/copy')).toBe(
			'bun "a&b" x.ts --library "D:/my data/copy"',
		);
	});

	test.each(['-Dfoo.bar=1', '-x.y', '-a:b', '@args', 'a,b', '--port=1'])(
		'quotes %j, which PowerShell would read differently',
		(argument) => {
			const declaration = appDeclaration({ command: ['bun', argument] });
			expect(declaredCommandLine(declaration, 'D:/copy')).toBe(
				`bun "${argument}" --library D:/copy`,
			);
		},
	);

	test('refuses a program that needs quotes, and the word PowerShell keeps for itself', () => {
		for (const program of ['my app', '-x.y', ':a'])
			expect(problemOf(appDeclaration({ command: [program] }))).toContain('command.0');
		expect(problemOf(appDeclaration({ command: ['bun', '--%'] }))).toContain('command.1');
	});
});

describe('the address of an app', () => {
	test('is the declared port before a configured one', async () => {
		const project = await declaredAppProject(appDeclaration({ port: 47_321 }));
		await mkdir(join(project, 'config'));
		await writeFile(join(project, 'config', 'app.json'), '{"server":{"frontendPort":3330}}');
		expect(await projectAppUrl(project)).toBe('http://127.0.0.1:47321');
	});

	test('is unknown when the declaration is invalid', async () => {
		expect(await projectAppUrl(await declaredAppProject({ port: 1 }))).toBeNull();
	});
});

describe('aidd records app', () => {
	const project = async (): Promise<string> => {
		const dir = await recordsProject();
		await mkdir(join(dir, 'fixtures', 'library'), { recursive: true });
		return dir;
	};

	test('plans the declaration as one new file that reads back', async () => {
		const dir = await project();
		const snapshot = await readProjectSnapshot(dir);
		const plan = await planApp(snapshot, JSON.stringify(appDeclaration()));
		expect(plan.changes).toHaveLength(1);
		const [change] = plan.changes;
		expect(change?.path).toBe('app.json');
		expect(change?.before).toBeNull();
		expect(parseAppDeclaration(change?.after ?? '')).toEqual({
			declaration: appDeclaration(),
			kind: 'declared',
		});
	});

	test('replaces an earlier declaration', async () => {
		const dir = await project();
		await writeFile(join(dir, '.aidd', 'app.json'), '{}');
		const plan = await planApp(
			await readProjectSnapshot(dir),
			JSON.stringify(appDeclaration()),
		);
		expect(plan.changes[0]?.before?.toString()).toBe('{}');
	});

	test('refuses an invalid declaration and a fixture that is not there', async () => {
		const snapshot = await readProjectSnapshot(await project());
		await expect(planApp(snapshot, '{}')).rejects.toThrow('the app declaration: ');
		const gone = JSON.stringify(appDeclaration({ fixture: 'gone' }));
		await expect(planApp(snapshot, gone)).rejects.toThrow('the fixture gone is not a folder');
	});
});
