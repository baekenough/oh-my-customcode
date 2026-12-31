/** What `update` and `doctor` say about skills that agents name and that are not installed. */

import { withFolder } from '../core/project-lock-message.js';
import type { SkillReference } from '../core/skill-references.js';
import { i18n } from '../i18n/index.js';

export const skillsMissingHeader = (references: readonly SkillReference[]): string =>
  i18n.t('skillsMissing', { count: String(references.length) });

/** The agent, the skill, and what helps. `isBatch`: the command has to name the project. */
export function describeSkillReference(
  { agent, skill, isInstallable }: SkillReference,
  project: string,
  isBatch = false
): string {
  const hint = i18n.t(isInstallable ? 'skillsHintUpdate' : 'skillsHintRename');
  return `${agent}: ${skill}. ${withFolder(hint, project, isBatch)}`;
}
