import { detectPrettierJsonStyle, printJson } from '../json-format.ts';
import { RecordRefusal } from './types.ts';

/** Turns a JSON value into file text in one fixed layout. */
export type JsonPrinter = (value: unknown) => string;

/** Wrap a printer so it keeps the file's line endings and its final newline, or the lack of one. */
function withEndings(raw: string, print: JsonPrinter): JsonPrinter {
	const crlf = raw.includes('\r\n');
	const finalNewline = raw.endsWith('\n');
	return (value) => {
		const printed = print(value);
		const ended = finalNewline ? printed : printed.replace(/\n$/u, '');
		return crlf ? ended.replaceAll('\n', '\r\n') : ended;
	};
}

/**
 * The layouts a file may be in: prettier's canonical form with sorted keys (jsonRecursiveSort), the
 * same form with the file's own key order (prettier without the sort plugin), and plain
 * `JSON.stringify` output with the file's indent unit. One file can fit more than one detection, so
 * each candidate is tried and the caller keeps the one that reproduces the file.
 */
function candidatePrinters(raw: string): JsonPrinter[] {
	const text = raw.replaceAll('\r\n', '\n');
	const prettier = detectPrettierJsonStyle(text);
	const indent = /^(\t+| +)"/u.exec(text.split('\n', 2)[1] ?? '')?.[1];
	const printers: JsonPrinter[] = [];
	if (prettier !== null) printers.push((value) => printJson(value, prettier));
	if (indent !== undefined) {
		const unsorted = {
			indent,
			indentWidth: indent === '\t' ? 4 : indent.length,
			keepKeyOrder: true,
			printWidth: 100,
		};
		printers.push((value) => printJson(value, unsorted));
		printers.push((value) => `${JSON.stringify(value, null, indent)}\n`);
	}
	return printers.map((print) => withEndings(raw, print));
}

/**
 * The printer that reproduces `raw` exactly. It is proven, not assumed: the unchanged value must
 * print back to the same bytes, or the operation is refused, because any other printer would
 * reflow lines the operation never meant to touch.
 * @param path The file's path from `.aidd`, for the refusal message.
 * @param raw The file's current text.
 * @returns A printer that keeps the file's layout.
 */
export function layoutPrinter(path: string, raw: string): JsonPrinter {
	let value: unknown;
	try {
		value = JSON.parse(raw) as unknown;
	} catch {
		throw new RecordRefusal(`${path} is not valid JSON`);
	}
	const printer = candidatePrinters(raw).find((print) => print(value) === raw);
	if (printer === undefined) {
		throw new RecordRefusal(
			`${path} has a layout this command cannot reproduce byte for byte. It reprints prettier's ` +
				'canonical JSON (keys sorted or in their own order) and JSON.stringify output; an object ' +
				'or a long array kept on one line by hand is neither. Rewrite the file in one of those ' +
				'layouts as its own change, then run the command again',
		);
	}
	return printer;
}

/**
 * The printer for a new file: the layout `model` has (the project's roadmap or a sibling record),
 * or prettier's canonical form when there is no model to copy.
 * @param modelPath The model file's path from `.aidd`, for a refusal.
 * @param model The model file's text, or null.
 * @returns A printer for the new file.
 */
export function newFilePrinter(modelPath: string, model: null | string): JsonPrinter {
	return model === null ? (value) => printJson(value) : layoutPrinter(modelPath, model);
}
