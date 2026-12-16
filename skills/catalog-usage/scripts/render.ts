import type { InventoryRow, WindowCoverage } from './classify.ts';

export interface ReportMeta {
	/** Local date the report is for, YYYY-MM-DD. */
	date: string;
	/** Problems found while reading sources, such as a recipe-badge list out of step. */
	warnings: readonly string[];
	window: WindowCoverage;
}

function cell(text: string): string {
	return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function isoDate(epochMs: null | number): string {
	return epochMs === null ? 'unknown' : new Date(epochMs).toISOString().slice(0, 10);
}

function referencedCell(row: InventoryRow): string {
	if (!row.referenced) return row.sources.length > 0 ? 'no (docs only)' : 'no';
	const names = row.sources
		.filter((source) => source.kind !== 'docs')
		.map((source) => `${source.kind}: ${source.name}`);
	return `yes (${names.join('; ')})`;
}

function table(rows: readonly InventoryRow[], withCategory: boolean): string[] {
	const head = withCategory
		? '| Skill | Category | Referenced | Panel launches | Last invoked | Specialist | Disposition | Reason |'
		: '| Recipe | Referenced | Panel launches | Last invoked | Specialist | Disposition | Reason |';
	const rule = withCategory
		? '| --- | --- | --- | --- | --- | --- | --- | --- |'
		: '| --- | --- | --- | --- | --- | --- | --- |';
	return [
		head,
		rule,
		...rows.map((row) => {
			const cells = [
				`\`${row.id}\``,
				...(withCategory ? [row.category ?? 'unknown'] : []),
				referencedCell(row),
				row.launches === null ? 'unknown' : String(row.launches),
				isoDate(row.lastInvoked),
				row.specialist ? 'yes' : 'no',
				row.disposition,
				row.reason,
			];
			return `| ${cells.map(cell).join(' | ')} |`;
		}),
	];
}

function count(rows: readonly InventoryRow[], disposition: InventoryRow['disposition']): number {
	return rows.filter((row) => row.disposition === disposition).length;
}

/**
 * Render the catalog-usage report.
 * @param rows One row per bundled recipe and skill.
 * @param meta The date, window coverage and source warnings.
 * @returns The report's Markdown.
 */
export function renderReport(rows: readonly InventoryRow[], meta: ReportMeta): string {
	const recipes = rows.filter((row) => row.kind === 'recipe');
	const skills = rows.filter((row) => row.kind === 'skill');
	const lines = [
		`# Catalog usage, ${meta.date}`,
		'',
		`This inventories ${recipes.length} bundled recipes and ${skills.length} bundled skills. It reports idle items and retires nothing: it deletes, renames and disables no catalog entry.`,
		'',
		`- **Window:** the last ${meta.window.days} days. ${meta.window.note}`,
		'- **Panel launches** counts launches the aidd panel recorded, including recipe steps. Use inside a run or directly in an agent session is never recorded, so a zero is a zero of panel launches.',
		'- **Last invoked** is the newest recorded launch, or `unknown`. `never` is not reported, because no source proves when an id first became launchable.',
		'- **Retirement** is suggested only for an item nothing references, with a known zero in a covered window. Anything `unknown` keeps it.',
		`- **Dispositions:** ${count(rows, 'keep')} keep, ${count(rows, 'document-as-specialist')} document-as-specialist, ${count(rows, 'candidate-for-retirement')} candidate-for-retirement.`,
		'',
	];
	if (meta.warnings.length > 0) {
		lines.push('## Warnings', '', ...meta.warnings.map((warning) => `- ${warning}`), '');
	}
	lines.push(
		'## Recipes',
		'',
		...table(recipes, false),
		'',
		'## Skills',
		'',
		...table(skills, true),
		'',
		'## Follow-on candidates',
		'',
		'- A last-invoked column on the Skills and Recipes catalog pages. The catalog payload carries no such field, and adding one needs its own endpoint, so it is out of scope for this report.',
		'',
	);
	return lines.join('\n');
}
