import { describe, expect, test } from 'bun:test';

import { classifyFinalChecks } from '../../cli/src/orchestrator/details/final-checks.ts';

// Which check a shell line runs, read from the program and the script each command names
// (Roger #127015, #127021).
describe('the check a shell line runs', () => {
	test.each([
		['typecheck', 'bun run typecheck'],
		['typecheck', 'bun run typecheck:frontend --watch=false'],
		['typecheck', 'bunx tsc --noEmit'],
		['typecheck', 'npx --yes tsc -p .'],
		['typecheck', './node_modules/.bin/tsc -p frontend'],
		['typecheck', 'bun node_modules/typescript/bin/tsc --noEmit'],
		['typecheck', '"C:\\bin\\tsc.cmd" --noEmit'],
		['typecheck', 'git diff; (cd frontend && bunx tsc)'],
		['typecheck', 'if ! bun run typecheck; then echo no; fi'],
		['typecheck', 'CI=1 NODE_ENV=test time timeout -k 5 300 bun run typecheck'],
		['typecheck', 'out=$(bun run typecheck 2>&1)'],
		['typecheck', '$out = bun run typecheck'],
		['typecheck', 'bun run tsc --noEmit'],
		['typecheck', 'npm exec tsc -- --noEmit'],
		['format', 'bun run prettier --check .'],
		['format', "git ls-files '*.ts' | xargs -n 50 prettier --check"],
		['build', 'bun run "build"'],
		['build', "npm run 'build:frontend'"],
		['build', 'bunx vite build --mode production'],
		['build', '"C:\\WINDOWS\\system32\\cmd.exe" /c \'bun run build\''],
		['format', 'bunx prettier --check .'],
		['format', 'bunx prettier@3.6.2 --write src'],
		['format', 'pnpm exec prettier --write src'],
		['format', 'pwsh -NoProfile -Command "bun run format && bun run lint"'],
		['smokeQc', 'bun run smoke:qc:fast > qc.log'],
		['typecheck', 'bash -c "bun run typecheck" 2>&1 | tail -5'],
		['build', "sh -c 'bun run build' && echo ok"],
		['build', "bash -lc 'echo '\\''hi'\\''; bun run build'"],
		[
			'build',
			'"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoProfile -Command "bun run build"',
		],
		['typecheck', '"C:\\Program Files\\nodejs\\npx.cmd" tsc --noEmit'],
		['build', "# don't wait\nbun run build # it's slow"],
		['build', 'git commit -m "one\n\ntwo"\nbun run build'],
	] as const)('%s: %s', (check, command) => {
		expect(classifyFinalChecks(command)[0]?.check).toBe(check);
	});

	test.each([
		'bun run test -- --grep tsc',
		'bun run lint -- prettier.config.js',
		'bun prettier.config.js',
		'bun run test build',
		'bun test test/cli/vite build',
		'rg "vite build" build.log',
		'rg prettier package.json',
		'cat prettier.config.js | grep "bun run build"',
		'git commit -m "bun run typecheck passes"',
		"cat > notes.md <<'EOF'\nbun run build\nEOF",
		'echo bun run format',
		'bun run typechecker',
		'bun run build-notes',
		'bun run tsc-notes',
		'npm install prettier',
		'git ls-files | xargs grep prettier',
		'git commit -m "fix types\n\nChecked with\nbun run typecheck."',
		'echo "next:\nbun run build"',
		'echo \'say "hi"\nbun run build\'',
		'rg -c "vite build"',
		'cat build.log | grep -c "bun run build"',
		'git log --oneline | grep -c "tsc"',
		'echo "bash -c \'bun run build\'"',
		'"bun run build"',
		'# bun run build',
	])('none: %s', (command) => {
		expect(classifyFinalChecks(command)[0]?.check).toBeUndefined();
	});
});
