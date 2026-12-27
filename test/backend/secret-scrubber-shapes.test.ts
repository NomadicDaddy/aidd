import { describe, expect, test } from 'bun:test';
import {
	scrubSecretFields,
	scrubSecrets,
	SECRET_REDACTED,
	StreamingSecretScrubber,
} from 'aidd-shared/lib/secretScrubber';

// The 2026-10-01 secret-handling audit found two database passwords in retained run transcripts.
// Both sat in the userinfo part of a `postgresql://` URL, a shape no rule covered, and the same
// sentinel run showed five more shapes surviving every scrub path. Every value here is assembled
// at runtime so no credential-shaped literal sits in the file.
const hex = 'ab12'.repeat(12);
const token = 'Zq9'.repeat(10);

/** A JWT with a header this many characters longer than the plain one. */
function jwt(extra = 0): string {
	const part = (value: object): string =>
		Buffer.from(JSON.stringify(value)).toString('base64url');
	const header = part({ alg: 'HS256', ...(extra > 0 && { x5c: 'c'.repeat(extra) }) });
	return [header, part({ name: 'n'.repeat(300), sub: '1' }), token].join('.');
}

interface Shape {
	name: string;
	/** Text carrying the secret. */
	text: string;
	/** The secret that must not survive. */
	secret: string;
	/** Text around the secret that must survive, so the rule is not over-broad. */
	kept: string[];
}

const SHAPES: Shape[] = [
	{
		kept: ['postgresql://app:', '@127.0.0.1:5432/farwake'],
		name: 'a password in URL userinfo',
		secret: hex,
		text: `DATABASE_URL is postgresql://app:${hex}@127.0.0.1:5432/farwake now`,
	},
	{
		kept: ['https://deploy:', '@example.test/repo.git'],
		name: 'a password in an https URL',
		secret: token,
		text: `cloning https://deploy:${token}@example.test/repo.git`,
	},
	{
		kept: ['key is '],
		name: 'an xai- key',
		secret: `xai-${token}`,
		text: `key is xai-${token} ok`,
	},
	{
		kept: ['oauth '],
		name: 'a gho_ token',
		secret: `gho_${token}`,
		text: `oauth gho_${token} ok`,
	},
	{
		kept: ['server '],
		name: 'a ghs_ token',
		secret: `ghs_${token}`,
		text: `server ghs_${token} ok`,
	},
	{
		kept: ['https://maps.example.test/api?key=', '&zoom=3'],
		name: 'a bare key query parameter',
		secret: token,
		text: `GET https://maps.example.test/api?key=${token}&zoom=3`,
	},
	{
		kept: ['tool --api-key ', ' --verbose'],
		name: 'a flag with a space-delimited value',
		secret: token,
		text: `tool --api-key ${token} --verbose`,
	},
	{
		kept: ['Cookie: '],
		name: 'a cookie header',
		secret: `session=${token}; theme=dark`,
		text: `Cookie: session=${token}; theme=dark`,
	},
	...Object.entries({
		'a GitLab token': `glpat-${token}`,
		'a GitLab token with parts': `glpat-${token}.01.${token.slice(0, 9)}`,
		'a Google OAuth access token': `ya29.a0${token}`,
		'a Google OAuth client secret': `GOCSPX-${token}`,
		'a Google OAuth refresh token': `1//0${token}`,
		'a Slack app token': `xapp-1-${token}`,
		'a Slack bot token': `xoxb-1234-${token}`,
		'an npm token': `npm_${token}`,
	}).map(([name, secret]) => ({
		kept: ['it printed ', ' and went on'],
		name,
		secret,
		text: `it printed ${secret} and went on`,
	})),
];

describe('secret scrubber: shapes found surviving on 2026-10-01', () => {
	for (const shape of SHAPES) {
		test(`${shape.name} is redacted in plain text`, () => {
			const out = scrubSecrets(shape.text);
			expect(out).not.toContain(shape.secret);
			expect(out).toContain(SECRET_REDACTED);
			for (const kept of shape.kept) expect(out).toContain(kept);
		});

		test(`${shape.name} is redacted under an innocent field name`, () => {
			const out = JSON.stringify(scrubSecretFields({ note: shape.text }));
			expect(out).not.toContain(shape.secret);
		});

		test(`${shape.name} is redacted inside JSON inside a string`, () => {
			const out = scrubSecrets(
				JSON.stringify({ output: JSON.stringify({ line: shape.text }) }),
			);
			expect(out).not.toContain(shape.secret);
			expect(() => JSON.parse(out) as unknown).not.toThrow();
		});

		test(`${shape.name} is redacted when the stream splits it at any position`, () => {
			for (let cut = 1; cut < shape.text.length; cut += 1) {
				const scrubber = new StreamingSecretScrubber();
				const out =
					scrubber.write(shape.text.slice(0, cut)) +
					scrubber.write(shape.text.slice(cut)) +
					scrubber.flush();
				expect(out).not.toContain(shape.secret);
			}
		});

		test(`${shape.name} is redacted when streamed one character at a time`, () => {
			const scrubber = new StreamingSecretScrubber();
			let out = '';
			for (const character of shape.text) out += scrubber.write(character);
			out += scrubber.flush();
			expect(out).not.toContain(shape.secret);
		});
	}

	// Longer than the stream holds back, so the parts are checked, not only the whole.
	test.each([
		['a usual header', jwt()],
		['a header longer than the held tail', jwt(600)],
	])('a JWT with %s leaves no part readable, whole or split', (_name, secret) => {
		const text = `it printed ${secret} and went on`;
		const clean = `it printed ${SECRET_REDACTED} and went on`;
		expect(scrubSecrets(text)).toBe(clean);
		for (let cut = 1; cut < text.length; cut += 1) {
			const scrubber = new StreamingSecretScrubber();
			const out =
				scrubber.write(text.slice(0, cut)) +
				scrubber.write(text.slice(cut)) +
				scrubber.flush();
			expect(out).toBe(clean);
		}
		const scrubber = new StreamingSecretScrubber();
		let out = '';
		for (const character of text) out += scrubber.write(character);
		expect(out + scrubber.flush()).toBe(clean);
	});

	// The new rules must not eat ordinary text. Each of these was a way a looser rule would.
	test.each([
		'http://localhost:3210/path',
		'http://127.0.0.1:8080/a@b',
		'git@github.com:owner/repo.git',
		'mailto:someone@example.test',
		'see https://example.test/docs?page=2&sort=key',
		'run with --max-tokens 100 and --token-budget 5000',
		'the monkey=banana pair and a turnkey=solution',
		'task-1790852982 finished; ghost_writer_function_name_is_long_enough ran',
		'xai-short and gho_short are not credentials',
		'A cookie is a small file. Cookies: none.',
		'npm_config_registry and npm_lifecycle_event_name_is_a_long_variable are set',
		'glob-patterns-for-the-whole-repository and glpat-short stay',
		'xoxb-short, ya29.short and eyJhbGciOiJIUzI1NiJ9 alone stay',
		'commit 10d999522ec94ac290fb7b861e3a52e622942ef2, version 3.14.0-rc.1',
		'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU= http://a.test//0/index',
	])('ordinary text is unchanged: %s', (text) => {
		expect(scrubSecrets(text)).toBe(text);
	});
});
