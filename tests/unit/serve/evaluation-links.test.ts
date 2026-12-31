/** serve: the dashboard and the evaluation pages, with the save step, keep the selected project. */
import { afterAll, beforeAll, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pageLinks, splitProject } from '../../helpers/serve-page-links.js';

const CREATE = join(
  import.meta.dir,
  '../../../packages/serve/src/routes/evaluations/create/+page.server.ts'
);

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'evaluation-links-'));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

for (const project of ['second-one', 'a&b=c #1', null]) {
  it(`links with the project ${project}`, () => {
    const found = pageLinks(root, project, [[''], ['evaluations'], ['evaluations/create']]);
    const expected = {
      '': ['/agents', '/skills', '/guides', '/rules'],
      evaluations: ['/evaluations/create', '/evaluations/create'],
      'evaluations/create': ['/evaluations', '/evaluations'],
    };
    for (const [page, links] of Object.entries(expected)) {
      expect(found[page].map(splitProject)).toEqual(links.map((link) => ({ link, project })));
    }
  });
}

/** Saves in a child process whose HOME is the test folder. */
function saveAt(address: string): string {
  const script = `
    const { actions } = await import(process.argv[1]);
    const body = new FormData();
    body.set('sessionId', 's1');
    const request = new Request(process.argv[2], { method: 'POST', body });
    await actions.default({ request, url: new URL(process.argv[2]) }).catch((r) => console.log(r.location));
  `;
  const result = spawnSync(process.execPath, ['-e', script, CREATE, address], {
    cwd: root,
    env: { PATH: process.env.PATH, HOME: root, USERPROFILE: root, OMCUSTOM_STATE_DIR: root },
    encoding: 'utf8',
    timeout: 20_000,
  });
  return result.stdout.trim() || result.stderr;
}

it('returns to the list of the same project after saving', () => {
  const address = 'http://localhost/evaluations/create';
  expect(saveAt(`${address}?project=second-one`)).toBe('/evaluations?project=second-one');
  expect(saveAt(address)).toBe('/evaluations');
});
