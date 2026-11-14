import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

// remediation-20261105-applicability-editor-design-sweep-p2 (Jimmy #41027): the pair that ends an
// edit sits together in the editor's header, Cancel then the one primary, and the toolbar toggle is
// hidden while the editor is open. The JSON editor spans the card and leaves the matrix in view.
const tabs = join(import.meta.dir, '../../frontend/src/pages/audits/tabs');
const read = (name: string) => readFile(join(tabs, name), 'utf8');

describe('applicability mapping editor controls', () => {
	test('Cancel comes before Save Mapping in the editor header, and Cancel closes the editor', async () => {
		const [editor, tab] = await Promise.all([
			read('ApplicabilityMappingEditor.tsx'),
			read('ApplicabilityTab.tsx'),
		]);
		const header = editor.slice(
			editor.indexOf('<CardHeader'),
			editor.indexOf('title="Global Mapping JSON"'),
		);
		expect(header.indexOf('onClick={onCancel}')).toBeGreaterThan(-1);
		expect(header.indexOf('onClick={onCancel}')).toBeLessThan(header.indexOf('Save Mapping'));
		expect(header).toContain('variant="secondary"');
		expect(tab).toContain('onCancel={() => setEditorOpen(false)}');
	});

	test('the toolbar toggle is hidden, not disabled, while the editor is open', async () => {
		const tab = await read('ApplicabilityTab.tsx');
		expect(tab).toMatch(
			/editorOpen \? null : \(\s*<Button onClick=\{\(\) => setEditorOpen\(true\)\}/,
		);
		expect(tab).not.toContain('Cancel Edit');
	});

	test('the JSON textarea spans the card and is short enough to keep the matrix in view', async () => {
		const editor = await read('ApplicabilityMappingEditor.tsx');
		expect(editor).toContain('!max-w-none');
		expect(editor).toContain('min-h-[clamp(12rem,calc(100dvh-38rem),28rem)]');
		expect(editor).not.toContain('min-h-[clamp(22.5rem,calc(100dvh-24rem),42rem)]');
	});
});
