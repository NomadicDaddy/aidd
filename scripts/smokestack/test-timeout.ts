// smokestack owns this file and delivers it with `bun run shared-core:write`. Change it in
// smokestack; every repository that takes it holds a byte-identical copy.

import { setDefaultTimeout } from 'bun:test';

setDefaultTimeout(30_000);
