// A record's spec split into the parts a fold has to keep: its numbered criteria, and the
// paragraphs before, between and after them.

/** One numbered criterion, with its following lines and sub-points. */
export interface Criterion {
	number: number;
	/** The criterion's text without its number. */
	text: string;
}

export interface SpecParts {
	criteria: Criterion[];
	paragraphs: string[];
}

/** A criterion starts at the left margin; an indented number is a sub-point of the one above. */
const NUMBERED = /^(\d+)[.)](?=\s|$)/u;
const HEADING = /^#{1,6}\s/u;
const FENCE = /^\s*(`{3,}|~{3,})/u;

/** The line that closes the code fence opened at `start`, or `start` when nothing closes it. */
function fenceEnd(lines: string[], start: number): number {
	const mark = FENCE.exec(lines[start] ?? '')?.[1];
	if (mark === undefined) return start;
	const end = lines.findIndex((line, index) => {
		const text = line.trim();
		return (
			index > start && text.startsWith(mark) && text === mark.charAt(0).repeat(text.length)
		);
	});
	return end === -1 ? start : end;
}

/** Collects lines into the open criterion or paragraph. */
class PartCollector {
	readonly parts: SpecParts = { criteria: [], paragraphs: [] };
	#afterBlank = false;
	#lines: string[] = [];
	#number: null | number = null;

	/** Add a line, or a whole code block, to the part it belongs to. */
	add(line: string, block: string): void {
		const digits = NUMBERED.exec(line);
		if (digits !== null) {
			this.close();
			this.#number = Number(digits[1]);
			this.#lines = [block.slice(digits[0].length)];
		} else if (line.trim() === '') {
			if (this.#number === null) this.close();
			this.#afterBlank = true;
			return;
		} else {
			// After a blank line only an indented line still belongs to the criterion.
			if (HEADING.test(line) || (this.#afterBlank && /^\S/u.test(line))) this.close();
			this.#lines.push(block);
		}
		this.#afterBlank = false;
	}

	/** End the open part and keep it. */
	close(): void {
		const text = this.#lines.join('\n').trim();
		if (this.#number !== null) this.parts.criteria.push({ number: this.#number, text });
		else if (text !== '') this.parts.paragraphs.push(text);
		this.#lines = [];
		this.#number = null;
	}
}

/**
 * Split a spec into its numbered criteria and the paragraphs around them. A criterion runs to the
 * next number, the next heading, or a line at the left margin after a blank line. Numbers and
 * blank lines inside a code block split nothing.
 * @param spec The spec text.
 * @returns Its parts, each kind in order.
 */
export function specParts(spec: string): SpecParts {
	const lines = spec.split(/\r?\n/u);
	const collector = new PartCollector();
	for (let index = 0; index < lines.length; index++) {
		const start = index;
		index = fenceEnd(lines, start);
		collector.add(lines[start] ?? '', lines.slice(start, index + 1).join('\n'));
	}
	collector.close();
	return collector.parts;
}
