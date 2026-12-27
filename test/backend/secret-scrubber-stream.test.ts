import { describe, expect, test } from 'bun:test';
import { StreamingSecretScrubber } from 'aidd-shared/lib/secretScrubber';

// A stream holds back at most 256 characters. A finished secret that lay across that limit went out
// in two pieces, and no rule recognized either. Every value is assembled while the test runs.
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
