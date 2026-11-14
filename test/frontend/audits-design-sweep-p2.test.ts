import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

import type { AuditAssuranceBucket } from '../../frontend/src/api/types.ts';

import { bucketLabels } from '../../frontend/src/lib/projectPresentation.ts';
import { bucketGroupLabel } from '../../frontend/src/pages/audits/tabs/matrixBucketGroups.ts';

const TABS = resolve(import.meta.dir, '../../frontend/src/pages/audits/tabs');
const read = (name: string): Promise<string> => Bun.file(resolve(TABS, name)).text();

// remediation-20261105-audits-applicability-design-sweep-p2: a grouped column says it is a span.
describe('applicability grouped column', () => {
	const span: AuditAssuranceBucket[] = [
		'multi_user_local',
		'private_team',
		'internet_single_org',
		'public_multi_tenant',
		'critical_regulated',
	];

	test('a span names its range, count and every bucket in order', () => {
		const label = bucketGroupLabel({ buckets: span }, bucketLabels);
		expect(label.label).toBe(
			`${bucketLabels.multi_user_local} – ${bucketLabels.critical_regulated}`,
		);
		expect(label.count).toBe(5);
		expect(label.members).toEqual(span.map((bucket) => bucketLabels[bucket]));
	});

	test('a single bucket is its own label, with no count', () => {
		const label = bucketGroupLabel({ buckets: ['private_team'] }, bucketLabels);
		expect(label).toEqual({
			count: 1,
			label: bucketLabels.private_team,
			members: [bucketLabels.private_team],
		});
	});

	test('the table header and the narrow card both render the same heading', async () => {
		const tab = await read('ApplicabilityTab.tsx');
		const headings =
			tab.match(/<BucketGroupHeading\s+group=\{bucketGroupLabel\(group, bucketLabels\)\}/g) ??
			[];
		expect(headings).toHaveLength(2);
		const cells = await read('matrixCells.tsx');
		expect(cells).toContain(
			"const listing = `${String(group.count)} buckets: ${group.members.join(', ')}`;",
		);
		expect(cells).toContain('<Tooltip content={listing}>');
		// No aria-label on the role-less span (Morticia #49519): text plus describedby carry it.
		expect(cells).not.toContain('aria-label={`${group.label}, ${listing}`}');
		expect(cells).toContain('<span className="cursor-help rounded-sm" tabIndex={0}>');
		expect(cells).toContain('· {group.count} buckets');
	});
});

// remediation-20261105-audits-catalog-design-sweep-p2.
describe('catalog ranks and selection', () => {
	test('launch targets are a micro-label row, and the catalog header is the one title', async () => {
		const targets = await read('LaunchTargetsCard.tsx');
		expect(targets).not.toContain('<CardHeader');
		expect(targets).toMatch(
			/<span className=\{`text-muted-foreground \$\{microLabelClass\}`\}>\s*Launch targets\s*<\/span>/u,
		);
		expect(targets).toContain(
			'{selectedProjectIds.length} of {projects.length} projects selected',
		);
		expect(await read('CatalogTab.tsx')).toContain('title="Audit Catalog"');
	});

	test('the first-load audit opens in the editor but is tinted only after a user pick', async () => {
		const tab = await read('CatalogTab.tsx');
		expect(tab).toContain('highlightSelected={userPickedAudit}');
		expect(tab).toMatch(
			/onSelectAudit: \(name\) => \{\s*setUserPickedAudit\(true\);\s*setSelectedAudit\(name\);/u,
		);
		// The first-load selection sets the audit directly, never through the user path.
		expect(tab).toMatch(
			/setSelectionInitialized\(true\);\s*setSelectedAudit\(firstVisibleAudit\);/u,
		);
		const table = await read('CatalogTable.tsx');
		// Changed expectation (remediation-20261105-audit-definition-design-sweep-p2): the picked-row
		// test moved into isPicked(), which both the row tint and its teal edge use.
		expect(table).toContain(
			'const isPicked = (name: string): boolean => highlightSelected && selectedAudit === name;',
		);
		expect(table).toContain("isPicked(item.name) ? 'bg-accent-muted");
		expect(table).toContain('aria-pressed={selectedAudit === item.name}');
		const cards = await read('CatalogCards.tsx');
		expect(cards).toContain('const active = highlightSelected && open;');
		expect(cards).toContain('aria-pressed={open}');
	});
});

// remediation-20261105-audits-overrides-design-sweep-p2.
describe('overrides', () => {
	test('a required audit switched off is a named danger state, not a plain override', async () => {
		const list = await read('OverridesList.tsx');
		expect(list).toMatch(
			/inheritedValue === 'required' &&\s*\(value === 'disabled' \|\| value === 'excluded'\)/u,
		);
		expect(list).toContain("contradictsRequired ? toneText.red : 'text-muted-foreground'");
		expect(list).toMatch(/<Badge casing="preserve" tone="red">\s*Overrides required/u);
		expect(list).not.toMatch(/contradictsRequired[^\n]*amber/u);
	});

	test('the inherited value has its own column header', async () => {
		const list = await read('OverridesList.tsx');
		const heads = list
			.match(/<th [^>]*scope="col">\s*(\w+)/gu)
			?.map((th) => th.trim().split(/\s+/u).at(-1));
		expect(heads).toEqual(['Audit', 'Inherited', 'Override']);
		expect(list).toContain('aria-describedby={inheritedId}');
	});

	test('the desktop scrollport ends on a row boundary', async () => {
		const { snapToWholeRows } = await import('../../frontend/src/hooks/useViewportFill.ts');
		// 40px head, 44px rows: 600px holds the head and 12 whole rows (568), not 12.9.
		expect(snapToWholeRows(600, 40, 44)).toBe(568);
		expect(snapToWholeRows(568, 40, 44)).toBe(568);
		// Too small for even one row, or no row measured: left as measured.
		expect(snapToWholeRows(70, 40, 44)).toBe(70);
		expect(snapToWholeRows(600, 40, 0)).toBe(600);
		expect(await read('OverridesList.tsx')).toContain('snapRows: true');
	});
});

// remediation-20261105-audit-definition-design-sweep-p2: the editor sits after the table, so the
// picked row keeps a persistent selected state and the doc comment says where the editor is.
describe('audit definition editor', () => {
	test('the picked row carries the sidebar active tone and a teal edge', async () => {
		const table = await read('CatalogTable.tsx');
		expect(table).toContain(
			"isPicked(item.name) ? 'bg-accent-muted text-accent-muted-foreground'",
		);
		expect(table).toContain(
			"isPicked(item.name) ? 'shadow-[inset_3px_0_0_var(--color-accent)]' : ''",
		);
	});

	test('the doc comment places the editor after the table, not under its row', async () => {
		const editor = await read('AuditDefinitionEditor.tsx');
		expect(editor).toContain(
			'It runs full width after the catalog table, not under the row it',
		);
		expect(editor).not.toContain('It runs full width under the row it edits');
	});
});
