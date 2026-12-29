import { describe, expect, test } from 'bun:test';
import { SECRET_REDACTED, StreamingSecretScrubber } from 'aidd-shared/lib/secretScrubber';

// A stream holds back what can still become a secret, and at most 16,384 characters. A finished secret
// that lay across that limit went out in two pieces, and no rule recognized either. Every value is assembled while the test runs.
const value = 'Zq9Xw7Lp2T'.repeat(4);
const long = 'Kd8Rv3Nc6J'.repeat(15);
const base64 = (json: object): string => Buffer.from(JSON.stringify(json)).toString('base64url');
const longJwt = [base64({ alg: 'RS256', x5c: long.repeat(4) }), base64({ sub: long }), long].join(
	'.',
);

const SECRETS: Record<string, { parts: string[]; text: string }> = {
	'a bearer token': { parts: [value], text: `Bearer ${value}` },
	'a cookie header with several long cookies': {
		parts: [long, value],
		text: `Cookie: a=${long}; b=${long}; c=${value}`,
	},
	'a key in a query': { parts: [value], text: `https://a.test/x?key=${value}&z=3` },
	'a long Google access token': { parts: [long], text: `ya29.${long}${long}${long}` },
	'a long JWT': { parts: longJwt.split('.'), text: longJwt },
	'a password in a URL': { parts: [value], text: `postgresql://app:${value}@db.test/x` },
	'an assignment': { parts: [value], text: `api_key=${value}` },
	'an sk- key': { parts: [value], text: `sk-${value}` },
	'two keys in a row': { parts: [value, long], text: `sk-${value},sk-${long}` },
};

const CONTEXTS: Record<string, (secret: string) => string> = {
	'before a bracket': (secret) => `it printed (${secret}) and went on\n`,
	'before a quote': (secret) => `it printed "${secret}" and went on\n`,
	'in long JSON without spaces': (secret) =>
		`{"a":"${'x'.repeat(300)}","t":"${secret}","z":"${'y'.repeat(400)}"}\n`,
};

/** The text's output when it arrives in pieces that end at these places. */
function streamed(text: string, ends: number[]): string {
	const scrubber = new StreamingSecretScrubber();
	let out = '';
	let from = 0;
	for (const end of [...ends, text.length]) {
		out += scrubber.write(text.slice(from, end));
		from = end;
	}
	return out + scrubber.flush();
}

/** Every eight characters in a row of these parts that the output still shows. */
function shown(parts: string[], out: string): string[] {
	return parts.flatMap((part) =>
		Array.from({ length: part.length - 7 }, (_, at) => part.slice(at, at + 8)).filter((piece) =>
			out.includes(piece),
		),
	);
}

describe.each(Object.keys(SECRETS))('streaming %s', (name) => {
	test.each(Object.keys(CONTEXTS))('%s shows no piece of it', (context) => {
		const { parts, text } = SECRETS[name] ?? { parts: [], text: '' };
		const full = `${CONTEXTS[context]?.(text) ?? ''}the next line\n`;
		const splits = Array.from({ length: full.length - 1 }, (_, at) => [at + 1]);
		const chunks = [1, 7, 100, 256, 257].map((size) =>
			Array.from({ length: Math.floor((full.length - 1) / size) }, (_, n) => (n + 1) * size),
		);
		for (const ends of [...splits, ...chunks]) {
			const out = streamed(full, ends);
			expect(shown(parts, out)).toEqual([]);
			expect(out).toEndWith('the next line\n');
		}
	});
});

// The header ends at its quote, so what follows is held for itself while it is still arriving.
describe('a secret after a header in quotes, cut before it is complete', () => {
	const code = '+a.b(c)'.repeat(40);
	const url = `https://user:${value}`;
	const AFTER: Record<string, [string, string]> = {
		'in plain quotes': [`x="Authorization: ${long}"${code}+"${url}`, '@host.test/a";y()\n'],
		'in single quotes': [`x='Authorization: ${long}'${code}+'${url}`, "@host.test/a';y()\n"],
		'in escaped quotes': [
			`{"c":"x=\\"Authorization: ${long}\\"${code}+\\"${url}`,
			'@host.test/a\\";y()"}\n',
		],
	};
	test.each(Object.keys(AFTER))('%s, after more than a stream holds', (name) => {
		const [first, second] = AFTER[name] ?? ['', ''];
		const longer = first.replace(code, '+a.b(c)'.repeat(2400)) + second;
		const thousands = Array.from(
			{ length: Math.floor(longer.length / 1000) },
			(_, n) => n * 1000,
		);
		for (const ends of [[longer.length - second.length], thousands]) {
			const out = streamed(longer, ends);
			expect(shown([value, long], out)).toEqual([]);
			expect(out).toEndWith(second.slice(second.indexOf('y()')));
		}
	});

	test.each(Object.keys(AFTER))('%s', (name) => {
		const [first, second] = AFTER[name] ?? ['', ''];
		const out = streamed(first + second, [first.length]);
		expect(shown([value, long], out)).toEqual([]);
		expect(out).toContain(code);
		expect(out).toEndWith(second);
	});
});

// The space that ends the held text can stand inside a header, or after a word that leads to a value.
describe('secrets close together, cut at every place', () => {
	const other = 'Tn5Yb8Gs1K'.repeat(4);
	const CLOSE: Record<string, string> = {
		'a header in two quoted parts and another': `x "Authorization: "'${value}'&Authorization: ${other}\\\\`,
		'a query key and an assignment': `x ?key=${value},token=${other}\\token=${long} y`,
		'a password in a URL and a header': `x https://u:${value}@a.test/b"Authorization: "'${other}' y`,
		'a flag and a key with spaces around its sign': `x --password ${value} token = "${other}" y`,
		'a cookie and a header': `x token=${long}'Cookie: a=${value}; b="Authorization: ${other}" y`,
	};
	test.each(Object.keys(CLOSE))('%s', (name) => {
		const text = CLOSE[name] ?? '';
		const whole = streamed(text, []);
		expect(shown([value, other, long], whole)).toEqual([]);
		for (let at = 1; at < text.length; at += 1) expect(streamed(text, [at])).toBe(whole);
	});
});

// A stream holds 16,384 characters, however the text is cut. Held as a whole, these took seconds.
describe('a stream does not hold', () => {
	const LONG: Record<string, string> = {
		'headers in quotes without a gap': '"Authorization: x'.repeat(4000),
		'query keys without a gap': `https://example.test/a?key=v${'&key=v'.repeat(8000)}`,
		'a value whose pieces end in a backslash': `Authorization: ${`${'x'.repeat(999)}\\`.repeat(60)}`,
	};
	test.each(Object.keys(SECRETS))('%s, and shows no piece of it', (name) => {
		const { parts, text } = SECRETS[name] ?? { parts: [], text: '' };
		const line = `${'x'.repeat(20_000)}"${text}","z":"${'y'.repeat(20_000)}"\n`;
		for (const size of [997, 4096, 16_384]) {
			const ends = Array.from(
				{ length: Math.floor(line.length / size) },
				(_, n) => (n + 1) * size,
			);
			const out = streamed(line, ends);
			expect(shown(parts, out)).toEqual([]);
			expect(out).toEndWith(`","z":"${'y'.repeat(20_000)}"\n`);
		}
	});

	test.each(Object.keys(LONG))('%s', (name) => {
		const text = LONG[name] ?? '';
		const scrubber = new StreamingSecretScrubber();
		let read = 0;
		let out = '';
		for (; read < text.length; read += 1000)
			out += scrubber.write(text.slice(read, read + 1000));
		expect(out).not.toBe('');
		// Each short value in the held characters can become the longer [REDACTED].
		expect(scrubber.flush().length).toBeLessThan(45_000);
		expect(out).not.toContain('key=v');
	});
});

// The rule for this header took everything up to the next space, so in JSON without spaces the text
// after the token went with it. Splitting must not matter: the output is that of the whole line.
describe('streaming an Authorization header keeps the text after its token', () => {
	const slashes = 'a+b/c'.repeat(8);
	const LINES: Record<string, { line: string; secrets: string[]; tail: string }> = {
		'a bearer token': {
			line: `{"h":"Authorization: Bearer ${value}","done":true}\n`,
			secrets: [value],
			tail: '","done":true}\n',
		},
		'a bearer token in base64': {
			line: `{"h":"Authorization: Bearer ${slashes}==","done":true}\n`,
			secrets: [slashes],
			tail: '","done":true}\n',
		},
		'a bearer token in long JSON': {
			line: `{"a":"${'x'.repeat(300)}","h":"Authorization: Bearer ${slashes}","z":"${'y'.repeat(400)}"}\n`,
			secrets: [slashes],
			tail: `","z":"${'y'.repeat(400)}"}\n`,
		},
		'a header after other text': {
			line: `{"h":"Host:a;Authorization: Bearer ${value}","done":true}\n`,
			secrets: [value],
			tail: '","done":true}\n',
		},
		'a header in JSON inside a string': {
			line: `{"o":"{\\"h\\":\\"Authorization: Bearer ${value}\\",\\"n\\":1}","done":true}\n`,
			secrets: [value],
			tail: '\\",\\"n\\":1}","done":true}\n',
		},
		'a long bearer token': {
			line: `{"h":"Authorization: Bearer ${long}${long}${long}","done":true}\n`,
			secrets: [long],
			tail: '","done":true}\n',
		},
		'a long token without a scheme in JSON inside a string': {
			line: `{"o":"{\\"h\\":\\"Authorization: ${long}${long}\\",\\"n\\":1}","done":true}\n`,
			secrets: [long],
			tail: '\\",\\"n\\":1}","done":true}\n',
		},
		'a line break after the token': {
			line: `{"h":"Authorization: Bearer ${value}\\nX:1","done":true}\n`,
			secrets: [value],
			tail: '\\nX:1","done":true}\n',
		},
		'a line break in a dump of a request': {
			line: `{"o":"> Authorization: Bearer ${value}\\r\\n> Host: a","done":true}\n`,
			secrets: [value],
			tail: '\\r\\n> Host: a","done":true}\n',
		},
		'a line break before a body with quotes': {
			line: `{"o":"Authorization: Bearer ${value}\\n{'id':42,'status':'failed'}","done":true}\n`,
			secrets: [value],
			tail: "\\n{'id':42,'status':'failed'}\",\"done\":true}\n",
		},
		'a line break in JSON inside a string': {
			line: `{"o":"{\\"h\\":\\"Authorization: Bearer ${value}\\\\nX:1\\"}","done":true}\n`,
			secrets: [value],
			tail: '\\\\nX:1\\"}","done":true}\n',
		},
		'a line break after a long token without a scheme': {
			line: `{"h":"Authorization: ${long}${long}${long}\\nX:1","done":true}\n`,
			secrets: [long],
			tail: '\\nX:1","done":true}\n',
		},
		'a long token without a scheme with commas and backslashes': {
			line: `{"h":"Authorization: ${long},${long}\\/${long};${long}","done":true}\n`,
			secrets: [long],
			tail: '","done":true}\n',
		},
		'a token without a scheme': {
			line: `{"h":"Authorization: ${value}","done":true}\n`,
			secrets: [value],
			tail: '","done":true}\n',
		},
	};

	test.each(Object.keys(LINES))('%s', (name) => {
		const { line, secrets, tail } = LINES[name] ?? { line: '', secrets: [], tail: '' };
		const whole = streamed(line, []);
		expect(whole).toEndWith(`${SECRET_REDACTED}${tail}`);
		const splits = Array.from({ length: line.length - 1 }, (_, at) => [at + 1]);
		const chunks = [1, 2, 3, 7, 100, 256, 257].map((size) =>
			Array.from({ length: Math.floor((line.length - 1) / size) }, (_, n) => (n + 1) * size),
		);
		for (const ends of [...splits, ...chunks]) {
			const out = streamed(line, ends);
			expect(shown(secrets, out)).toEqual([]);
			expect(out).toBe(whole);
		}
	});
});
