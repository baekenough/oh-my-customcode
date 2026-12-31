/** The config file of a test project, made anew whatever is there. */

import { getConfigPath, type OmccConfig, saveConfig } from '../../src/core/config.js';
import { readUserFile } from '../../src/core/user-file.js';

/** Save a config that was not made from the file: the test says that it may go. */
export async function overwriteConfig(project: string, config: OmccConfig): Promise<void> {
  const version = await readUserFile(getConfigPath(project));
  await saveConfig(project, config, { version });
}
