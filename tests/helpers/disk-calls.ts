/**
 * Finds code that changes something on disk without `src/utils/disk.ts`. It looks at what bun's
 * transpiler makes of the source: no comments, no types, and every import written in the same way.
 *
 * It is there for mistakes, not for somebody who hides a call. Known to be open:
 * - in a file with a parameter of the type `typeof import('node:fs/promises')`, the module under any
 *   name can also be handed to a function of another file, or used as `(0, fs).rm` or `[fs, 1]`;
 * - a name of a module or program that is put together or held in a variable;
 * - a program that is not in {@link WRITERS}, or a redirection in a command line, in a file that may
 *   start programs: the list of those files in `disk.test.ts` says what each one runs;
 * - a package that writes files itself.
 */

/** What only reads, and types. Everything else of `node:fs` has to come from `disk.ts` */
const READING = new Set([
  ...['access', 'lstat', 'readdir', 'readFile', 'readlink', 'realpath', 'stat', 'statfs'].flatMap(
    (name) => [name, `${name}Sync`]
  ),
  ...['existsSync', 'createReadStream', 'constants'],
]);
/** Programs that write files themselves, or run others */
const WRITERS = ['cp', 'ditto', 'dd', 'ln', 'mkdir', 'mv', 'rm', 'rmdir', 'rsync', 'tar', 'tee']
  .concat(['touch', 'unlink', 'bash', 'sh', 'zsh'])
  .join('|');
const WRITER = new RegExp(`\\(\\s*["'\`](?:\\S*/)?(?:${WRITERS})(?=[\\s"'\`])`, 'g');

const FS = String.raw`["'\`](?:node:)?fs(?:/promises)?["'\`]`;
const FS_NAME = new RegExp(FS, 'g');
/** Each way to get at the module that the source uses: an import, or a constant with a dynamic one */
const TAKEN = new RegExp(
  `import ([^;"']+?) from ${FS}|(?:const|let|var) ([^;=]+?) = await import\\(${FS}\\)`,
  'g'
);
/** A parameter that is the whole module */
const PARAMETER = /(\w+)\??: typeof import\(\s*["'](?:node:)?fs(?:\/promises)?["']\s*\)/g;
/** Each of them gets at a module, or at what starts programs, without an import that can be seen */
const HIDDEN = /(?<![\w$])(?:createRequire|getBuiltinModule)(?![\w$])/g;
/** What starts programs: the module of Node, and ours around it */
const STARTS = /(?:^(?:node:)?child_process|\/run-program(?:\.js)?)$/;

export interface DiskCalls {
  /** What is not allowed */
  problems: string[];
  /** Whether the file starts other programs */
  hasChildren: boolean;
}

const transpiler = new Bun.Transpiler({ loader: 'ts' });

/** The names in `{ a, b as c, d: e }`, each with the one that the file uses. */
const namesIn = (list: string): string[][] =>
  list
    .split(',')
    .map((one) => one.trim().split(/\s+as\s+|\s*:\s*/))
    .filter(([name]) => name !== '');

/** Of what a file takes out of the module: the names for all of it, and the ones that change something. */
function takenNames(source: string, code: string) {
  const taken = [...code.matchAll(TAKEN)].map(([, one, other]) =>
    (one ?? other ?? '').split(/[{}]/)
  );
  const single = taken.flatMap(([outside = '', list = '']) => [
    ...outside.split(',').map((name) => ['default', name.replace('* as', '').trim()]),
    ...namesIn(list),
  ]);
  const parameters = [...source.matchAll(PARAMETER)].map(([, name = '']) => name);
  const whole = new Set(parameters);
  const problems: string[] = [];
  for (const [name = '', local = name] of single) {
    if (local === '') continue;
    if (name === 'promises' || name === 'default') whole.add(local);
    else if (!READING.has(name)) problems.push(name);
  }
  return { whole, problems, isHandedOn: parameters.length > 0 };
}

/** The uses of `name`, which stands for the whole module, that do more than read. */
function usesOf(name: string, code: string, isHandedOn: boolean): string[] {
  // Handed on, it is the parameter of a function here, whose name is looked for too
  const notHandedOn = isHandedOn ? '(?!\\s*[,)])' : '';
  const uses = new RegExp(
    `(?<![\\w$./])${name}(?![\\w$])(?!:)(?:\\s*\\.\\s*(\\w+))?${notHandedOn}`,
    'g'
  );
  return [...code.matchAll(uses)]
    .filter(([, member]) => member === undefined || !READING.has(member))
    .map(([, member]) => (member === undefined ? `${name} as a whole` : `${name}.${member}`));
}

export function findDiskCalls(text: string): DiskCalls {
  const source = text.replace(/^#!.*/, '');
  const code = transpiler.transformSync(source);
  const { whole, problems, isHandedOn } = takenNames(source, code);
  const rest = code.replace(TAKEN, '');
  for (const [name] of rest.matchAll(FS_NAME)) problems.push(`${name.slice(1, -1)}, unseen`);
  for (const name of whole) problems.push(...usesOf(name, rest, isHandedOn));
  for (const [use] of rest.matchAll(/(?<![\w$])Bun(?![\w$])(?:\.\w+)?/g)) problems.push(use);
  problems.push(...new Set(rest.match(HIDDEN)));
  const hasChildren = transpiler.scanImports(source).some(({ path }) => STARTS.test(path));
  if (hasChildren) {
    for (const [call] of rest.matchAll(WRITER)) {
      problems.push(`the program ${call.replace(/^\(\s*["'`]/, '')}`);
    }
  }
  return { problems, hasChildren };
}
