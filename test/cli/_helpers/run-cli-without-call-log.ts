// The CLI's run path as cli/src/index.ts starts it, with the AI-call log turned off. A real run
// writes that log under the aidd install root (cli/src/app.ts), which in a test is this checkout,
// and there is no switch for it; deleting the folder afterwards could take a real log with it.
import { disableAiCallLog } from 'aidd-shared/lib/aiCallLog';
import { enforceSafeExecutableSearch } from 'aidd-shared/lib/executables';

import { run } from '../../../cli/src/app.ts';

enforceSafeExecutableSearch();
disableAiCallLog();
process.exit(await run(process.argv.slice(2)));
