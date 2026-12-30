import { describe, expect, test } from 'bun:test';

import { classifyFinalCheckCommand } from '../../cli/src/orchestrator/details/classification.ts';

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
		['build', 'bun run "build"'],
		['build', "npm run 'build:frontend'"],
		['build', 'bunx vite build --mode production'],
		['build', '"C:\\WINDOWS\\system32\\cmd.exe" /c \'bun run build\''],
		['format', 'bunx prettier --check .'],
		['format', 'bunx prettier@3.6.2 --write src'],
		['format', 'pnpm exec prettier --write src'],
		['format', 'pwsh -NoProfile -Command "bun run format && bun run lint"'],
		['smokeQc', 'bun run smoke:qc:fast > qc.log'],
	] as const)('%s: %s', (check, command) => {
		expect(classifyFinalCheckCommand(command)).toBe(check);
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
	])('none: %s', (command) => {
		expect(classifyFinalCheckCommand(command)).toBeUndefined();
	});
});
