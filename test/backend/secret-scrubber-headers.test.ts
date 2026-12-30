import { describe, expect, test } from 'bun:test';
import {
	scrubSecretFields,
	scrubSecrets,
	SECRET_REDACTED,
	StreamingSecretScrubber,
} from 'aidd-shared/lib/secretScrubber';

// Only the first word of an Authorization header was hidden, so after any scheme but `Bearer` the
// credential stayed readable. Every value is assembled while the test runs.
const value = `${'Zq9Xw7Lp2T'.repeat(3)}+/a==`;
const other = 'Tn5Yb8Gs1K'.repeat(3);
const R = SECRET_REDACTED;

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

/** The places that cut a text into pieces of this size. */
function pieces(text: string, size: number): number[] {
	return Array.from({ length: Math.floor((text.length - 1) / size) }, (_, n) => (n + 1) * size);
}

/** Check a line whole, cut in two at every place, and in short pieces. */
function expectEverywhere(text: string, clean: string): void {
	const line = `${text}\nthe next line\n`;
	const expected = `${clean}\nthe next line\n`;
	expect(scrubSecrets(line)).toBe(expected);
	for (let at = 1; at < line.length; at += 1) expect(streamed(line, [at])).toBe(expected);
	for (const size of [1, 2, 3, 7]) expect(streamed(line, pieces(line, size))).toBe(expected);
}

// These were hidden before one reader took over the header, so they have to stay hidden.
describe('a header whose value starts after a line break', () => {
	const BREAKS: Record<string, string> = {
		'a written one after the name': `Authorization:\\n${value}`,
		'a written one after a name in lower case': `x authorization=\\n${value}`,
		'a real one after Bearer': `Authorization: Bearer\n${value}`,
		'a real one after Bearer, in lower case before it': `authorization=Bearer\n${value}`,
	};
	test.each(Object.keys(BREAKS))('%s', (name) => {
		const line = `${BREAKS[name] ?? ''} tail\nthe next line\n`;
		const whole = scrubSecrets(line);
		expect(whole).not.toContain(value.slice(0, 12));
		expect(whole).toEndWith(' tail\nthe next line\n');
		for (let at = 1; at < line.length; at += 1) expect(streamed(line, [at])).toBe(whole);
		for (const size of [1, 2, 3, 7]) expect(streamed(line, pieces(line, size))).toBe(whole);
	});
});

describe('a header whose quotes do not pair up', () => {
	const UNPAIRED: Record<string, [string, string]> = {
		'one before the name stays open': [`'Authorization:"id="a",${value} tail`, `'"${R}`],
		'one opens before the value': [`x Authorization: Bearer k=v&"${value} tail`, `x ${R}`],
		'and close later': [`x Authorization: Bearer k=v&"${value}" next`, `x ${R}" next`],
	};
	test.each(Object.keys(UNPAIRED))('%s', (name) => {
		const [text, clean] = UNPAIRED[name] ?? ['', 'missing'];
		expectEverywhere(text, clean);
	});
	test('a value on the next line after named parts that end in Bearer is hidden', () => {
		const line = `Authorization: Basic k=v&Bearer \n${value} tail\n`;
		expect(scrubSecrets(line)).toBe(`${R} tail\n`);
		for (let at = 1; at < line.length; at += 1)
			expect(streamed(line, [at])).toBe(`${R} tail\n`);
	});
});

test.each([
	'D:\\apps\\src\\',
	'D:\\',
	'\\',
	'"',
	"'",
	'\\"',
	`${'\\'.repeat(17)}"`,
	`Basic ${'\\'.repeat(33)}n`,
	'say "x',
])('an entry %j after one that names the header never fails', (entry) => {
	const list = scrubSecretFields(['rg', 'Authorization', entry, 'src']) as string[];
	expect(list).toHaveLength(4);
	expect(list[3]).toBe('src');
	const line = JSON.stringify({ args: ['rg', 'Authorization', entry], level: 'info' });
	expect(JSON.parse(scrubSecrets(line))).toMatchObject({ level: 'info' });
});

test.each(['Basic', 'Bearer', 'Token', 'Custom'])(
	'any mix of spaces and tabs between %s and its value is one gap',
	(scheme) => {
		for (const gap of [' ', '\t', ' \t', '\t ', ' \t ', '\t\t', ' \t \t ']) {
			const entry = `${scheme}${gap}${value}`;
			const list = ['-H', 'Authorization:', entry];
			expect(scrubSecretFields(list)).toEqual(['-H', 'Authorization:', R]);
			const cutOff = JSON.stringify(list).slice(1, -1);
			expectEverywhere(`x ${cutOff}`, `x "-H","Authorization:","${R}"`);
			expectEverywhere(`x authorization: ${entry} tail`, `x authorization: ${R} tail`);
		}
	},
);

test.each(['password = ', 'token : ', 'my-secret = '])(
	'the value of %j after a scheme is hidden, not only the name',
	(name) => {
		const clean = `x authorization: ${R} ${name}${R} tail`;
		expectEverywhere(`x authorization: Basic ${name}${value} tail`, clean);
	},
);

test("an apostrophe in curl's address doesn't reach the next command", () => {
	const text = "curl https://a.test/what's-new\ndocker run -u 1000:1000 image\n";
	expect(scrubSecrets(text)).toBe(text);
});

describe('the credential after a scheme', () => {
	const schemes = ['Basic', 'Bearer', 'Token', 'ApiKey', 'Negotiate', 'NTLM', 'AWS4-HMAC-SHA256'];
	const cases = [...schemes, 'Digest', 'Custom-Scheme'].flatMap((scheme) => [
		scheme,
		scheme.toLowerCase(),
		scheme.toUpperCase(),
	]);
	test.each(cases)('%s is hidden in every spelling of the header', (scheme) => {
		const rest = 'status=200 path=/x';
		expectEverywhere(`> Authorization: ${scheme} ${value} ${rest}`, `> ${R} ${rest}`);
		for (const name of ['authorization', 'AUTHORIZATION', 'proxy-authorization'])
			expectEverywhere(`${name}: ${scheme} ${value} ${rest}`, `${name}: ${R} ${rest}`);
		expectEverywhere(`Proxy-Authorization: ${scheme} ${value} x`, `Proxy-${R} x`);
	});

	test.each([
		['Digest', `username="a b", realm="", nonce=x, response="${value}"`],
		['digest', `username="a", response="${value}"`],
		['AWS4-HMAC-SHA256', `Credential=a/b, SignedHeaders=host;date, Signature=${value}`],
		['Hawk', `id="a", ts="1", mac="${value}"`],
		['OAuth', `oauth_token="a", oauth_signature="${value}"`],
		['Signature', `keyId="a",headers="(created) host",signature="${value}"`],
	])('%s with named parts is hidden to the end of the header', (scheme, parts) => {
		const header = `Authorization: ${scheme} ${parts}`;
		expectEverywhere(header, R);
		expectEverywhere(`-H '${header}' -v`, `-H '${R}' -v`);
		const written = JSON.stringify(`${header}\r\nHost: a`).slice(1, -1);
		expectEverywhere(`{"raw":"${written}","n":1`, `{"raw":"${R}\\r\\nHost: a","n":1`);
		const inner = JSON.stringify(header);
		expectEverywhere(`{"o":${inner},"n":1`, `{"o":"${R}","n":1`);
	});
});

test.each([
	[`{"authorization":"Basic ${value}","n":1`, `{"authorization":"${R}","n":1`],
	[
		`{\\"Authorization\\": \\"Basic ${value}\\",\\"n\\":1`,
		`{\\"Authorization\\": \\"${R}\\",\\"n\\":1`,
	],
	[`{"h":"authorization: basic ${value}\\nX:1","n":1`, `{"h":"authorization: ${R}\\nX:1","n":1`],
	[
		`GET /\\r\\nauthorization: basic ${value}\\r\\nX:1`,
		`GET /\\r\\nauthorization: ${R}\\r\\nX:1`,
	],
	[`curl -H "Authorization: Bearer "'${value}' -v`, `curl -H "${R}' -v`],
	[`curl -H "Authorization: "'${value}' -v`, `curl -H ""'${R}' -v`],
	[`["-H","Authorization:","${value}"]`, `["-H","Authorization:","${R}"]`],
	[`["-H","Authorization:","Basic ${value}","-v"]`, `["-H","Authorization:","${R}","-v"]`],
	[`["-H", "authorization:" , "${value}"`, `["-H", "authorization:" , "${R}"`],
	[`x = "Authorization: " + "${value}";`, `x = "Authorization: " + "${R}";`],
	[`x = "Authorization: Basic " + '${value}';`, `x = "${R}';`],
	[`headers["Authorization"] = "Basic ${value}";`, `headers["Authorization"] = "${R}";`],
	[`headers['authorization']='${value}';`, `headers['authorization']='${R}';`],
	[
		`req.setHeader("Authorization", "Basic ${value}");`,
		`req.setHeader("Authorization", "${R}");`,
	],
	[`req.setHeader('authorization','${value}');`, `req.setHeader('authorization','${R}');`],
	[`Authorization: Bearer a=Bearer ${value}`, R],
])('%s hides the value and keeps the rest', (text, clean) => {
	expectEverywhere(text, clean);
});

test.each([
	['authorization: required for this step', `authorization: ${R} for this step`],
	[
		'authorization: token expired, please sign in again',
		`authorization: ${R} please sign in again`,
	],
	[
		'Authorization: Basic auth is not supported by this server',
		`${R} is not supported by this server`,
	],
	[
		'the authorization layer, "authorization", and more',
		'the authorization layer, "authorization", and more',
	],
	['allow: ["Authorization", "X-Requested-With"', 'allow: ["Authorization", "X-Requested-With"'],
	['preauthorization: required', 'preauthorization: required'],
])('a sentence keeps its words: %s', (text, clean) => {
	expectEverywhere(text, clean);
});

test('an entry of a list is hidden when the one before it names the header', () => {
	const list = (...entries: string[]): string => JSON.stringify(entries);
	expect(scrubSecrets(list('-H', 'authorization:', `Basic ${value}`, 'a'))).toBe(
		list('-H', 'authorization:', R, 'a'),
	);
	expect(scrubSecrets(list('Authorization', `Digest username="a", response="${value}"`))).toBe(
		list('Authorization', R),
	);
	expect(scrubSecrets(list('Authorization: Bearer ', `${value}\nnext`))).toBe(
		list(`${R} `, `${R}\nnext`),
	);
	expect(scrubSecrets(list('Authorization', 'Content-Type'))).toBe(
		list('Authorization', 'Content-Type'),
	);
});

describe('a password given to curl', () => {
	test.each([
		[`-u name:${value} https://a.test`, `-u name:${R} https://a.test`],
		[`-s -u "name:${value} x" https://a.test`, `-s -u "name:${R}" https://a.test`],
		[`-u 'DOMAIN\\name:${value}' -v`, `-u 'DOMAIN\\name:${R}' -v`],
		[`-u "name:"'${value}' -v`, `-u "name:"'${R}' -v`],
		[`-u "name":"${value}" -v`, `-u "name":"${R}" -v`],
		[`-u 'name:a'"'"'${value}' -v`, `-u 'name:${R}' -v`],
		[`-uname:${value} -v`, `-uname:${R} -v`],
		[`-sSu name:${value} -v`, `-sSu name:${R} -v`],
		[`--user name:${value} -v`, `--user name:${R} -v`],
		[`--user=name:${value} -v`, `--user=name:${R} -v`],
		[`--user='name:${value}' -v`, `--user='name:${R}' -v`],
		[`-U name:${value} -v`, `-U name:${R} -v`],
		[`--proxy-user name:${value} -v`, `--proxy-user name:${R} -v`],
		[
			`-d "a; b" 'https://a.test?b&c' -u a:${value}`,
			`-d "a; b" 'https://a.test?b&c' -u a:${R}`,
		],
		[`-s \\\n  -u name:${value} \\\n  -v`, `-s \\\n  -u name:${R} \\\n  -v`],
		[`-u a:${value} --proxy-user b:${other} -v`, `-u a:${R} --proxy-user b:${R} -v`],
	])('curl %s', (args, clean) => {
		expectEverywhere(`$ curl ${args}`, `$ curl ${clean}`);
		expectEverywhere(
			`{"command":${JSON.stringify(`curl ${args}`)},"n":1`,
			`{"command":${JSON.stringify(`curl ${clean}`)},"n":1`,
		);
	});

	test.each([
		'docker run -u 1000:1000 image',
		'curl https://a.test | docker run -u 1000:1000 image',
		'curl https://a.test && docker run -u 1000:1000 image',
		'curl https://a.test\ndocker run -u 1000:1000 image',
		'curl --user-agent a:b --url https://a.test:80 -u name https://a.test',
		'libcurl is there; run it with -u a:b',
	])('leaves this alone: %s', (text) => {
		expectEverywhere(text, text);
	});

	test('is hidden after more of the command than a stream holds', () => {
		const body = `'{"a": "${'x y'.repeat(9000)}"}'`;
		const line = `curl -d ${body} -u name:${value} -v\n`;
		const out = streamed(line, pieces(line, 1000));
		expect(out).toBe(`curl -d ${body} -u name:${R} -v\n`);
	});
});

test('a key right after a written line break is hidden', () => {
	expectEverywhere(`{"o":"a\\ntoken=${value}\\nb","n":1`, `{"o":"a\\ntoken=${R}\\nb","n":1`);
	expectEverywhere(`{"o":"a\\r\\nsk-${other}\\nb"`, `{"o":"a\\r\\n${R}\\nb"`);
	expectEverywhere(`{"o":"a\\nCookie: b=${other}\\nb"`, `{"o":"a\\nCookie: ${R}\\nb"`);
});

test('a cookie header takes no later header with it', () => {
	for (const text of [
		`Cookie: a=${other}; b="Authorization: "'${value}' then more`,
		`Cookie: a=${other}; b="Authorization: Basic "'${value}' then more`,
	]) {
		const whole = scrubSecrets(text);
		expect(whole).toEndWith("' then more");
		expect(whole).not.toContain(value.slice(0, 8));
		expect(whole).not.toContain(other.slice(0, 8));
		expectEverywhere(text, whole);
	}
});

// More than a stream holds, with the signs that end other values.
describe('a value longer than a stream holds', () => {
	const long = `${other},${other}"${other};${other}&`.repeat(400);
	const LONG: string[] = [
		`Authorization: ${long}`,
		`authorization: basic ${long}`,
		`x 'Authorization: Custom ${long}' y`,
		`x 'Authorization: Digest username="a", response="${long.replaceAll('"', '')}"' y`,
		`headers["Authorization"] = '${long}' y`,
		`curl -u 'name:${long}' y`,
		`curl --user name:${long} y`,
	];
	test.each(LONG)('shows no part: %#', (text) => {
		for (const size of [997, 4096, 20_000]) {
			const out = streamed(`${text}\nthe next line\n`, pieces(text, size));
			expect(out).not.toContain(other.slice(0, 8));
			expect(out).toEndWith('\nthe next line\n');
		}
	});
});
