/**
 * Additional doctor check tests for uncovered warning paths
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readlink,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  checkContexts,
  checkGuides,
  checkHooks,
  checkSkillReferences,
  checkSymlinks,
  fixIssues,
} from '../../../src/cli/doctor.js';
import { withFolder } from '../../../src/core/project-lock-message.js';
import { i18n, initI18n } from '../../../src/i18n/index.js';

describe('doctor check warning paths', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'omcustom-doctor-checks-test-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  describe('checkGuides', () => {
    it('should warn when guides directory exists but is empty (0 topics)', async () => {
      // Setup: create empty guides directory
      const guidesDir = join(tempDir, 'guides');
      await mkdir(guidesDir, { recursive: true });

      const result = await checkGuides(tempDir);

      expect(result.status).toBe('warn');
      expect(result.name).toBe('Guides');
      expect(result.message).toContain('0 topics found');
      expect(result.fixable).toBe(false);
    });

    it('should pass when guides directory has subdirectories', async () => {
      // Setup: create guides directory with topics
      const guidesDir = join(tempDir, 'guides');
      await mkdir(join(guidesDir, 'golang'), { recursive: true });
      await mkdir(join(guidesDir, 'python'), { recursive: true });

      const result = await checkGuides(tempDir);

      expect(result.status).toBe('pass');
      expect(result.message).toContain('2 topics');
    });

    it('should fail when guides directory does not exist', async () => {
      // No guides directory created

      const result = await checkGuides(tempDir);

      expect(result.status).toBe('fail');
      expect(result.message).toContain('not found');
      expect(result.fixable).toBe(true);
    });
  });

  describe('checkHooks', () => {
    it('should warn when hooks directory exists but is empty', async () => {
      // Setup: create empty hooks directory
      const hooksDir = join(tempDir, '.claude', 'hooks');
      await mkdir(hooksDir, { recursive: true });

      const result = await checkHooks(tempDir);

      expect(result.status).toBe('warn');
      expect(result.name).toBe('Hooks');
      expect(result.message).toContain('.claude/hooks has no files');
      expect(result.message).toContain("Run 'omcustom update'");
      expect(result.fixable).toBe(false);
    });

    // IT-13: update leaves a folder alone that the user's settings keep
    describe('an empty folder that is kept', () => {
      const SOURCES: Array<[string, string, object]> = [
        ['preserveFiles', '.omcustomrc.json', { preserveFiles: ['.claude/hooks/'] }],
        ['preserveFiles with the parent', '.omcustomrc.json', { preserveFiles: ['.claude'] }],
        ['the manifest', '.omcustom-customizations.json', { preserveFiles: ['.claude/hooks'] }],
        [
          'customComponents',
          '.omcustomrc.json',
          { customComponents: [{ type: 'hook', name: 'mine', path: '.claude/hooks' }] },
        ],
      ];

      afterEach(async () => {
        await i18n.changeLanguage('en');
      });

      for (const [what, file, content] of SOURCES) {
        it(`names the settings, because update cannot help: ${what}`, async () => {
          await initI18n('en');
          await mkdir(join(tempDir, '.claude/hooks'), { recursive: true });
          await writeFile(join(tempDir, file), JSON.stringify(content));

          const english = await checkHooks(tempDir);
          expect(english).toMatchObject({ status: 'warn', fixable: false });
          expect(english.message).toBe(
            ".claude/hooks has no files, so the hook scripts in it cannot run. 'omcustom update' does not fill it, because your settings keep it as it is. Take it out of the kept paths in .omcustomrc.json or .omcustom-customizations.json and run 'omcustom update', or restore the files yourself."
          );

          await i18n.changeLanguage('ko');
          const korean = await checkHooks(tempDir);
          expect(korean.message).toContain('.omcustom-customizations.json');
          expect(korean.message).toContain('직접 복원');
        });
      }

      it('keeps the short advice when only another path is kept', async () => {
        await initI18n('en');
        await mkdir(join(tempDir, '.claude/hooks'), { recursive: true });
        const config = { preserveFiles: ['.claude/hooks/mine.sh', '.claude/hooks-old'] };
        await writeFile(join(tempDir, '.omcustomrc.json'), JSON.stringify(config));
        expect((await checkHooks(tempDir)).message).toEndWith("Run 'omcustom update'.");
      });
    });

    it('should pass when hooks directory has hook files', async () => {
      // Setup: create hooks directory with files
      const hooksDir = join(tempDir, '.claude', 'hooks');
      await mkdir(hooksDir, { recursive: true });
      await writeFile(join(hooksDir, 'hooks.json'), '{}');
      await writeFile(join(hooksDir, 'pre-commit.sh'), '#!/bin/bash\necho "test"');

      const result = await checkHooks(tempDir);

      expect(result.status).toBe('pass');
      expect(result.message).toContain('2 files');
    });

    it('should fail when hooks directory does not exist', async () => {
      // No hooks directory created

      const result = await checkHooks(tempDir);

      expect(result.status).toBe('fail');
      expect(result.message).toContain('not found');
      expect(result.fixable).toBe(true);
    });

    it('should count only .sh, .json, and .yaml files', async () => {
      // Setup: create hooks directory with mixed files
      const hooksDir = join(tempDir, '.claude', 'hooks');
      await mkdir(hooksDir, { recursive: true });
      await writeFile(join(hooksDir, 'hooks.json'), '{}');
      await writeFile(join(hooksDir, 'pre-commit.sh'), '#!/bin/bash');
      await writeFile(join(hooksDir, 'config.yaml'), 'key: value');
      await writeFile(join(hooksDir, 'readme.txt'), 'not a hook'); // Should not be counted
      await writeFile(join(hooksDir, 'readme.md'), '# Hooks'); // Should not be counted

      const result = await checkHooks(tempDir);

      expect(result.status).toBe('pass');
      expect(result.message).toContain('3 files'); // Only .sh, .json, .yaml
    });
  });

  // IT-14: update leaves a kept skill alone, so a full update cannot bring its SKILL.md back
  describe('checkSkillReferences', () => {
    const SKILL = '.claude/skills/dev-review';

    beforeEach(async () => {
      await initI18n('en');
      await mkdir(join(tempDir, '.claude/agents'), { recursive: true });
      await mkdir(join(tempDir, SKILL), { recursive: true });
      const agent = '---\nname: mine\nskills: [dev-review]\n---\nText\n';
      await writeFile(join(tempDir, '.claude/agents/mine.md'), agent);
    });

    /** What doctor advises, with these entries in the manifest. */
    async function advice(manifest?: object): Promise<string[] | undefined> {
      const file = join(tempDir, '.omcustom-customizations.json');
      if (manifest) await writeFile(file, JSON.stringify(manifest));
      const result = await checkSkillReferences(tempDir);
      expect(result).toMatchObject({ status: 'warn', fixable: false });
      return result?.details;
    }
    /** The command names the folder, because the test does not run in it. */
    const line = (key: string): string[] => [
      `.claude/agents/mine.md: dev-review. ${withFolder(i18n.t(key), tempDir)}`,
    ];

    for (const key of ['preserveFiles', 'modifiedFiles', 'customComponents']) {
      for (const path of [SKILL, `${SKILL}/`, `${SKILL}/SKILL.md`]) {
        it(`does not advise a full update for ${path} in ${key} of the manifest`, async () => {
          expect(await advice({ [key]: [path] })).toEqual(line('skillsHintRename'));
        });
      }
    }

    it('advises a full update when the manifest is missing or keeps another skill', async () => {
      expect(await advice()).toEqual(line('skillsHintUpdate'));
      const other = { preserveFiles: ['.claude/skills/dev-review-mine', '.claude/skills/other'] };
      expect(await advice(other)).toEqual(line('skillsHintUpdate'));
      expect(line('skillsHintUpdate')).not.toEqual(line('skillsHintRename'));
    });
  });

  // Nothing records who made a link, so doctor only names one (C04)
  describe('checkSymlinks', () => {
    const REFS = '.claude/skills/own/refs';

    beforeEach(async () => {
      await initI18n('en');
      await mkdir(join(tempDir, REFS), { recursive: true });
    });

    afterEach(async () => {
      await i18n.changeLanguage('en');
    });

    // IT-15: other links are not looked at, so the text must not speak for them
    it('says what was checked when nothing is wrong, in both languages', async () => {
      await mkdir(join(tempDir, '.claude/agents'), { recursive: true });
      await symlink('not-there', join(tempDir, '.claude/agents/old.md'));

      const english = await checkSymlinks(tempDir);
      expect(english.status).toBe('pass');
      expect(english.message).toBe('All links in the refs/ folders of the skills are valid');

      await i18n.changeLanguage('ko');
      const korean = await checkSymlinks(tempDir);
      expect(korean.message).toBe('스킬의 refs/ 폴더에 있는 링크가 모두 정상입니다');
    });

    it('tells a missing target from one that cannot be checked, in both languages', async () => {
      await symlink('absent.md', join(tempDir, REFS, 'gone'));
      await symlink('loop', join(tempDir, REFS, 'loop'));
      await writeFile(join(tempDir, 'real.md'), 'x');
      await symlink('../../../../real.md', join(tempDir, REFS, 'good'));

      const english = await checkSymlinks(tempDir);
      expect(english).toMatchObject({ status: 'warn', fixable: false });
      expect(english.message).toBe(
        '2 link(s) lead to nothing or cannot be checked. doctor does not remove them:'
      );
      expect(english.details).toEqual([
        `${REFS}/gone: the target is missing`,
        `${REFS}/loop: the target cannot be checked (ELOOP)`,
      ]);

      await i18n.changeLanguage('ko');
      const korean = await checkSymlinks(tempDir);
      expect(korean.message).toBe(
        '대상이 없거나 확인할 수 없는 링크가 2개 있습니다. doctor는 링크를 지우지 않습니다:'
      );
      expect(korean.details?.[0]).toBe(`${REFS}/gone: 대상이 없습니다`);
    });

    it.skipIf(process.getuid?.() === 0)('names a target in a closed folder', async () => {
      const closed = join(tempDir, 'closed');
      await mkdir(closed);
      await writeFile(join(closed, 'a.md'), 'x');
      await symlink('../../../../closed/a.md', join(tempDir, REFS, 'hidden'));
      await chmod(closed, 0o000);
      try {
        const { details } = await checkSymlinks(tempDir);
        expect(details).toEqual([`${REFS}/hidden: the target cannot be checked (EACCES)`]);
      } finally {
        await chmod(closed, 0o755);
      }
    });

    it('--fix leaves every link as it is', async () => {
      await symlink('absent.md', join(tempDir, REFS, 'gone'));

      const [check] = await fixIssues([await checkSymlinks(tempDir)], tempDir);

      expect(check).toMatchObject({ status: 'warn' });
      expect(check?.fixed).toBeUndefined();
      expect((await lstat(join(tempDir, REFS, 'gone'))).isSymbolicLink()).toBe(true);
      expect(await readlink(join(tempDir, REFS, 'gone'))).toBe('absent.md');
      expect(await readdir(join(tempDir, REFS))).toEqual(['gone']);
    });
  });

  describe('checkContexts', () => {
    it('should warn when contexts directory exists but is empty', async () => {
      // Setup: create empty contexts directory
      const contextsDir = join(tempDir, '.claude', 'contexts');
      await mkdir(contextsDir, { recursive: true });

      const result = await checkContexts(tempDir);

      expect(result.status).toBe('warn');
      expect(result.name).toBe('Contexts');
      expect(result.message).toContain('directory is empty');
      expect(result.fixable).toBe(false);
    });

    it('should pass when contexts directory has markdown files', async () => {
      // Setup: create contexts directory with files
      const contextsDir = join(tempDir, '.claude', 'contexts');
      await mkdir(contextsDir, { recursive: true });
      await writeFile(join(contextsDir, 'dev.md'), '# Development context');
      await writeFile(join(contextsDir, 'prod.md'), '# Production context');

      const result = await checkContexts(tempDir);

      expect(result.status).toBe('pass');
      expect(result.message).toContain('2 files');
    });

    it('should fail when contexts directory does not exist', async () => {
      // No contexts directory created

      const result = await checkContexts(tempDir);

      expect(result.status).toBe('fail');
      expect(result.message).toContain('not found');
      expect(result.fixable).toBe(true);
    });

    it('should count only .md files', async () => {
      // Setup: create contexts directory with mixed files
      const contextsDir = join(tempDir, '.claude', 'contexts');
      await mkdir(contextsDir, { recursive: true });
      await writeFile(join(contextsDir, 'dev.md'), '# Dev');
      await writeFile(join(contextsDir, 'staging.md'), '# Staging');
      await writeFile(join(contextsDir, 'config.json'), '{}'); // Should not be counted
      await writeFile(join(contextsDir, 'readme.txt'), 'not markdown'); // Should not be counted

      const result = await checkContexts(tempDir);

      expect(result.status).toBe('pass');
      expect(result.message).toContain('2 files'); // Only .md files
    });
  });

  describe('edge cases', () => {
    it('should handle guides directory with files but no subdirectories', async () => {
      // Setup: create guides directory with files (not subdirectories)
      const guidesDir = join(tempDir, 'guides');
      await mkdir(guidesDir, { recursive: true });
      await writeFile(join(guidesDir, 'README.md'), '# Guides');
      await writeFile(join(guidesDir, 'index.md'), '# Index');

      const result = await checkGuides(tempDir);

      // Should warn because countDirectories only counts directories, not files
      expect(result.status).toBe('warn');
      expect(result.message).toContain('0 topics');
    });

    it('should handle custom rootDir parameter for hooks', async () => {
      // Test with custom root directory
      const customRoot = '.custom';
      const hooksDir = join(tempDir, customRoot, 'hooks');
      await mkdir(hooksDir, { recursive: true });
      await writeFile(join(hooksDir, 'hooks.json'), '{}');

      const result = await checkHooks(tempDir, customRoot);

      expect(result.status).toBe('pass');
      expect(result.message).toContain('Hooks OK');
    });

    it('should handle custom rootDir parameter for contexts', async () => {
      // Test with custom root directory
      const customRoot = '.custom';
      const contextsDir = join(tempDir, customRoot, 'contexts');
      await mkdir(contextsDir, { recursive: true });
      await writeFile(join(contextsDir, 'dev.md'), '# Dev');

      const result = await checkContexts(tempDir, customRoot);

      expect(result.status).toBe('pass');
      expect(result.message).toContain('Contexts OK');
    });

    it('should handle nested subdirectories in guides', async () => {
      // Setup: create nested structure in guides
      const guidesDir = join(tempDir, 'guides');
      await mkdir(join(guidesDir, 'golang', 'advanced'), { recursive: true });
      await mkdir(join(guidesDir, 'python'), { recursive: true });

      const result = await checkGuides(tempDir);

      // countDirectories only counts one level deep
      expect(result.status).toBe('pass');
      expect(result.message).toContain('2 topics'); // golang and python
    });
  });
});
