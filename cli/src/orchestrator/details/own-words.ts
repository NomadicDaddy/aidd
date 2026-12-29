import { markerLinePattern, readResultJson } from 'aidd-shared/agent/result-marker';

/** One text of the agent, line for line as it wrote it and without what it quotes. */
export interface AgentText {
	/** `written` with every quoted character blanked out, so line numbers and lengths agree. */
	own: string;
	written: string;
}

// Neither a space nor a word character, so what is left on both sides never joins into a phrase.
const HIDDEN = '#';

const listMarkers = '\\s*(?:(?:[-*+]|\\d+[.)])\\s+)*';
const blockQuoteLine = new RegExp(`^${listMarkers}>`);
// A note of the agent's own in the form of a block quote: > [!WARNING], > **Note:** or > **Note**:
const ownNoteOpening = new RegExp(`^${listMarkers}>\\s*(?:\\[!|\\*\\*[^*\\n]+(?::\\*\\*|\\*\\*:))`);
const fenceOpening = new RegExp(`^${listMarkers}(\`{3,}(?!.*\`)|~{3,})`);
// Where a quotation can't run on from the line before: a blank or hidden line, a list item, a
// heading or a table row.
const blockStart = /^\s*(?:$|#|\||(?:[-*+]|\d+[.)])\s)/;

const wordCharacter = /[\p{L}\p{N}]/u;
// Words that begin with an apostrophe: 'em, 'til, '90s.
const leadingApostrophe = /^'(?:em|n|til|tis|twas|\d{2}s?)\b/i;
const beforeAnOpeningMark = /[\s([{|=:,;/\\\-–—]/;

/**
 * The texts of one agent message: its prose, and each string in its AIDD_RESULT payload. The payload
 * is read as JSON first. Its strings are the agent's words too, often a whole report, and the
 * quotation marks JSON puts around them quote nothing. A payload that is no valid JSON counts as
 * written, with nothing left out: its marks can't be told from the agent's.
 *
 * @param message One assistant_text chunk.
 */
export function agentTexts(message: string): AgentText[] {
	const payloads: AgentText[] = [];
	let prose = '';
	let proseStart = 0;
	for (const marker of message.matchAll(markerLinePattern)) {
		const start = marker.index + marker[0].length;
		const json = readResultJson(message, start);
		const strings = json === undefined ? undefined : stringsInJson(json);
		const payload = strings ? json : brokenPayload(message.slice(start), json);
		if (payload === undefined) continue;
		payloads.push(...(strings?.map(agentText) ?? [{ own: payload, written: payload }]));
		prose += message.slice(proseStart, marker.index);
		proseStart = message.indexOf(payload, start) + payload.length;
	}
	prose += message.slice(proseStart);
	return [agentText(prose), ...payloads];
}

function agentText(written: string): AgentText {
	return { own: withoutQuotedWords(written), written };
}

/** A payload that is no valid JSON: a placeholder, an unescaped path, a text cut short. It ends
 * where its braces balance, if they do, and at the next marker at the latest. */
function brokenPayload(afterMarker: string, balanced: string | undefined): string | undefined {
	const payload = balanced ?? afterMarker.trimStart();
	if (!payload.startsWith('{')) return undefined;
	const next = payload.search(markerLinePattern);
	return next === -1 ? payload : payload.slice(0, next);
}

/** Every string value, or undefined when it is no valid JSON. */
function stringsInJson(json: string): string[] | undefined {
	const strings: string[] = [];
	try {
		JSON.parse(json, (_key, value: unknown) => {
			if (typeof value === 'string') strings.push(value);
			return value;
		});
	} catch {
		return undefined;
	}
	return strings;
}

/**
 * The text with everything the agent only quotes blanked out: fenced code, Markdown block quotes,
 * inline code and words in quotation marks. What an agent quotes is somebody else's sentence or an
 * example, so a phrase in it says nothing about the agent's own run. Length and line breaks stay, so
 * a line of the result is the same line of the text.
 *
 * In doubt words count as the agent's own, because a missed admission lets unverified work pass:
 * a quotation mark that is never closed hides nothing, and no quotation runs past its paragraph,
 * list item or table row. A block quote that opens as a note, with [!WARNING] or a bold label, is the
 * agent's own. A stray mark can still pair with a later one in the same paragraph, a backtick with a
 * code span or a quotation mark with an inch sign, and hide the words between them.
 *
 * @param text One message of the agent, as it was written.
 */
function withoutQuotedWords(text: string): string {
	const lines = hideQuotedLines(text.split('\n'));
	const blocks: string[][] = [];
	for (const line of lines) {
		const current = blocks.at(-1);
		if (current === undefined || blockStart.test(line)) blocks.push([line]);
		else current.push(line);
	}
	return blocks.map((block) => hideQuotedSpans(block.join('\n'))).join('\n');
}

function hidden(text: string): string {
	return text.replace(/[^\n]/g, HIDDEN);
}

function hideQuotedLines(lines: readonly string[]): string[] {
	let hiddenThrough = -1;
	return lines.map((line, index) => {
		if (index > hiddenThrough) hiddenThrough = fenceEnd(lines, index) ?? hiddenThrough;
		return index <= hiddenThrough || inQuotedBlock(lines, index) ? hidden(line) : line;
	});
}

/** Whether the line stands in a block quote that doesn't open as the agent's own note. */
function inQuotedBlock(lines: readonly string[], index: number): boolean {
	const isQuoted = (at: number): boolean => blockQuoteLine.test(lines[at] ?? '');
	if (!isQuoted(index)) return false;
	let first = index;
	while (isQuoted(first - 1)) first--;
	return !ownNoteOpening.test(lines[first] ?? '');
}

/** The line that closes the fence opened at `start`; none when no fence opens there or it stays open. */
function fenceEnd(lines: readonly string[], start: number): number | undefined {
	const fence = fenceOpening.exec(lines[start] ?? '')?.[1];
	if (fence === undefined) return undefined;
	const closing = new RegExp(`^\\s*${fence.charAt(0)}{${fence.length},}\\s*$`);
	const end = lines.findIndex((line, index) => index > start && closing.test(line));
	return end === -1 ? undefined : end;
}

function hideQuotedSpans(block: string): string {
	let text = block.replace(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, hidden);
	// Single marks last: by then an apostrophe inside a double quotation is hidden and pairs with none.
	for (const markAt of [
		curlyMark('“', '”'),
		straightMark('"'),
		curlyMark('‘', '’'),
		straightMark("'"),
	]) {
		for (const [start, end] of pairs(text, markAt)) {
			text = text.slice(0, start) + hidden(text.slice(start, end)) + text.slice(end);
		}
	}
	return text;
}

type Mark = 'close' | 'either' | 'open' | undefined;
type MarkAt = (text: string, index: number) => Mark;

/** Every closed quotation as [start, end). A closing mark takes the nearest opening one, so a stray
 * opening mark before a real quotation stays open instead of hiding the words between them. */
function pairs(text: string, markAt: MarkAt): [number, number][] {
	const found: [number, number][] = [];
	const open: number[] = [];
	for (let index = 0; index < text.length; index++) {
		const mark = markAt(text, index);
		if (mark === undefined) continue;
		const start = mark === 'open' ? undefined : open.pop();
		if (start !== undefined) found.push([start, index + 1]);
		else if (mark !== 'close') open.push(index);
	}
	return found;
}

function straightMark(mark: string): MarkAt {
	return (text, index) => {
		if (text[index] !== mark) return undefined;
		const opens = opensAt(text, index);
		const closes = closesAt(text, index);
		if (opens && closes) return 'either';
		if (opens) return 'open';
		return closes ? 'close' : undefined;
	};
}

function curlyMark(opening: string, closing: string): MarkAt {
	return (text, index) => {
		if (text[index] === opening) return 'open';
		// ’ is also the typographic apostrophe, so inside a word it closes nothing.
		return text[index] === closing && closesAt(text, index) ? 'close' : undefined;
	};
}

/** A mark inside or after a word is an apostrophe or an inch sign, and opens nothing. */
function opensAt(text: string, index: number): boolean {
	if (
		!/\S/.test(text.charAt(index + 1)) ||
		leadingApostrophe.test(text.slice(index, index + 7))
	) {
		return false;
	}
	// Emphasis around a quotation or a word is looked through: **"x"**, **aidd**'s.
	let before = index - 1;
	while (before >= 0 && /[*_~]/.test(text.charAt(before))) before--;
	return before < 0 || beforeAnOpeningMark.test(text.charAt(before));
}

function closesAt(text: string, index: number): boolean {
	return /\S/.test(text.charAt(index - 1)) && !wordCharacter.test(text.charAt(index + 1));
}
