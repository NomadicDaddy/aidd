function tableCells(line: string | undefined): string[] | undefined {
	if (line === undefined || !/^\s*\|/.test(line)) return undefined;
	const inner = line.trim().replace(/^\|/, '').replace(/\|$/, '');
	return inner.split('|').map((cell) => cell.trim());
}

// GFM's delimiter row: each cell is one or more hyphens, with an optional colon at either end.
const isSeparator = (cells: string[] | undefined): boolean =>
	cells !== undefined && cells.every((cell) => /^:?-+:?$/.test(cell));

/** A table data row as [first cell, the rest]; headers (rows above a separator) are skipped. */
function tableRow(lines: readonly string[], index: number): [string, string] | undefined {
	const cells = tableCells(lines[index]);
	if (cells === undefined || cells.length < 2 || isSeparator(cells)) return undefined;
	if (isSeparator(tableCells(lines[index + 1]))) return undefined;
	const id = cells[0];
	if (!id) return undefined;
	return [id, cells.slice(1).join(' | ')];
}

/** The header above a table row, its cells joined: empty for a line outside a table with one. */
export function tableHeader(lines: readonly string[], index: number): string {
	for (let i = index; tableCells(lines[i]) !== undefined; i -= 1) {
		if (isSeparator(tableCells(lines[i]))) return tableCells(lines[i - 1])?.join(' | ') ?? '';
	}
	return '';
}

/** Every data row in the lines, as `tableRow` reads them, with the index of its line. */
export function tableRows(lines: readonly string[]): [string, string, number][] {
	return lines.flatMap((_, index) => {
		const row = tableRow(lines, index);
		return row === undefined ? [] : [[...row, index] as [string, string, number]];
	});
}
