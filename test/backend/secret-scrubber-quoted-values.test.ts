import { describe, expect, test } from 'bun:test';

import {
	scrubSecretFields,
	scrubSecrets,
	StreamingSecretScrubber,
} from '../../shared/src/lib/secretScrubber.ts';

// A value in quotes was hidden only up to its first space, a cookie in JSON not at all, and names
// such as `clientSecret`, `passphrase` and `private_key` weren't known. All values are made up.

function scrubInPieces(text: string, size: number): string {
	const scrubber = new StreamingSecretScrubber();
	let out = '';
	for (let at = 0; at < text.length; at += size) out += scrubber.write(text.slice(at, at + size));
	return out + scrubber.flush();
}

// The text, and the same with the value hidden.
const HIDDEN: [text: string, expected: string][] = [
	['password="left right" kept', 'password="[REDACTED]" kept'],
	["password='left right' kept", "password='[REDACTED]' kept"],
	['db_password: "left, right; more" kept', 'db_password: "[REDACTED]" kept'],
	['log: password=\\"left right\\" kept', 'log: password=\\"[REDACTED]\\" kept'],
	['{"password":"left right","n":1}', '{"password":"[REDACTED]","n":1}'],
	['out {"password":"left \\"right\\" end","n":1}', 'out {"password":"[REDACTED]","n":1}'],
	[
		'out {\\"token\\":\\"left right\\",\\"n\\":1}',
		'out {\\"token\\":\\"[REDACTED]\\",\\"n\\":1}',
	],
	['password="left right\nkept', 'password="[REDACTED]\nkept'],
	["token: 'left right more\r\nkept", "token: '[REDACTED]\r\nkept"],
	['{"headers":{"cookie":"sid=left; b=right"}}', '{"headers":{"cookie":"[REDACTED]"}}'],
	['out "Set-Cookie": "sid=left; Path=/" kept', 'out "Set-Cookie": "[REDACTED]" kept'],
	['out {\\"COOKIE\\":\\"sid=left\\"} kept', 'out {\\"COOKIE\\":\\"[REDACTED]\\"} kept'],
	['clientSecret: leftright kept', 'clientSecret: [REDACTED] kept'],
	['webhookSecret="left right" kept', 'webhookSecret="[REDACTED]" kept'],
	['{"dbPassword":"leftright"}', '{"dbPassword":"[REDACTED]"}'],
	['out {"myApiKey":"leftright"} kept', 'out {"myApiKey":"[REDACTED]"} kept'],
	['passphrase=leftright kept', 'passphrase=[REDACTED] kept'],
	['private_key: "left right" kept', 'private_key: "[REDACTED]" kept'],
	['{"privateKey":"left right"}', '{"privateKey":"[REDACTED]"}'],
	// A backslash that belongs to the value doesn't take the closing quote with it.
	['log: {"password":"left right\\\\","n":1}', 'log: {"password":"[REDACTED]","n":1}'],
	["password='left\\'s right' kept", "password='[REDACTED]' kept"],
	[
		'out {\\"token\\":\\"left \\\\\\"right\\\\\\" end\\",\\"n\\":1}',
		'out {\\"token\\":\\"[REDACTED]\\",\\"n\\":1}',
	],
];

// A name without a value, and the next name in quotes (Morticia #130420).
const NAMES_IN_A_ROW = [
	'passphrase:\n"token": "left" kept',
	"clientSecret: \n'password': 'left right' kept",
	'"cookie": "set-cookie": "left right" kept',
	'token: "password": "secret": "left right" kept',
];

const KEPT = [
	'{"maxTokens":100,"inputTokens":5,"outputTokens":7}',
	'maxTokens: 100, inputTokens=5',
	'log("token:", value) and more',
	"print('password=' + name, end)",
	'password="" and more',
	'cookie = "banner text" stays',
	'{"cookies":"left right","secretary":"left right"}',
	'a passphrase with "left right" in it',
	'const keys = { private: "left right" };',
];

describe('a secret in quotes, a cookie in JSON and a name in camel case', () => {
	test.each(HIDDEN)('%j', (text, expected) => {
		expect(scrubSecrets(text)).toBe(expected);
		if (!text.startsWith('{')) {
			for (const size of [1, 2, 3, 7, 16]) expect(scrubInPieces(text, size)).toBe(expected);
		}
	});

	// JSON in pieces never reads as JSON, so the text rules have to hide it, too.
	test.each(HIDDEN)('in pieces nothing of the value is shown: %j', (text) => {
		for (const size of [1, 2, 3, 7, 16]) {
			expect(scrubInPieces(text, size)).not.toMatch(/left|right/);
		}
	});

	test.each(NAMES_IN_A_ROW)('the value behind the last name is hidden: %j', (text) => {
		for (const size of [1, 2, 3, 7, text.length]) {
			const shown = scrubInPieces(text, size);
			expect(shown).not.toMatch(/left|right/);
			expect(shown).toEndWith(' kept');
		}
	});

	test.each(KEPT)('stays: %j', (text) => {
		expect(scrubSecrets(text)).toBe(text);
		for (const size of [1, 2, 3, 7, 16]) expect(scrubInPieces(text, size)).toBe(text);
	});

	test('the fields of a payload follow the same names', () => {
		expect(
			scrubSecretFields({
				clientSecret: 'left',
				cookie: 'sid=left',
				maxTokens: 5,
				privateKey: 'left',
				'Set-Cookie': ['a=left', 'b=right'],
			}),
		).toEqual({
			clientSecret: '[REDACTED]',
			cookie: '[REDACTED]',
			maxTokens: 5,
			privateKey: '[REDACTED]',
			'Set-Cookie': '[REDACTED]',
		});
	});

	test('a value in quotes that outgrows the stream stays hidden to its closing quote', () => {
		const value = 'left right '.repeat(4_000);
		for (const quote of ['"', "'", '\\"']) {
			const shown = scrubInPieces(`a password=${quote}${value}end${quote} kept`, 1_000);
			expect(shown).not.toMatch(/left|right/);
			expect(shown).toEndWith(`${quote} kept`);
		}
	});

	// The quote that ends the value, or one inside it, can be split between two pieces.
	test.each([
		['"', '\\"'],
		["'", "\\'"],
		['\\"', '\\\\\\"'],
	])('a long value in %j keeps its quotes apart at every cut', (quote, inner) => {
		for (const filler of ['x', 'x y ']) {
			const start = `a password=${quote}${filler.repeat(20_000)}`;
			const text = `${start}${inner}left right${quote} kept`;
			for (let cut = start.length; cut <= start.length + inner.length + 1; cut += 1) {
				const scrubber = new StreamingSecretScrubber();
				const sent = scrubber.write(text.slice(0, cut)) + scrubber.write(text.slice(cut));
				const shown = sent + scrubber.flush();
				expect(shown).not.toMatch(/left|right/);
				expect(shown).toEndWith(`${quote} kept`);
			}
		}
	});

	// A value behind the name that another one ends with is still arriving, too.
	test.each(['token=\\"a ', 'token="a\\"', "token='a "])(
		'a long stream of %j is not held back as a whole',
		(unit) => {
			const startedAt = performance.now();
			scrubInPieces(unit.repeat(100_000), 4_000);
			expect(performance.now() - startedAt).toBeLessThan(2_000);
		},
	);

	test.each([
		"token='a b' ",
		'{"password":"a b","n":1},',
		"token='a ",
		'token:"a":',
		'aB',
		'a-',
		'token="',
		"x='",
		'aSecret',
		'\\"',
	])('a long line of %j is read in one pass', (unit) => {
		const text = unit.repeat(Math.ceil(400_000 / unit.length));
		const startedAt = performance.now();
		scrubSecrets(text);
		expect(performance.now() - startedAt).toBeLessThan(1_000);
	});
});
