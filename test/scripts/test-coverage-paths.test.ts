import { describe, expect, test } from 'bun:test';

import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { normalizeCoverageFile } from '../../scripts/lib/test-coverage/paths.ts';

import { testTempDir } from '../_helpers/temp.ts';

describe('coverage source paths', () => {
	test('normalize Windows and relative paths to repository-relative forward slashes', async () => {
		const root = await testTempDir('aidd-coverage-paths-');

		expect(normalizeCoverageFile(root, join(root, 'cli', 'src', 'covered.ts'))).toBe(
			'cli/src/covered.ts',
		);
		expect(normalizeCoverageFile(root, 'frontend\\src\\App.tsx')).toBe('frontend/src/App.tsx');
	});

	test('reject a source file outside the project root', async () => {
		const root = await testTempDir('aidd-coverage-paths-');
		const outside = join(tmpdir(), 'outside-coverage.ts');

		expect(() => normalizeCoverageFile(root, outside)).toThrow(
			'Coverage file is outside the project root',
		);
	});
});
