import { describe, expect, test } from 'bun:test';

import { scrubSecrets, StreamingSecretScrubber } from '../../shared/src/lib/secretScrubber.ts';

// An empty token is an everyday case, such as a setting nobody filled in, and the headers of a
// request stand below each other. The next header's name was taken for the token and hidden, and
// then no rule found the value behind it.

const SECRET = 'Zq9Xw7Lp2TZq9Xw7Lp2TZq9Xw7Lp2T';

const EMPTY_TOKENS = [
	'authorization: bearer',
	'authorization: bearer ',
	'Authorization: Bearer',
	'authorization: bearer bearer',
	'authorization: BEARER BEARER',
	'authorization: bearer undefined',
	'Bearer',
];
const GAPS = [' ', '\n', '\r\n', '\\n', '\\r\\n', ', ', '\n> '];
const NEXT_FIELDS = [
	`Authorization: Basic ${SECRET}`,
	`authorization:basic ${SECRET}`,
	`Proxy-Authorization:Basic ${SECRET}`,
	`proxy-authorization: token ${SECRET}`,
	`x-api-key: ${SECRET}`,
	`x-api-key:${SECRET}`,
	`x-api-key: Bearer ${SECRET}`,
	`cookie: a=${SECRET}`,
	`password = ${SECRET}`,
	`password: token = ${SECRET}`,
];
const PIECES = [1, 3, 7];

function scrubInPieces(text: string, size: number): string {
	const scrubber = new StreamingSecretScrubber();
	let out = '';
	for (let at = 0; at < text.length; at += size) out += scrubber.write(text.slice(at, at + size));
	return out + scrubber.flush();
}

describe('a header without a token, with another secret after it', () => {
	test.each(EMPTY_TOKENS)('after %j the next value is hidden', (first) => {
		for (const gap of GAPS) {
			for (const next of NEXT_FIELDS) {
				const text = `${first}${gap}${next}\nkept`;
				const results = [
					scrubSecrets(text),
					...PIECES.map((size) => scrubInPieces(text, size)),
				];
				for (const result of results) {
					expect(result, text).not.toContain(SECRET);
					expect(result, text).toEndWith('\nkept');
				}
			}
		}
	});

	test('a long run of such headers is read in one pass', () => {
		const text = 'authorization: bearer\n'.repeat(60_000);
		const startedAt = performance.now();
		scrubSecrets(text);
		expect(performance.now() - startedAt).toBeLessThan(5_000);
	});
});
