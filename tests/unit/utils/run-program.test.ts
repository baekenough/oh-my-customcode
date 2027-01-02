/** What a program that is asked a question gets from omcustom; its time limit: preflight-deadline.test.ts. */

import { expect, it } from 'bun:test';
import { askProgram } from '../../../src/utils/run-program.js';

it('a question to Homebrew does not update it first, and the rest of the environment stays', () => {
  process.env.OMCUSTOM_TEST_OTHER = 'other';
  try {
    const script = 'printf %s "$HOMEBREW_NO_AUTO_UPDATE $OMCUSTOM_TEST_OTHER $PATH"';
    expect(askProgram('/bin/sh', ['-c', script], 5000)).toBe(`1 other ${process.env.PATH}`);
  } finally {
    delete process.env.OMCUSTOM_TEST_OTHER;
  }
});
