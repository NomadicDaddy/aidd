import { DETACHED_SPAWN_FLAG, runDetachedSpawn } from 'aidd-shared/lib/detachedSpawn';
import { enforceSafeExecutableSearch } from 'aidd-shared/lib/executables';

import { run } from './app.ts';

// First, before anything is spawned: on Windows a bare name is never looked up in the working
// directory, which is the project (external-executables-resolved-from-path).
enforceSafeExecutableSearch();

const argv = process.argv.slice(2);

// Relauncher mode (Windows detached-run shim): the web backend started us via a hidden
// PowerShell Start-Process bridge (`<program> --detached-spawn <payload>`) so we live
// outside its job object and inherit none of its handles (notably the web listener
// socket). Re-spawn the real run as our child and babysit it, then exit with its code.
// Intercepted before run() so the normal arg parser never sees these internal flags.
if (argv[0] === DETACHED_SPAWN_FLAG) {
	process.exit(await runDetachedSpawn(argv[1]));
}

// Subcommands are intercepted before run() because the run arg parser rejects positionals.
if (argv[0] === 'new') {
	const { runNewCommand } = await import('./commands/new.ts');
	process.exit(await runNewCommand(argv.slice(1)));
}
if (argv[0] === 'findings') {
	const { runFindingsCommand } = await import('./commands/findings.ts');
	process.exit(await runFindingsCommand(argv.slice(1)));
}
if (argv[0] === 'stage') {
	const { runStageCommand } = await import('./commands/stage.ts');
	process.exit(await runStageCommand(argv.slice(1)));
}
if (argv[0] === 'rest') {
	const { runRestCommand } = await import('./commands/rest.ts');
	process.exit(await runRestCommand(argv.slice(1)));
}
if (argv[0] === 'records') {
	const { runRecordsCommand } = await import('./commands/records.ts');
	process.exit(await runRecordsCommand(argv.slice(1)));
}
if (argv[0] === 'land') {
	const { runLandCommand } = await import('./commands/land.ts');
	process.exit(await runLandCommand(argv.slice(1)));
}
if (argv[0] === 'leases') {
	const { runLeasesCommand } = await import('./commands/leases.ts');
	process.exit(await runLeasesCommand(argv.slice(1)));
}

const exitCode = await run(argv);
process.exit(exitCode);
