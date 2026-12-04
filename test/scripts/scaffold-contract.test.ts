import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

import {
	findManifestParityProblems,
	findScaffoldFrontendProblems,
	findScaffoldIdentityProblems,
	findScaffoldParityProblems,
} from '../../scripts/check-scaffold.ts';
import { SMOKE_QC_STEPS } from '../../scripts/smoke-qc.ts';

const ROOT = resolve(import.meta.dir, '..', '..');

describe('scaffold contract', () => {
	test('the live scaffold matches its root-owned contracts', () => {
		expect(findScaffoldParityProblems(ROOT)).toEqual([]);
	});

	test('dependency drift from the root manifest is rejected', () => {
		const root = {
			devDependencies: { eslint: '10.8.1' },
			engines: { bun: '>=1.4.2' },
			packageManager: 'bun@1.4.2',
		};
		const scaffold = {
			devDependencies: { eslint: '10.7.0' },
			engines: { bun: '>=1.4.2' },
			packageManager: 'bun@1.4.2',
			scripts: {
				'format:check': 'prettier --check .',
				lint: 'eslint .',
				preinstall: 'bun scripts/require-bun.ts',
				'smoke:qc': 'bun run typecheck',
				typecheck: 'tsc --noEmit',
			},
		};

		expect(findManifestParityProblems(root, scaffold)).toEqual([
			'scaffolding/package.json devDependency eslint must match package.json (10.7.0 != 10.8.1).',
		]);
	});

	test('missing scaffold quality scripts are rejected', () => {
		const manifest = {
			devDependencies: {},
			engines: { bun: '>=1.4.2' },
			packageManager: 'bun@1.4.2',
			scripts: {},
		};

		expect(findManifestParityProblems(manifest, manifest)).toEqual([
			'scaffolding/package.json must define the format:check script.',
			'scaffolding/package.json must define the lint script.',
			'scaffolding/package.json must define the preinstall script.',
			'scaffolding/package.json must define the smoke:qc script.',
			'scaffolding/package.json must define the typecheck script.',
		]);
	});

	test('a scaffold that is not a private, unnamed 0.1.0 package is rejected', () => {
		expect(findScaffoldIdentityProblems({ name: 'demo', version: '1.0.0' })).toEqual([
			'scaffolding/package.json must set "private": true.',
			'scaffolding/package.json must set "version": "0.1.0".',
			'scaffolding/package.json must not set a name; aidd names each copy.',
		]);
		expect(findScaffoldIdentityProblems({ private: true, version: '0.1.0' })).toEqual([]);
	});

	test('a scaffold frontend package off aidd frontend versions is rejected', () => {
		const owner = {
			dependencies: { react: '19.3.1' },
			devDependencies: { vite: '8.3.8' },
		};
		const scaffold = {
			dependencies: { react: '19.2.0' },
			devDependencies: { leftpad: '1.0.0', vite: '8.3.8' },
		};

		expect(findScaffoldFrontendProblems(owner, scaffold)).toEqual([
			'scaffolding/frontend/package.json dependencies react must match frontend/package.json (19.2.0 != 19.3.1).',
			'scaffolding/frontend/package.json devDependencies leftpad must match frontend/package.json (1.0.0 != missing).',
		]);
		expect(findScaffoldFrontendProblems(owner, owner)).toEqual([]);
	});

	test('root smoke:qc executes the scaffold contract', () => {
		expect(SMOKE_QC_STEPS.map((step) => step.command.join(' '))).toContain(
			'bun run check:scaffold',
		);
	});
});
