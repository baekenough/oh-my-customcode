import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

export const AUTO_DEV_TREES = ['.claude', 'templates/.claude'] as const;

interface Step {
  prompt_file?: string;
  read?: { file: string }[];
}

/** The parts are consecutive cuts of one YAML document, including their line endings. */
export function readAutoDev(tree: (typeof AUTO_DEV_TREES)[number]): string {
  const workflows = join(import.meta.dir, '../..', tree, 'skills/pipeline/workflows');
  const dir = join(workflows, 'auto-dev');
  const parts = readdirSync(dir).sort();
  if (!parts.length) throw new Error(`No auto-dev parts in ${dir}`);

  const index: { steps: Step[] } = parse(readFileSync(join(workflows, 'auto-dev.yaml'), 'utf8'));
  const named = new Set<string>();
  for (const step of index.steps) {
    if (step.prompt_file !== undefined) named.add(step.prompt_file);
    for (const item of step.read ?? []) named.add(item.file);
  }
  for (const file of named) {
    if (!parts.some((part) => file === `auto-dev/${part}`)) {
      throw new Error(`${tree}: missing auto-dev part named in the index: ${file}`);
    }
  }

  // Losing the last part and its index entry together would leave no numbering gap.
  if (parts.length < 20) throw new Error(`${dir}: expected at least 20 parts, got ${parts.length}`);

  return parts
    .map((part, i) => {
      const prefix = `${String(i).padStart(2, '0')}-`;
      if (!part.startsWith(prefix)) throw new Error(`${dir}: expected ${prefix}*, got ${part}`);
      if (!named.has(`auto-dev/${part}`)) throw new Error(`${dir}: unlisted part ${part}`);
      const text = readFileSync(join(dir, part), 'utf8');
      if (!text.length) throw new Error(`${dir}: empty part ${part}`);
      return text;
    })
    .join('');
}
