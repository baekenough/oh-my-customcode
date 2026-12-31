#!/usr/bin/env node
/**
 * Saves the files of one fix and undoes exactly that fix (deep-verify, Round 5).
 *
 *   fix-files.cjs before [id] < names   save the files before the fix; prints the id of the fix
 *   fix-files.cjs after <id>            save the same files right after the fix
 *   fix-files.cjs undo <id>             put the files back, if all are still as the fix left them
 *   fix-files.cjs drop <id>             delete the saved copies
 *
 * `names` is a JSON array of paths, relative to the project root. The names come from standard
 * input because a file name in the text of a shell command can be expanded to another name.
 *
 * Exit codes: 0 done, 1 a file changed after the fix and nothing was undone, 2 error.
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PREFIX = 'deep-verify-fix-';

class UsageError extends Error {}

const show = (names) => names.map((name) => `  ${JSON.stringify(name)}`).join('\n');

function folderOf(id) {
  if (!/^[A-Za-z0-9]{6}$/.test(id ?? '')) throw new UsageError('the id of the fix is missing or wrong');
  const folder = path.join(os.tmpdir(), PREFIX + id);
  if (!fs.existsSync(path.join(folder, 'state.json'))) throw new UsageError(`no saved fix ${id}`);
  return folder;
}

const loadState = (folder) => JSON.parse(fs.readFileSync(path.join(folder, 'state.json'), 'utf8'));
const saveState = (folder, state) =>
  fs.writeFileSync(path.join(folder, 'state.json'), JSON.stringify(state));

function readNames() {
  let names;
  try {
    names = JSON.parse(fs.readFileSync(0, 'utf8'));
  } catch (error) {
    throw new UsageError(`standard input is not a JSON array of file names: ${error.message}`);
  }
  const valid = (name) => typeof name === 'string' && name !== '' && !name.includes('\0');
  if (!Array.isArray(names) || names.length === 0 || !names.every(valid)) {
    throw new UsageError('standard input must be a JSON array of at least one file name');
  }
  return names;
}

/** Path below the root. Symbolic links must not lead out of the project. */
function relativeName(root, name) {
  const relative = path.relative(root, path.resolve(root, name));
  const outside = (p) => p === '' || p === '..' || p.startsWith(`..${path.sep}`) || path.isAbsolute(p);
  if (outside(relative)) throw new UsageError(`not a file of the project: ${JSON.stringify(name)}`);
  let parent = path.dirname(path.join(root, relative));
  while (!fs.existsSync(parent)) parent = path.dirname(parent);
  const real = path.relative(root, fs.realpathSync(parent));
  if (real !== '' && outside(real)) {
    throw new UsageError(`leads out of the project: ${JSON.stringify(name)}`);
  }
  return relative;
}

/** Content and mode of a file, or null if there is none. */
function current(root, name) {
  const file = path.join(root, name);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat === undefined) return null;
  if (!stat.isFile()) throw new UsageError(`not a regular file: ${JSON.stringify(name)}`);
  return { data: fs.readFileSync(file), mode: stat.mode & 0o777 };
}

/** Saves one state of a file. The copy is needed again, so its content is checked. */
function saveCopy(folder, copy, state) {
  if (state === null) return null;
  const file = path.join(folder, copy);
  fs.writeFileSync(file, state.data, { mode: 0o600 });
  if (!fs.readFileSync(file).equals(state.data)) throw new Error(`the copy ${file} is not complete`);
  return { copy, mode: state.mode };
}

const loadCopy = (folder, saved) =>
  saved && { data: fs.readFileSync(path.join(folder, saved.copy)), mode: saved.mode };

const same = (a, b) =>
  a === null || b === null ? a === b : a.mode === b.mode && a.data.equals(b.data);

function before(id) {
  const names = readNames();
  const known = id === undefined ? undefined : folderOf(id);
  const state = known ? loadState(known) : { root: fs.realpathSync(process.cwd()), files: [] };
  if (state.saved) throw new UsageError('this fix is already finished; start a new one');
  // Everything is read before the folder is made: a wrong name leaves nothing behind.
  const added = [...new Set(names.map((name) => relativeName(state.root, name)))]
    .filter((name) => !state.files.some((file) => file.name === name))
    .map((name) => ({ name, content: current(state.root, name) }));
  const folder = known ?? fs.mkdtempSync(path.join(os.tmpdir(), PREFIX));
  for (const { name, content } of added) {
    const before = saveCopy(folder, `${state.files.length}.before`, content);
    state.files.push({ name, before });
  }
  saveState(folder, state);
  console.log(path.basename(folder).slice(PREFIX.length));
}

function after(id) {
  const folder = folderOf(id);
  const state = loadState(folder);
  if (state.saved) throw new UsageError('the files after this fix are already saved');
  state.files.forEach((file, index) => {
    file.after = saveCopy(folder, `${index}.after`, current(state.root, file.name));
  });
  state.saved = true;
  saveState(folder, state);
}

function putBack(file, content) {
  if (content === null) {
    fs.rmSync(file, { force: true });
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content.data);
  fs.chmodSync(file, content.mode);
}

function undo(id) {
  const folder = folderOf(id);
  const { root, files, saved } = loadState(folder);
  if (!saved) throw new UsageError('the files after this fix were not saved; nothing was undone');
  const changed = files.filter((file) => {
    relativeName(root, file.name);
    return !same(current(root, file.name), loadCopy(folder, file.after));
  });
  if (changed.length > 0) {
    console.error(`Nothing was undone. Changed after the fix:\n${show(changed.map((f) => f.name))}`);
    console.error(`Saved copies: ${folder}`);
    return 1;
  }
  const states = files.map((file) => ({ ...file, content: loadCopy(folder, file.before) }));
  try {
    for (const { name, content } of states) putBack(path.join(root, name), content);
  } catch (error) {
    throw new Error(`the undo is not complete: ${error.message}\nSaved copies: ${folder}`);
  }
  console.log(`Undone:\n${show(files.map((file) => file.name))}`);
  return 0;
}

const drop = (id) => fs.rmSync(folderOf(id), { recursive: true });

const COMMANDS = { before, after, undo, drop };

try {
  const [command, id, ...rest] = process.argv.slice(2);
  if (!Object.hasOwn(COMMANDS, command ?? '') || rest.length > 0) {
    throw new UsageError('usage: fix-files.cjs before [id] | after <id> | undo <id> | drop <id>');
  }
  process.exitCode = COMMANDS[command](id) ?? 0;
} catch (error) {
  console.error(`fix-files: ${error.message}`);
  process.exitCode = 2;
}
