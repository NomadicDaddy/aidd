import { expect, test } from 'bun:test';

import {
	scrubSecretFields,
	scrubSecrets,
	StreamingSecretScrubber,
} from 'aidd-shared/lib/secretScrubber';

// Authorization headers whose quotes don't show what belongs together. The value is then hidden to
// the end of its line or list entry.

const TOKEN = 'Zq9Xw7Lp2T'.repeat(3);

function inPieces(text: string, size: number): string {
	const scrubber = new StreamingSecretScrubber();
	let out = '';
	for (let at = 0; at < text.length; at += size) out += scrubber.write(text.slice(at, at + size));
	return out + scrubber.flush();
}

test.each([
	[
		'a part whose quotes count like those of a valid header',
		'Authorization: Bearer ="id="a",<T>',
	],
	['a named part after a scheme', 'x Authorization: Bearer sig="id="a",<T>" more'],
	['a named part behind an empty pair', `Authorization:''sig="""<T>`],
	['an empty pair on both sides of a sign', `Authorization:''=""<T>`],
	['a word between two empty pairs', `Authorization: ""Bearer''<T>' more`],
	['a pair that closed before a word', `\\"Authorization:\\"/''<T>`],
	['a key with a colon inside its quotes', '{\\"Authorization:\\":\\"<T>\\",\\"n\\":1}'],
	['a quoted name and a quoted scheme around an equals sign', `-H "Authorization:"="Bearer""<T>`],
	['the same in single quotes', `x 'Authorization: '='Basic''<T>' next`],
	['a key with a colon and a space', '\\"Authorization: \\":\'<T>'],
])('hides a value with %s, whole and in pieces', (_name, shape) => {
	const text = `${shape.replace('<T>', TOKEN)}\nthe next line\n`;
	const whole = scrubSecrets(text);
	expect(whole).not.toContain(TOKEN);
	expect(whole).toEndWith('\nthe next line\n');
	for (let size = 1; size < 12; size++) expect(inPieces(text, size)).toBe(whole);
});

test.each(['Basic Bearer \n', 'Digest Bearer\r\n', 'Basic Bearer\n\t'])(
	'hides a value after a second scheme and a line break in a list entry: %j',
	(start) => {
		const list = ['Authorization:', `${start}${TOKEN}`, 'the next entry'];
		expect(scrubSecretFields(list)).toEqual([list[0], '[REDACTED]', list[2]]);
		const line = `args ${JSON.stringify(list)}`;
		expect(scrubSecrets(line)).not.toContain(TOKEN);
		expect(scrubSecrets(line)).toEndWith(',"the next entry"]');
	},
);

test.each([
	`Authorization: Basic sig=:"Bearer\nBearer ${TOKEN}`,
	`Bearer Bearer ${TOKEN}`,
	`Bearer Bearer aBearer ${TOKEN}`,
	`Authorization:''\nBearer Bearer /Bearer ${TOKEN}`,
	`Authorization: Bearer bearer ${TOKEN}`,
	`authorization: bearer bearer ${TOKEN}`,
	`{"authorization":"bearer bearer ${TOKEN}"}`,
	`AUTHORIZATION: BEARER BEARER ${TOKEN}`,
	`authorization: Basic bearer ${TOKEN}`,
])('hides a token after a repeated Bearer, whole and in pieces: %j', (start) => {
	const text = `${start} more\n`;
	const whole = scrubSecrets(text);
	expect(whole).not.toContain(TOKEN);
	expect(whole).toEndWith(' more\n');
	for (let size = 1; size < 12; size++) expect(inPieces(text, size)).not.toContain(TOKEN);
});

test('hides a token on the line after a hidden line that ends in Bearer', () => {
	const out = scrubSecrets(`Authorization:''sig=''a Bearer\n${TOKEN} more`);
	expect(out).not.toContain(TOKEN);
	expect(out).toEndWith(' more');
});

test.each([
	['{"m":"x Authorization: Digest username=\\"a\\", r=\\"b\\"","done":true', '","done":true'],
	[
		`curl -H 'Authorization: Digest username="a", r="b"' https://host.test`,
		"' https://host.test",
	],
	['log "Authorization: Basic abcd" sent to "x"', '" sent to "x"'],
])('keeps the text after a header whose quotes pair up: %s', (text, rest) => {
	expect(scrubSecrets(text)).toEndWith(rest);
});
