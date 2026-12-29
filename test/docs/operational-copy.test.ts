import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

import { modeNames } from '../../shared/src/plan/types.ts';

const root = resolve(import.meta.dir, '../..');

async function read(path: string): Promise<string> {
	return (await Bun.file(resolve(root, path)).text()).replace(/\s+/g, ' ');
}

describe('operational documentation contracts', () => {
	test('quickstart names the artifact-check report instead of promising no writes', async () => {
		const doc = await read('docs/quickstart.md');
		expect(doc).toContain('.aidd/.artifacts-check.json');
		expect(doc).toContain('do not change application code');
		expect(doc).not.toContain('without mutating anything');
	});

	test('write-scope documentation discloses recovery commits and shell limits', async () => {
		const doc = await read('docs/reference/what-aidd-modifies.md');
		expect(doc).toContain('Completion recovery');
		expect(doc).toContain('recorded as written by the run');
		expect(doc).toContain('normal Git hooks still apply');
		expect(doc).toContain('not a host-level filesystem boundary');
		expect(doc).toContain('aidd writes only over its own copies');
		expect(doc).not.toContain('never auto-commits');
		expect(doc).not.toContain('does not auto-commit');
	});

	// audit-documentation-1793575154-trust-reference-promises-push-and-leak-guards-that-aidd-
	// declines-to-install-in-r: the hooks are scoped to the repositories that actually get them.
	test('write-scope documentation names where aidd installs no Git hooks', async () => {
		const doc = await read('docs/reference/what-aidd-modifies.md');
		expect(doc).toContain('scripts/smokestack/hooks/');
		expect(doc).toContain('installs none of them');
		expect(doc).toContain('ignores `.aidd/`');
		expect(doc).toContain('its history deleted that hook');
		expect(doc).toContain('`--write-allowlist` does not include `scripts/smokestack/hooks`');
		expect(doc).toContain('A repository with no commits yet');
		expect(doc).toContain('Where the `pre-push` hook above is installed');
		// Skipping installation leaves existing hooks alone; it does not remove guards (Roger #71203).
		expect(doc).toContain('leaves any hooks the repository already has exactly as they are');
		expect(doc).toContain(
			'hooks in the old `.githooks/` layout, for example, may still carry both',
		);
		expect(doc).not.toContain('copies `.githooks/` in');
		expect(doc).not.toContain(
			'neither the push guard nor the commit leak guard described here is present',
		);
	});

	// audit-documentation-1793575154-trust-reference-says-provider-keys-reach-only-backend-clis-
	// but-project-commands-: shell steps and project commands are described separately.
	test('write-scope documentation says which commands inherit environment provider keys', async () => {
		const doc = await read('docs/reference/what-aidd-modifies.md');
		expect(doc).toContain('so a shell step never receives one');
		expect(doc).toContain('## Project commands and your environment');
		expect(doc).toContain('the dependency install before an audit');
		expect(doc).toContain('the quality gate completion recovery reruns');
		expect(doc).toContain("an app's start and stop scripts");
		expect(doc).toContain("a template's init command");
		expect(doc).toContain('aidd does not copy keys from its config file into that environment');
		expect(doc).not.toContain('reach backend CLI subprocesses only');
		const config = await read('docs/reference/configuration.md');
		expect(config).toContain('./what-aidd-modifies.md#project-commands-and-your-environment');
	});

	// audit-documentation-1793575154-trust-reference-omits-aidd-s-own-git-writes-and-the-artifact-
	// catalog-says-no-aid: aidd's own commits and the worktree merge-back are disclosed.
	test("write-scope documentation discloses aidd's own commits and worktree merge-back", async () => {
		const doc = await read('docs/reference/what-aidd-modifies.md');
		expect(doc).toContain('**Run metadata commit:**');
		expect(doc).toContain('`chore(aidd): record run metadata`');
		expect(doc).toContain('reports the records as held');
		// The selection and its limits as built (Roger #71203).
		expect(doc).toContain('If anything at all is already staged, even an eligible record');
		expect(doc).toContain('not a record of who changed the file');
		expect(doc).toContain('a record a repository still tracks is committed even if');
		expect(doc).toContain('tries to unstage the records again and reports any it could not');
		expect(doc).not.toContain('records it wrote itself');
		expect(doc).toContain('**Coding worktree merge-back:**');
		expect(doc).toContain('or that stops as flailing (exit 75) after committing earlier work');
		expect(doc).toContain('It merges only into a clean live tree');
		expect(doc).toContain('park the run (exit 77)');
		expect(doc).toContain('the merged code stays');
		expect(doc).toContain('unless its evidence could not be saved');
		expect(doc).toContain(
			"the run metadata commit and a coding worktree's merge-back can produce",
		);
		expect(doc).not.toContain('a throwaway git worktree');
		const catalog = await read('docs/reference/artifacts.md');
		expect(catalog).toContain('The policy: no `.aidd/` path is committed');
		expect(catalog).toContain("aidd's run-end metadata commit can commit eligible");
		expect(catalog).toContain('that changed during a run, whoever changed them');
		expect(catalog).not.toContain('is ever committed, in any repository');
		expect(catalog).not.toContain('records a run changed');
	});

	test('the glossary includes current modes, maturity, and creation lanes', async () => {
		const doc = await read('CONTEXT.md');
		const mode = doc.slice(doc.indexOf('**Mode**'), doc.indexOf('**Phase**'));
		for (const name of modeNames) expect(mode).toContain(`\`${name}\``);
		expect(mode).not.toContain('`role`');
		expect(doc).toContain('audited → shipped');
		expect(doc).toContain('From GitHub');
		expect(doc).toContain('Scheduled automatic Cycles can also launch');
	});

	test('audit applicability no longer describes implemented filters as broken', async () => {
		const doc = await read('docs/reference/audit-applicability.md');
		expect(doc).toContain('All ten facets are validated, retained during normalization');
		expect(doc).not.toContain('do not currently take effect');
	});

	test('deployment covers postinstall builds and live log rotation', async () => {
		const doc = await read('docs/reference/deployment.md');
		expect(doc).toContain('postinstall step builds the frontend');
		expect(doc).toContain("doesn't rebuild the UI");
		expect(doc).toContain('`bun run start:web` does the same');
		expect(doc).toContain('every 30 seconds');
		expect(doc).toContain('five-archive and 30-day retention');
		expect(doc).toContain('Logs can exceed 10 MiB between checks');
	});

	test('version comparison describes the released baseline', async () => {
		const doc = await read('docs/architecture/version-comparison.md');
		expect(doc).toContain('public release from September 7, 2026');
		expect(doc).not.toContain('release candidate');
		expect(doc).not.toContain('Publication is planned');
	});

	test('readme, contributor and reference docs match the shipped behavior', async () => {
		const readme = await read('README.md');
		expect(readme).toContain(
			'Dashboard, Projects, Director, Runs, Scheduled, Diary, Recipes, Skills, Audits, Telemetry, Settings, Docs, and About',
		);
		expect(readme).not.toContain('Pipeline Sessions');
		expect(readme).not.toContain('Node.js `24.x`');

		const contributing = await read('CONTRIBUTING.md');
		expect(contributing).toContain('`bun run test`');
		expect(contributing).toContain('use `bun run test <file>` for focused diagnostics');
		expect(contributing).toContain('A direct `bun test` refuses to start');
		expect(await read('docs/reference/triumvirate.md')).toContain(
			'--check-features bun run test bun run build:frontend',
		);

		const backends = await read('docs/reference/backends.md');
		expect(backends).toContain(
			'`xhigh` as `high`, and omits the flag for `none` and `minimal`',
		);
		expect(backends).toContain('`tool_call` / `tool_call_update`');
		expect(backends).not.toContain('surfaces no tool-call events');

		const deployment = await read('docs/reference/deployment.md');
		expect(deployment).toContain('the web backend refuses to start when `allowRemote` is true');
		expect(deployment).not.toContain('config resolution rejects remote access');

		const bunfig = await read('bunfig.toml');
		expect(bunfig).toContain('shared/src/config/env-secrets.ts');
		expect(bunfig).not.toContain('configLoader');
	});
});
