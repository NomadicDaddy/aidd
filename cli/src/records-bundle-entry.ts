// The entry point of the `aidd records` bundle that staging builds into a consolidate-features
// run's `.aidd/bin/` (records-command-in-aidd-runs). It is the running aidd's own records command,
// so the run always calls the version that staged it.
import { runRecordsCommand } from './commands/records.ts';

process.exit(await runRecordsCommand(process.argv.slice(2)));
