import { describe, expect, it } from 'bun:test';
import { StreamingSecretScrubber } from 'aidd-shared/lib/secretScrubber';
import { scrubSecrets, SECRET_REDACTED } from '../../backend/src/services/secretScrubber.ts';

describe('scrubSecrets', () => {
	it('masks provider-style API keys (sk-...)', () => {
		const out = scrubSecrets('key=sk-ABCDEFGHIJKLMNOPQ tail');
		expect(out).toBe(`key=${SECRET_REDACTED} tail`);
	});

	it('masks Bearer tokens', () => {
		const out = scrubSecrets('header: Bearer abc.def-ghi_jkl');
		expect(out).toBe(`header: ${SECRET_REDACTED}`);
	});

	it('masks the Authorization header credential token', () => {
		const out = scrubSecrets('Authorization: Bearer dXNlcjpwYXNz');
		// Bearer pattern runs first and consumes "Bearer dXNlcjpwYXNz"; Authorization: is then
		// followed by [REDACTED] which the Authorization regex re-masks. Either path proves the
		// token is no longer in plaintext.
		expect(out).not.toContain('dXNlcjpwYXNz');
		expect(out).toContain(SECRET_REDACTED);
	});

	it('masks multiple secrets in one chunk', () => {
		const out = scrubSecrets('sk-AAAAAAAAAAAAAAAA and sk-BBBBBBBBBBBBBBBB');
		expect(out).toBe(`${SECRET_REDACTED} and ${SECRET_REDACTED}`);
	});

	it('returns input unchanged when no secrets present', () => {
		const input = 'plain stdout chunk with no credentials';
		expect(scrubSecrets(input)).toBe(input);
	});

	it('does not over-match short sk- prefixes (< 16 chars)', () => {
		const input = 'sk-short';
		expect(scrubSecrets(input)).toBe(input);
	});

	// Found while sweeping archived logs: an unanchored `sk-` matched inside ordinary words, so
	// every feature path containing "mask-" had its tail redacted. Prefixes only count at a word
	// boundary — a real credential always follows `=`, `:`, a quote, or whitespace.
	it('leaves prefixes that appear mid-word alone', () => {
		const path =
			'.aidd/features/audit-1784605174-mask-sensitive-paths-in-scan-output/feature.json';
		expect(scrubSecrets(path)).toBe(path);
		// Assembled rather than written out so the repo's own leak guard does not flag the fixture.
		const midWord = `a task_gh${'p_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'}`;
		expect(scrubSecrets(midWord)).toBe(midWord);
	});

	it('masks AWS access key ids (AKIA...)', () => {
		const awsId = `AKIA${'ABCDEFGHIJKLMNOP'}`;
		const out = scrubSecrets(`aws id ${awsId} done`);
		expect(out).toBe(`aws id ${SECRET_REDACTED} done`);
	});

	it('masks GitHub personal access token prefixes', () => {
		const classicToken = `gh${'p_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'}`;
		expect(scrubSecrets(`token ${classicToken}`)).toBe(`token ${SECRET_REDACTED}`);
		const fineGrained = `github${'_pat_11ABCDEFG0abcdefghijklmnop'}`;
		expect(scrubSecrets(`${fineGrained} more`)).toBe(`${SECRET_REDACTED} more`);
	});

	it('masks Google API key prefixes (AIza...)', () => {
		const syntheticKey = `AI${'zaSyA1234567890abcdefghijklmnopqrstuv'}`;
		const out = scrubSecrets(`${syntheticKey} tail`);
		expect(out).toBe(`${SECRET_REDACTED} tail`);
	});

	it('redacts the value of key=value secret assignments while keeping the key', () => {
		expect(scrubSecrets('api_key=AbCdEf123456 next')).toBe(`api_key=${SECRET_REDACTED} next`);
		expect(scrubSecrets('x-api-key: SuperSecretValue')).toBe(`x-api-key: ${SECRET_REDACTED}`);
		expect(scrubSecrets('PASSWORD=hunter2')).toBe(`PASSWORD=${SECRET_REDACTED}`);
	});

	it('redacts JSON-style secret values without destroying structure', () => {
		const out = scrubSecrets('{"token":"abc123def456","keep":"visible"}');
		expect(out).toBe(`{"token":"${SECRET_REDACTED}","keep":"visible"}`);
	});

	it('does not over-redact following query params after a secret value', () => {
		const out = scrubSecrets('?api_key=AbC123&page=2&user=alice');
		expect(out).toBe(`?api_key=${SECRET_REDACTED}&page=2&user=alice`);
	});

	it('returns input unchanged for non-secret key=value pairs', () => {
		const input = 'status=running region=us-east-1 count=42';
		expect(scrubSecrets(input)).toBe(input);
	});
});

// A header's value ends at the quote that closes it. A quote inside the value doesn't end it, or the
// rest of the value would be shown.
describe('an Authorization header', () => {
	const token = 'Zq9Xw7Lp2T'.repeat(3);

	it.each([
		['in double quotes', `-H "Authorization: ${token}" -v`, `-H "${SECRET_REDACTED}" -v`],
		['in single quotes', `-H 'Authorization: ${token}'.`, `-H '${SECRET_REDACTED}'.`],
		[
			'in quotes with a Bearer token',
			`["Authorization: Bearer ${token}",1]`,
			`["${SECRET_REDACTED}",1]`,
		],
		[
			'in escaped quotes',
			String.raw`say \"Authorization: ${token}\",\"n\":1`,
			String.raw`say \"${SECRET_REDACTED}\",\"n\":1`,
		],
		[
			'in quotes escaped twice',
			String.raw`say \\\"Authorization: ${token}\\\",\\\"n\\\":1`,
			String.raw`say \\\"${SECRET_REDACTED}\\\",\\\"n\\\":1`,
		],
		[
			'with its value in quotes',
			`{Authorization:"${token}",n:1}`,
			`{"${SECRET_REDACTED}",n:1}`,
		],
		[
			'later in a quoted string',
			`"Host: a Authorization: ${token}","n":1`,
			`"Host: a ${SECRET_REDACTED}","n":1`,
		],
		['without quotes', `Authorization: ${token} next`, `${SECRET_REDACTED} next`],
		['with no value', '["Authorization: ","next"]', '["Authorization: ","next"]'],
		[
			'in quotes, before an escaped line break',
			String.raw`say "Authorization: ${token}\nX:1","n":1`,
			String.raw`say "${SECRET_REDACTED}\nX:1","n":1`,
		],
		[
			'without quotes, before an escaped line break',
			String.raw`> Authorization: ${token}\r\n> Host: a`,
			String.raw`> ${SECRET_REDACTED}\r\n> Host: a`,
		],
	])('%s keeps the text after it', (_name, text, clean) => {
		expect(scrubSecrets(text)).toBe(clean);
	});

	it.each([
		['another kind of quote', `"Authorization: a'${token}" next`],
		['a quote in an unquoted value', `Authorization: a"${token} next`],
		['named parts', `Authorization: id="a",sig="${token}" next`],
		['named parts in escaped quotes', `"Authorization: id=\\"a\\",sig=\\"${token}\\"" next`],
		['named parts in JSON', `"x Authorization: id=\\"a\\",sig=\\"${token}\\"" next`],
		['an escaped slash', `"Authorization: a\\/${token}" next`],
		['a quote that starts another', `"Authorization: "${token}"" next`],
		['a quoted value that starts with a comma', `Authorization:",${token}" next`],
		['a quote that never closes', `Authorization: "${token} next`],
		['a quoted part of its own', `-H "Authorization: "'${token}' next`],
		['a quoted part of its own, the other way', `-H 'Authorization: '"${token}" next`],
		['a quoted part of its own in JSON', `-H \\"Authorization: \\"'${token}' next`],
		['empty quotes before it', `Authorization:""${token} next`],
	])('hides a value with %s', (_name, text) => {
		const out = scrubSecrets(text);
		expect(out).not.toContain(token);
		expect(out).toContain(SECRET_REDACTED);
		expect(out).toEndWith(' next');
	});

	it('does not hold a long run of backslashes in a stream', () => {
		const scrubber = new StreamingSecretScrubber();
		scrubber.write('Authorization: ');
		expect(scrubber.write('\\'.repeat(16_400))).toBe(SECRET_REDACTED);
		expect(scrubber.write('\\"} next\n')).toBe('\\"} next\n');
	});

	it('keeps the line break after a line of JSON', () => {
		const line = JSON.stringify({ h: `Authorization: Bearer ${token}` });
		expect(scrubSecrets(`${line}\n`)).toBe(`{"h":"${SECRET_REDACTED}"}\n`);
	});
});

// Streamed chunks can split a secret so that no half matches any rule on its own; the
// stateful scrubber must still redact it. Each test asserts on the concatenated emissions —
// exactly what ends up in the run-log file.
describe('StreamingSecretScrubber', () => {
	it('redacts a provider key split across two chunks', () => {
		const scrubber = new StreamingSecretScrubber();
		const out = scrubber.write('using key sk-ABC') + scrubber.write('DEFGHIJKLMNOP done\n');
		expect(out + scrubber.flush()).toBe(`using key ${SECRET_REDACTED} done\n`);
	});

	it('redacts a Bearer token whose value arrives after the trigger', () => {
		const scrubber = new StreamingSecretScrubber();
		const out = scrubber.write('Authorization: Bearer ') + scrubber.write('abc.def-ghi\n');
		expect(out + scrubber.flush()).not.toContain('abc.def-ghi');
	});

	it('redacts a key=value secret split mid-value', () => {
		const scrubber = new StreamingSecretScrubber();
		const out = scrubber.write('password = hun') + scrubber.write('ter2\n');
		expect(out + scrubber.flush()).toBe(`password = ${SECRET_REDACTED}\n`);
	});

	it('redacts a partial secret still held at flush time', () => {
		const scrubber = new StreamingSecretScrubber();
		expect(scrubber.write('sk-ABCDEFGHIJKLMNOPQ')).toBe('');
		expect(scrubber.flush()).toBe(SECRET_REDACTED);
	});

	it('streams benign narration through promptly instead of buffering it all', () => {
		const scrubber = new StreamingSecretScrubber();
		// Everything up to the trailing (possibly partial) word is emitted immediately.
		expect(scrubber.write('Reviewing the auth guard ')).toBe('Reviewing the auth guard ');
		expect(scrubber.write('now.')).toBe('');
		expect(scrubber.flush()).toBe('now.');
	});

	it('bounds the withheld tail for pathological unbroken tokens', () => {
		const scrubber = new StreamingSecretScrubber();
		const emitted = scrubber.write('x'.repeat(16_528));
		// At most 16,384 chars stay held; the rest is emitted to bound memory and latency.
		expect(emitted).toBe('x'.repeat(144));
		expect(scrubber.flush()).toBe('x'.repeat(16_384));
	});
});
