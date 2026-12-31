/**
 * Tells a test when a file gets its place in a project: a new one by a second name (`link`), one that
 * takes the place of another by `rename`.
 */

import { spyOn } from 'bun:test';
import * as fsp from 'node:fs/promises';

type Action = (to: string) => unknown;

function watchPlacing(before: Action, after: Action): { mockRestore(): void } {
  const { link, rename } = fsp;
  const around =
    (place: typeof link): typeof link =>
    async (from, to) => {
      await before(String(to));
      await place(from, to);
      await after(String(to));
    };
  const spies = [
    spyOn(fsp, 'link').mockImplementation(around(link)),
    spyOn(fsp, 'rename').mockImplementation(around(rename)),
  ];
  return {
    mockRestore() {
      for (const spy of spies) spy.mockRestore();
    },
  };
}

/** Call `action` with the place, right before a file is put there. It can throw in its stead. */
export const beforePlacing = (action: Action) => watchPlacing(action, () => undefined);

/** The same right after it. */
export const afterPlacing = (action: Action) => watchPlacing(() => undefined, action);
