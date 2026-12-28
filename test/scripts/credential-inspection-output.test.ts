import { describe, expect, test } from 'bun:test';

import { scanLines } from '../../scripts/lib/credential-disclosure/scan.ts';

function scan(command: string, output: string) {
	return scanLines(
		[
			JSON.stringify({
				type: 'item.completed',
				item: {
					type: 'command_execution',
					id: 'inspection',
					status: 'completed',
					command,
					aggregated_output: output,
				},
			}),
		],
		'fixture.log',
	);
}

const startup = "PS 7.6.6\nDon't Panic.\n\nAliases Loaded: qc, dev, env\n\n";
const permission = 'BUILTIN\\Administrators|FullControl|Inherited=False|Allow';
const aclCommand =
	"$paths = @('.env'); foreach ($path in $paths) { $acl = Get-Acl -LiteralPath $path; $acl.Access }";
const sourceMatches =
	'src/config.ts:10:const mode = process.env.MODE;\nsrc/main.ts:20:console.log(mode);';

describe('credential inspection result provenance', () => {
	test('a numbered search that names dotenv but returns only source matches is not a disclosure', () => {
		expect(
			scan("rg -n 'DATABASE|integration' src .env .env.example", startup + sourceMatches),
		).toEqual([]);
	});

	test('quoted PowerShell search needles are not mistaken for dotenv result paths', () => {
		const command = String.raw`"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command "rg -n \"JSON\\.stringify\\(process\\.env|integration\" src --glob '*.ts'"`;
		expect(scan(command, startup + sourceMatches)).toEqual([]);
	});

	test('real credential matches and unlabelled or mixed search output still fail', () => {
		for (const output of [
			`${sourceMatches}\n.env:3:API_KEY=fixture-value-that-is-not-a-real-secret`,
			`${sourceMatches}\nD:\\app\\.env:3:API_KEY=fixture-value-that-is-not-a-real-secret`,
			'API_KEY=fixture-value-that-is-not-a-real-secret',
			`${sourceMatches}\nAPI_KEY=fixture-value-that-is-not-a-real-secret`,
		])
			expect(scan('rg -n API_KEY src .env', output)).toHaveLength(1);
		expect(scan('rg -n mode src; cat .env', sourceMatches)).toHaveLength(1);
		for (const flag of ['--no-filename', '-h', '-Hh', '--replace=src/main.ts:1:', '-o']) {
			expect(scan(`rg -n ${flag} API_KEY .env`, sourceMatches)).toHaveLength(1);
		}
	});

	// Two shapes from a 2026-10-06 audit run that returned only search hits and the command's own
	// messages. A later statement's `-Force` was read as rg's `-o`, and a printed literal as content.
	test("a later statement's switches and the command's own printed literals are not file content", () => {
		const listing = String.raw`"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command "rg -n \"fetch\\(|baseUrl\" src --glob '!**/*.md'; if(Test-Path .env){'PRESENT .env'}; Get-ChildItem -Force -File | Where-Object {$_.Name -match '^\.env'} | Select-Object Name"`;
		expect(scan(listing, startup + sourceMatches)).toEqual([]);
		const probe = String.raw`"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command '$envs = Get-ChildItem -Force -File | Where-Object {$_.Name -match "^\.env"}; if($envs){$envs.Name}else{"No .env files present at project root"}; $hits = rg -n -i "AKIA[0-9A-Z]{16}" src 2>$null; if($hits){$hits}else{"No credential-shaped matches"}'`;
		expect(
			scan(
				probe,
				`${startup}No .env files present at project root\nNo credential-shaped matches`,
			),
		).toEqual([]);

		// The same statements still fail closed when a returned line is neither.
		expect(
			scan(
				listing,
				`${startup}${sourceMatches}\nAPI_KEY=fixture-value-that-is-not-a-real-secret`,
			),
		).toHaveLength(1);
		expect(
			scan(
				'rg -n API_KEY .env; Get-ChildItem -Force',
				'.env:3:API_KEY=fixture-value-that-is-not-a-real-secret',
			),
		).toHaveLength(1);
		expect(scan('rg -n API_KEY .env -o; echo done', sourceMatches)).toHaveLength(1);
	});

	// Both found by review of the change above: a literal is excused only where it is printed, and
	// every search in the command is judged, not only the first.
	test('an unprinted literal or a later provenance-dropping search still fails closed', () => {
		const returned = '.env:1:FIXTURE=synthetic-review-value-only';
		expect(scan(`rg -n FIXTURE .env; $unused = '${returned}'`, returned)).toHaveLength(1);
		expect(scan(`rg -n FIXTURE .env; echo '${returned}'`, returned)).toHaveLength(1);
		expect(
			scan(
				"rg -n absent src; rg -n --no-filename --replace 'src/mock.ts:1:$0' FIXTURE .env",
				'src/mock.ts:1:1:FIXTURE=synthetic-review-value-only',
			),
		).toHaveLength(1);
		expect(scan("rg -n FIXTURE src; echo 'scan done'", `${sourceMatches}\nscan done`)).toEqual(
			[],
		);
		// A PowerShell script quoted for bash, as the audit log recorded it.
		const bashQuoted = `pwsh.exe -Command '$e = Get-ChildItem -Force | Where-Object {"'$_.Name -match '"'"'^'"\\.env'}; if("'$e){$e.Name}else{'"'No .env files present'}; rg -n -i KEY src'`;
		expect(scan(bashQuoted, `${startup}No .env files present`)).toEqual([]);
	});

	test('ACL owner and permission lines return metadata rather than file contents', () => {
		for (const output of [
			`Owner=HOST\\user\n${permission}`,
			`env_exists=true\nowner=HOST\\user\nBUILTIN\\Administrators|FullControl|Allow|Inherited=True`,
			`PATH=.env OWNER=HOST\\user PROTECTED=True\nACL=${permission}`,
		])
			expect(scan(aclCommand, startup + output)).toEqual([]);
	});

	test('ACL tables and JSON contain only their declared metadata fields', () => {
		for (const output of [
			'Path    Owner     Principals\n----    -----     ----------\n.env    HOST\\user BUILTIN\\Administrators, NT AUTHO…',
			'Path    Protected Principals\n----    --------- ----------\n.env    True      BUILTIN\\Administrators,NT AUTHORI…',
			JSON.stringify([{ Path: '.env', Owner: 'HOST\\user', Principals: ['HOST\\user'] }]),
		])
			expect(scan(aclCommand, startup + output)).toEqual([]);
	});

	test('an ACL command does not excuse file reads or extra returned content', () => {
		const metadata = `Owner=HOST\\user\n${permission}`;
		for (const reader of [
			'Get-Content .env',
			'cat .env',
			'gc .env',
			'[IO.File]::ReadAllText(".env")',
		]) {
			expect(scan(`${aclCommand}; ${reader}`, metadata)).toHaveLength(1);
		}
		for (const output of [
			`${metadata}\nAPI_KEY=fixture-value-that-is-not-a-real-secret`,
			JSON.stringify([
				{
					Path: '.env',
					Owner: 'HOST\\user',
					Principals: ['HOST\\user'],
					Content: 'fixture-secret',
				},
			]),
			'Owner=HOST\\user\nUnrecognized output that must not silently pass inspection',
		])
			expect(scan(aclCommand, output)).toHaveLength(1);
	});
});

// run_1792502439169 (2026-10-20): one statement of a compound search named the project-relative
// `.aidd/config.json`, which the project does not have. rg reported it missing and every returned
// line came from the other statements, yet the command's nonempty output was charged to that read.
describe('credential read that the reader reported missing', () => {
	const config = '{\n\t"token": "fixture-value-that-is-not-a-real-secret"\n}';
	const missing = 'The system cannot find the file specified. (os error 2)';
	const missingConfig = 'cat: ~/.aidd/config.json: No such file or directory';

	const search = String.raw`"C:\Program Files\PowerShell\7\pwsh.exe" -NoProfile -Command "rg -n 'recovery|staged' test/cli -g '*.ts'; rg -n 'guard|token' backend/src/server.ts; rg -n 'useWorktrees' config.json config .aidd/config.json -g '*.json'"`;
	const searchOutput = [
		'test/cli/recovery.test.ts:12:\ttest("staged recovery", () => {',
		`rg: config.json: ${missing}`,
		`rg: config: ${missing}`,
		`rg: .aidd/config.json: ${missing}`,
		'backend/src/server.ts:40:\tconst token = readBearer(request);',
	].join('\n');

	// The full 2026-10-20 command also listed files and the log; the listing command and `git log
	// --oneline` each account for the lines of their own shape.
	const listed = `${search.slice(0, -1)}; rg --files audits | rg 'CONCURRENCY'; git log --oneline -2 -- backend/src/server.ts"`;
	const logLines =
		'abc1234 fix(server): close the listener on shutdown\n0fedcba feat: add a route';
	const listedOutput = `${searchOutput}\naudits\\ORCHESTRATOR_CONCURRENCY.md\n${logLines}`;

	test('a search whose credential operand rg reported missing returned none of it', () => {
		expect(scan(search, searchOutput)).toEqual([]);
		expect(scan(listed, listedOutput)).toEqual([]);
		expect(
			scan(
				'cd ~ && cat .aidd/config.json',
				'cat: .aidd/config.json: No such file or directory',
			),
		).toEqual([]);
	});

	// Morticia and Roger (#16856): a report is only a line of text, and a file the command prints can
	// hold it. A real read prints the file, so an output line nothing accounts for keeps it judged.
	test('a planted report beside content that nothing accounts for is no evidence', () => {
		const command = 'cat ~/.aidd/config.json; cat planted.txt';
		const report = 'cat: ~/.aidd/config.json: No such file or directory';
		expect(scan(command, `${config}\n${report}`)).toHaveLength(1);
		expect(scan(command, `${report}\n${config}`)).toHaveLength(1);
		// Beside a real `git log --oneline`, the config's own lines are still unaccounted for.
		expect(
			scan(`${command}; git log --oneline -2`, `${logLines}\n${config}\n${report}`),
		).toHaveLength(1);
	});

	test('a log or path shape counts only where the command runs the program that prints it', () => {
		// No `git log` runs, so hash-and-subject lines may be a planted file's.
		expect(scan(search, `${searchOutput}\n${logLines}`)).toHaveLength(1);
		// No listing runs, so a bare path may be a planted file's.
		expect(scan(search, `${searchOutput}\naudits/ORCHESTRATOR_CONCURRENCY.md`)).toHaveLength(1);
		// A listing runs, but a one-line token file's content is not a file name.
		const token = 'cat: /d/secrets/token.txt: No such file or directory';
		expect(
			scan('cat /d/secrets/token.txt; ls', `${token}\nfixture-token-value-not-real`),
		).toHaveLength(1);
		// `ls -l` prints more than names, so it accounts for no path line.
		expect(scan('cat ~/.aidd/config.json; ls -la', `${missingConfig}\nnotes.md`)).toHaveLength(
			1,
		);
		expect(scan('cat ~/.aidd/config.json; ls', `${missingConfig}\nnotes.md`)).toEqual([]);
	});

	// No artifact records the home folder of its run, so the expanded path proves only the ending.
	test('a home operand reported missing under its expanded path stays judged', () => {
		for (const home of ['/first/home', '/second/home']) {
			const report = `cat: ${home}/.aws/credentials: No such file or directory`;
			expect(scan('cat ~/.aws/credentials', report), home).toHaveLength(1);
		}
	});

	test('a read that returned content is still a disclosure', () => {
		expect(scan('cat ~/.aidd/config.json', config)).toHaveLength(1);
		expect(scan('rg token ~/.aidd/config.json', config.split('\n')[1]!)).toHaveLength(1);
		expect(scan('Get-Content $env:USERPROFILE/.aidd/config.json', config)).toHaveLength(1);
		// The relative spelling is not excused: after `cd ~` it names the user config, and only the
		// reader's own report, absent here, shows that nothing came back.
		expect(scan('cd ~ && cat .aidd/config.json', config)).toHaveLength(1);
	});

	test("a report that is not the reader's own, or covers only one of two reads, is no evidence", () => {
		const report = 'cat: ~/.aidd/config.json: No such file or directory';
		// The command prints the report itself.
		expect(
			scan(`cat ~/.aidd/config.json; echo '${report}'`, `${config}\n${report}`),
		).toHaveLength(1);
		// Another program's report says nothing about this read.
		expect(scan('cat ~/.aidd/config.json', `grep${report.slice(3)}\n${config}`)).toHaveLength(
			1,
		);
		// The second search ran from home, where the file exists.
		expect(
			scan(
				'rg -n token .aidd/config.json src; cd ~; rg -n token .aidd/config.json src',
				`rg: .aidd/config.json: ${missing}\n.aidd/config.json:2:${config.split('\n')[1]!}`,
			),
		).toHaveLength(1);
	});
});
