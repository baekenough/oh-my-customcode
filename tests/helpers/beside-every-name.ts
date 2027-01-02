/**
 * Runs a command on the stand-in for an exFAT disk, and then again with a text of the user beside every
 * name that it changed. No list of places: the command itself says where the texts have to be.
 */

import * as fs from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import { _setRegistryDirForTesting } from '../../src/core/registry.js';
import { lab } from './loss-lab.js';
import { actAsMacos } from './macos-disk.js';

/** A project in a home folder with room for an export, all on the same disk. */
export interface World {
  /** The home folder */
  root: string;
  project: string;
}

export interface Scenario {
  /** Changes a fresh copy of an installed project, without the stand-in */
  prepare?: (world: World) => Promise<void>;
  run: (world: World) => Promise<unknown>;
  state?: 'empty' | 'installed' | 'older';
}

export interface Findings {
  /** The names whose text was lost */
  lost: string[];
  /** All names that had a text beside them in some run */
  tried: string[];
  runs: number;
}

/** A run id, and the random part of a file name, that a scenario chooses itself */
export const KNOWN_ID = '00000000-0000-4000-8000-000000000000';
export const KNOWN_PART = '0123456789ab';
/** What nobody knows before the run, so that nothing can be beside it */
const RANDOM = /\d{4}-\d\d-\d\dT[\d-]+Z|[0-9a-f]{12}/;

const { existsSync, readdirSync, readFileSync, statSync, writeFileSync } = fs;
const textFor = (name: string): string => `words of the user beside ${name}`;

/** A name in a new backup folder: what is beside it comes from the project, moved or copied. */
const atHome = (name: string): string =>
  name.replace(
    /^project\/\.(?:claude|omcustom)-backup-\d[^/]*\/(?:retired\/)?(claude(?=\/|$))?/,
    (_all, claude?: string) => `project/${claude === undefined ? '' : '.claude'}`
  );

/** Every text of {@link textFor} below `root`, wherever it is now. */
function textsBelow(root: string): Set<string> {
  const texts = new Set<string>();
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    if (!entry.isFile() || statSync(path).size > 400) continue;
    const text = readFileSync(path, 'utf8');
    if (text.startsWith('words of the user')) texts.add(text);
  }
  return texts;
}

interface Run {
  changed: string[];
  /** Both names of each move, when both are known: no new file, and none that gives way to one */
  moved: string[];
  asked: Set<string>;
  lost: string[];
  placed: string[];
}

async function runOnce(scenario: Scenario, names: readonly string[]): Promise<Run> {
  const { prepare, run, state = 'installed' } = scenario;
  const project = await lab.project(state);
  const world = { root: dirname(project), project };
  const home = process.env.HOME;
  process.env.HOME = world.root;
  _setRegistryDirForTesting(join(world.root, 'registry'));
  try {
    await prepare?.(world);
    const place = (name: string): string => join(world.root, dirname(name), `._${basename(name)}`);
    const placed = names.filter((name) => existsSync(dirname(place(name))));
    for (const name of placed) writeFileSync(place(name), textFor(name));
    const standIn = actAsMacos(world.root);
    try {
      await run(world);
    } finally {
      standIn.restore();
    }
    const texts = textsBelow(world.root);
    const inWorld = (path: string): string =>
      atHome(relative(world.root, path).split(sep).join('/'));
    return {
      changed: [...standIn.changed].map(inWorld),
      moved: [...standIn.moves]
        .map((move) => move.map(inWorld) as [string, string])
        .flatMap(([to, from]) => (isKnown(from) && isKnown(to) ? [from, to] : [])),
      asked: new Set([...standIn.asked].map(inWorld)),
      lost: placed.filter((name) => !texts.has(textFor(name))),
      placed,
    };
  } finally {
    _setRegistryDirForTesting(join(lab.root, 'registry'));
    if (home === undefined) delete process.env.HOME;
    else process.env.HOME = home;
  }
}

const isKnown = (name: string): boolean =>
  !RANDOM.test(name.replaceAll(KNOWN_ID, '').replaceAll(KNOWN_PART, '')) &&
  !basename(name).startsWith('._');

/**
 * A run with a text beside many names tells of every one that it came to: it asked, or the text is
 * gone. The others wait behind an error for the next run. When a run comes to none of them, the next
 * one gets a run of its own. So does, at the end, each name of a move: a text beside the one stops
 * it before anybody asks for the other, and the question that was seen can be one of a later step.
 */
export async function textBesideEveryName(scenario: Scenario): Promise<Findings> {
  const first = await runOnce(scenario, []);
  let waiting = [...new Set(first.changed.filter(isKnown))];
  const tried = new Set<string>();
  const lost = new Set<string>();
  let runs = 1;
  const next = async (names: readonly string[]): Promise<Run> => {
    const found = await runOnce(scenario, names);
    runs++;
    for (const name of found.lost) lost.add(name);
    return found;
  };
  while (waiting.length > 0) {
    // Without the ones whose folder is not there before the command makes it
    const { placed, asked } = await next(waiting);
    const reached = placed.filter((name) => asked.has(name) || lost.has(name));
    if (reached.length === 0) reached.push(...(await next(placed.slice(0, 1))).placed);
    for (const name of reached) tried.add(name);
    waiting = placed.filter((name) => !tried.has(name));
  }
  for (const name of new Set(first.moved)) if (tried.has(name)) await next([name]);
  return { lost: [...lost].sort(), tried: [...tried].sort(), runs };
}
