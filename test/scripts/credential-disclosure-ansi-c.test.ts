import { describe, expect, test } from 'bun:test';

import { decodeAnsiCQuotes } from '../../scripts/lib/credential-disclosure/bash-characters.ts';
import { commandCredentialLabel } from '../../scripts/lib/credential-disclosure/command.ts';

// remediation-20261121-credential-disclosure-ansi-c-quotes-undecoded (Morticia L-5, #61420): bash
// decodes `$'...'` before a command runs, so `cat ~/$'.aidd/\143onfig.json'` reads the user config.
// The classifier read the escape text as written and labelled none of these.

const CONFIG = 'aidd user config';

describe('credential-disclosure: an ANSI-C quoted path is read as bash decodes it', () => {
	test.each([
		String.raw`pwsh -Command $'Get-Content ~/\x2eaidd/config.json'`,
		String.raw`bash -c $'cat ~/\x2eaidd/config.json'`,
		String.raw`cat ~/$'.aidd/\143onfig.json'`,
		// A decoded NUL ends the string, as it does in bash.
		String.raw`cat ~/.aidd/config$'.json\0.bak'`,
		'cat $"$HOME/.aidd/config.json"',
	])('%s', (command) => {
		expect(commandCredentialLabel(command, 'ok')).toBe(CONFIG);
	});

	// A `\'` inside `$'...'` does not end the quote, so the script ends where bash ends it and the
	// cat after it is its own command.
	test.each([
		String.raw`pwsh -NoProfile -Command $'@"\nWrite-Output \'\n"@ | iex'; cat ~/.aidd/config.json`,
		"pwsh -NoProfile -Command $'@\"\nWrite-Output \\'\n\"@ | iex'; cat ~/.aidd/config.json",
		String.raw`bash -c $'echo \'a; b\''; cat ~/.aidd/config.json`,
	])('the read after a script holding decoded quotes is judged: %s', (command) => {
		expect(commandCredentialLabel(command, 'ok')).toBe(CONFIG);
	});

	// The outer shell's single quotes protect the `$`, but the shell running the script reads it, so
	// its `$'...'` is decoded there (Morticia L-1, #61950).
	test.each([
		String.raw`bash -c "cat ~/\$'.aidd/config\x2ejson'"`,
		String.raw`bash -c 'cat ~/$'"'"'.aidd/config\x2ejson'"'"''`,
		String.raw`sh -c 'cat ~/$'"'"'.aidd/config\x2ejson'"'"''`,
		// Every spelling of the shell and its flag (Morticia L-2, #61967).
		String.raw`bash.exe -c "cat ~/\$'.aidd/config\x2ejson'"`,
		String.raw`bash -lc "cat ~/\$'.aidd/config\x2ejson'"`,
		String.raw`/bin/zsh -c "cat ~/\$'.aidd/config\x2ejson'"`,
		String.raw`bash -o pipefail -c "cat ~/\$'.aidd/config\x2ejson'"`,
		// An `o` inside a cluster takes the next word, so the command string comes after it. Main
		// caught the plain reads; taking `pipefail` as the script lost them (Morticia #61998).
		'bash -ceo pipefail "cat ~/.aidd/config.json"',
		'bash -co pipefail "cat ~/.aidd/config.json"',
		String.raw`bash -ceo pipefail "cat ~/\$'.aidd/config\x2ejson'"`,
		'bash +O extglob -c "cat ~/.aidd/config.json"',
		// The same protected `$` hid the inner shell's command substitution.
		"bash -c 'echo $(cat ~/.aidd/config.json)'",
		// An octal escape is one byte: \456 wraps to \056, a dot (Roger #61948, Morticia #61953).
		String.raw`cat ~/.aidd/config$'\456'json`,
		String.raw`cat ~/$'\456aidd/config.json'`,
	])('the script a -c shell runs is decoded there: %s', (command) => {
		expect(commandCredentialLabel(command, 'ok')).toBe(CONFIG);
	});

	// bash keeps `\s` as written, so this names `config.j\son`; dropping the backslash would make it
	// the config.
	test('an escape bash keeps as written stays as written', () => {
		expect(
			commandCredentialLabel(String.raw`cat ~/.aidd/config.j$'\son'`, 'ok'),
		).toBeUndefined();
	});
});

describe('credential-disclosure: an ANSI-C quoted path that is only text', () => {
	test.each([
		String.raw`echo $'~/\x2eaidd/config.json'`,
		String.raw`printf $'~/\x2eaidd/config.json' > notes.txt`,
		String.raw`pwsh -Command $'Write-Output ~/\x2eaidd/config.json'`,
		// A decoded quote cannot close the echo's string and let its text run as a command.
		String.raw`echo $'it\'s; cat ~/.aidd/config.json'`,
		["cat > notes.txt <<'EOF'", String.raw`N cat $'~/\x2eaidd/config.json'`, 'EOF'].join('\n'),
		// Restoring the inner shell's `$` changes nothing for a script that only prints a variable.
		"bash -c 'echo $HOME/.aidd/config.json'",
		// bash runs only the command string; the words after it are $0 and the positional
		// arguments, printed or ignored but never run (Roger #61966, Morticia #61970).
		"bash -c 'echo hi' '$(cat ~/.aidd/config.json)'",
		`bash -c 'echo "$0"' '$(cat ~/.aidd/config.json)'`,
		"bash -c '' 'cat ~/.aidd/config.json'",
	])('%s', (command) => {
		expect(commandCredentialLabel(command, 'ok')).toBeUndefined();
	});
});

describe('decodeAnsiCQuotes', () => {
	test('splices a decoded quote in without writing it raw', () => {
		expect(decodeAnsiCQuotes(String.raw`echo $'a\'b'`)).toBe(`echo 'a'"'"'b'`);
	});

	test('reads $"..." as double quotes and decodes every escape form', () => {
		expect(decodeAnsiCQuotes('echo $"x"')).toBe('echo "x"');
		expect(decodeAnsiCQuotes(String.raw`echo $'\x41\101\u0041\cA\t'`)).toBe("echo 'AAA\x01\t'");
	});

	// bash writes an octal escape as one byte: \501 wraps to \101, and \400 to a NUL that ends the
	// string (Roger #61948).
	test('wraps an octal escape above \\377 to a byte, as bash does', () => {
		expect(decodeAnsiCQuotes(String.raw`echo $'\501'`)).toBe("echo 'A'");
		expect(decodeAnsiCQuotes(String.raw`echo $'a\400b'`)).toBe("echo 'a'");
	});

	test('leaves $ quoting alone inside other quotes and after a backslash', () => {
		for (const command of [
			String.raw`echo "$'\x41'"`,
			String.raw`echo '$'\''x'`,
			String.raw`echo \$'\x41'`,
		])
			expect(decodeAnsiCQuotes(command)).toBe(command);
	});
});
