import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as fsp from 'node:fs/promises';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  type AgentConfig,
  ConfigUnreadableError,
  type CustomComponentConfig,
  configExists,
  deleteConfig,
  getAgentConfig,
  getConfigPath,
  getConfiguredAgents,
  getConfigValue,
  getDefaultConfig,
  getDefaultPreferences,
  loadConfig,
  mergeConfig,
  type OmccConfig,
  readConfig,
  removeAgentConfig,
  saveConfig,
  setAgentConfig,
  setConfigValue,
  updateConfig,
  validateConfig,
} from '../../../src/core/config.js';

describe('config', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'omcustom-config-test-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  describe('getDefaultConfig', () => {
    it('should return config with correct structure', () => {
      const config = getDefaultConfig();

      expect(config.configVersion).toBe(1);
      expect(config.version).toBe('0.0.0');
      expect(config.language).toBe('en');
      expect(config.installedAt).toBe('');
      expect(config.lastUpdated).toBe('');
      expect(config.installedComponents).toEqual([]);
      expect(config.componentVersions).toEqual({});
      expect(config.agents).toBeUndefined();
      expect(config.preferences).toBeDefined();
      expect(config.sourceRepo).toBe('https://github.com/baekenough/oh-my-customcode');
      expect(config.autoUpdate).toBeDefined();
    });
  });

  describe('an edit between reading and saving', () => {
    const CHANGED = 'it changed during this run';
    const fileOf = () => join(tempDir, '.omcustomrc.json');
    const put = (mine: string) => writeFile(fileOf(), JSON.stringify({ version: '1', mine }));
    const isEdited = async () =>
      expect(JSON.parse(await readFile(fileOf(), 'utf-8'))).toEqual({ version: '1', mine: 'v2' });

    it('stops updateConfig, whose config is a merged one', async () => {
      await put('v1');
      const original = fsp.readFile;
      let isDone = false;
      const spy = spyOn(fsp, 'readFile').mockImplementation((async (
        path: string,
        ...rest: never[]
      ) => {
        const content = await original(path, ...rest);
        if (path.endsWith('.omcustomrc.json') && !isDone) {
          isDone = true;
          await put('v2');
        }
        return content;
      }) as typeof fsp.readFile);
      const run = updateConfig(tempDir, { language: 'ko' }).finally(() => spy.mockRestore());
      await expect(run).rejects.toThrow(CHANGED);
      await isEdited();
    });

    it.each([
      ['the same object', (config: OmccConfig) => config],
      ['a merged one', (config: OmccConfig) => mergeConfig(config, { language: 'ko' })],
      ['a spread', (config: OmccConfig) => ({ ...config })],
      ['a copy', (config: OmccConfig) => structuredClone(config)],
    ])('stops saveConfig with %s after somebody else read the edit', async (_name, change) => {
      await put('v1');
      const config = change(await loadConfig(tempDir));
      config.language = 'ko';
      await put('v2');
      await loadConfig(tempDir);
      await expect(saveConfig(tempDir, config)).rejects.toThrow('.omcustomrc.json');
      await isEdited();
    });

    it.each([
      ['a spread', (config: OmccConfig) => ({ ...config })],
      ['a copy', (config: OmccConfig) => structuredClone(config)],
    ])('%s is refused when nobody knows its version, and goes with it', async (_name, change) => {
      await put('v1');
      const { config, version } = await readConfig(tempDir);
      const copy = change(config);
      copy.language = 'ko';
      await expect(saveConfig(tempDir, copy)).rejects.toThrow('it is a copy, or it was not loaded');
      await saveConfig(tempDir, copy, { version });
      expect((await loadConfig(tempDir)).language).toBe('ko');
    });

    it.each([
      ['the same object', (config: OmccConfig) => config],
      ['a spread', (config: OmccConfig) => ({ ...config, language: 'ko' as const })],
      ['a merged one', (config: OmccConfig) => mergeConfig(config, { language: 'ko' })],
      ['a copy', (config: OmccConfig) => structuredClone(config)],
    ])('stops saveConfig with %s, also by another name of the folder', async (_name, change) => {
      const alias = `${tempDir}-alias`;
      await symlink(tempDir, alias);
      try {
        for (const dir of [tempDir, alias]) {
          await put('v1');
          const config = change(await loadConfig(tempDir));
          config.language = 'ko';
          await put('v2');
          await expect(saveConfig(dir, config)).rejects.toThrow('.omcustomrc.json');
          await isEdited();
          // Read again, it goes; a copy does not say what it was made from
          const { config: now, version } = await readConfig(dir);
          await saveConfig(dir, change(now), { version });
        }
      } finally {
        await rm(alias);
      }
    });
  });

  describe('getDefaultPreferences', () => {
    it('should return default preferences with correct values', () => {
      const prefs = getDefaultPreferences();

      expect(prefs.logLevel).toBe('info');
      expect(prefs.colors).toBe(true);
      expect(prefs.showProgress).toBe(true);
      expect(prefs.confirmPrompts).toBe(true);
      expect(prefs.autoBackup).toBe(true);
      expect(prefs.autoRegisterHooks).toBe(true);
    });
  });

  describe('getConfigPath', () => {
    it('should return correct config path for given directory', () => {
      const path = getConfigPath('/some/project/dir');
      expect(path).toBe('/some/project/dir/.omcustomrc.json');
    });

    it('should handle paths with trailing slash', () => {
      const path = getConfigPath(tempDir);
      expect(path).toBe(join(tempDir, '.omcustomrc.json'));
    });
  });

  describe('loadConfig', () => {
    it('should return default config when config file does not exist', async () => {
      const config = await loadConfig(tempDir);

      expect(config.configVersion).toBe(1);
      expect(config.version).toBe('0.0.0');
      expect(config.language).toBe('en');
    });

    it('should load config from existing file', async () => {
      // Create a config file
      const customConfig: Partial<OmccConfig> = {
        configVersion: 1,
        version: '1.2.3',
        language: 'ko',
        installedAt: '2025-01-01T00:00:00Z',
        lastUpdated: '2025-01-01T00:00:00Z',
        installedComponents: ['agent1', 'agent2'],
      };
      await writeFile(join(tempDir, '.omcustomrc.json'), JSON.stringify(customConfig));

      const config = await loadConfig(tempDir);

      expect(config.version).toBe('1.2.3');
      expect(config.language).toBe('ko');
      expect(config.installedComponents).toEqual(['agent1', 'agent2']);
    });

    it('should merge with default config for missing fields', async () => {
      // Create a partial config file
      const partialConfig = {
        configVersion: 1,
        version: '1.0.0',
        language: 'ko',
      };
      await writeFile(join(tempDir, '.omcustomrc.json'), JSON.stringify(partialConfig));

      const config = await loadConfig(tempDir);

      // Check merged values
      expect(config.version).toBe('1.0.0');
      expect(config.language).toBe('ko');
      // Check default values for missing fields
      expect(config.preferences).toBeDefined();
      expect(config.preferences?.logLevel).toBe('info');
      expect(config.autoUpdate).toBeDefined();
    });

    it('should reject invalid JSON instead of answering with the defaults (#2127)', async () => {
      // Create an invalid JSON file
      await writeFile(join(tempDir, '.omcustomrc.json'), 'invalid json content');

      await expect(loadConfig(tempDir)).rejects.toThrow(ConfigUnreadableError);
      expect(await readFile(join(tempDir, '.omcustomrc.json'), 'utf-8')).toBe(
        'invalid json content'
      );
    });

    it('should migrate config from older version', async () => {
      // Create a config with version 0
      const oldConfig = {
        configVersion: 0,
        version: '0.5.0',
        language: 'en',
        installedAt: '2025-01-01T00:00:00Z',
        lastUpdated: '2025-01-01T00:00:00Z',
        installedComponents: [],
      };
      await writeFile(join(tempDir, '.omcustomrc.json'), JSON.stringify(oldConfig));

      const config = await loadConfig(tempDir);

      // Should be migrated to version 1
      expect(config.configVersion).toBe(1);
      expect(config.preferences).toBeDefined();
      expect(config.autoUpdate).toBeDefined();
    });

    it('should migrate in memory, and save the migrated config only on save (#2127)', async () => {
      // Create a config with version 0
      const oldConfig = {
        configVersion: 0,
        version: '0.5.0',
        language: 'en',
        installedAt: '2025-01-01T00:00:00Z',
        lastUpdated: '2025-01-01T00:00:00Z',
        installedComponents: [],
      };
      await writeFile(join(tempDir, '.omcustomrc.json'), JSON.stringify(oldConfig));

      const config = await loadConfig(tempDir);

      expect(JSON.parse(await readFile(join(tempDir, '.omcustomrc.json'), 'utf-8'))).toEqual(
        oldConfig
      );
      await saveConfig(tempDir, config);

      // Read the saved file to verify migration was persisted
      const savedContent = await readFile(join(tempDir, '.omcustomrc.json'), 'utf-8');
      const savedConfig = JSON.parse(savedContent);

      // Should have been saved with version 1
      expect(savedConfig.configVersion).toBe(1);
      expect(savedConfig.preferences).toBeDefined();
      expect(savedConfig.autoUpdate).toBeDefined();
    });

    it('should handle migration when configVersion equals 0', async () => {
      // Explicitly test the `config.configVersion < 1` branch with configVersion: 0
      const oldConfig = {
        configVersion: 0,
        version: '1.0.0',
        language: 'ko',
        installedAt: '2025-01-01',
        lastUpdated: '2025-01-01',
        installedComponents: ['test'],
      };
      await writeFile(join(tempDir, '.omcustomrc.json'), JSON.stringify(oldConfig));

      const config = await loadConfig(tempDir);

      // Migration should set configVersion to 1
      expect(config.configVersion).toBe(1);
      // Should add default preferences
      expect(config.preferences).toBeDefined();
      expect(config.preferences?.logLevel).toBe('info');
      // Should add default autoUpdate
      expect(config.autoUpdate).toBeDefined();
      expect(config.autoUpdate?.enabled).toBe(false);
      // Should preserve existing fields
      expect(config.language).toBe('ko');
      expect(config.installedComponents).toEqual(['test']);
    });
  });

  describe('saveConfig', () => {
    it('should save config to file', async () => {
      const config = getDefaultConfig();
      config.version = '2.0.0';
      config.language = 'ko';

      await saveConfig(tempDir, config);

      const savedContent = await readFile(join(tempDir, '.omcustomrc.json'), 'utf-8');
      const savedConfig = JSON.parse(savedContent);

      expect(savedConfig.version).toBe('2.0.0');
      expect(savedConfig.language).toBe('ko');
    });

    it('should update lastUpdated timestamp', async () => {
      const config = getDefaultConfig();
      const beforeSave = new Date();

      await saveConfig(tempDir, config);

      const savedContent = await readFile(join(tempDir, '.omcustomrc.json'), 'utf-8');
      const savedConfig = JSON.parse(savedContent);
      const lastUpdated = new Date(savedConfig.lastUpdated);

      expect(lastUpdated.getTime()).toBeGreaterThanOrEqual(beforeSave.getTime());
    });

    it('should create directory if it does not exist', async () => {
      const nestedDir = join(tempDir, 'nested', 'path');
      const config = getDefaultConfig();

      await saveConfig(nestedDir, config);

      const savedContent = await readFile(join(nestedDir, '.omcustomrc.json'), 'utf-8');
      const savedConfig = JSON.parse(savedContent);
      expect(savedConfig.configVersion).toBe(1);
    });
  });

  describe('mergeConfig', () => {
    it('should merge overrides into defaults', () => {
      const defaults = getDefaultConfig();
      const overrides: Partial<OmccConfig> = {
        version: '3.0.0',
        language: 'ko',
      };

      const merged = mergeConfig(defaults, overrides);

      expect(merged.version).toBe('3.0.0');
      expect(merged.language).toBe('ko');
      expect(merged.configVersion).toBe(1); // From defaults
    });

    it('should deeply merge preferences', () => {
      const defaults = getDefaultConfig();
      const overrides: Partial<OmccConfig> = {
        preferences: {
          logLevel: 'debug',
          colors: false,
          showProgress: true,
          confirmPrompts: true,
          autoBackup: true,
        },
      };

      const merged = mergeConfig(defaults, overrides);

      expect(merged.preferences?.logLevel).toBe('debug');
      expect(merged.preferences?.colors).toBe(false);
    });

    it('should deeply merge autoUpdate', () => {
      const defaults = getDefaultConfig();
      const overrides: Partial<OmccConfig> = {
        autoUpdate: {
          enabled: true,
          checkIntervalHours: 12,
          autoApplyMinor: true,
        },
      };

      const merged = mergeConfig(defaults, overrides);

      expect(merged.autoUpdate?.enabled).toBe(true);
      expect(merged.autoUpdate?.checkIntervalHours).toBe(12);
      expect(merged.autoUpdate?.autoApplyMinor).toBe(true);
    });

    it('should merge componentVersions', () => {
      const defaults = getDefaultConfig();
      defaults.componentVersions = { agent1: '1.0.0' };

      const overrides: Partial<OmccConfig> = {
        componentVersions: { agent2: '2.0.0' },
      };

      const merged = mergeConfig(defaults, overrides);

      expect(merged.componentVersions).toEqual({
        agent1: '1.0.0',
        agent2: '2.0.0',
      });
    });

    it('should merge agents', () => {
      const defaults = getDefaultConfig();
      defaults.agents = {
        agent1: {
          version: '1.0.0',
          source: 'local',
          lastUpdated: '2025-01-01T00:00:00Z',
          hasLocalModifications: false,
          enabled: true,
        },
      };

      const overrides: Partial<OmccConfig> = {
        agents: {
          agent2: {
            version: '2.0.0',
            source: 'local',
            lastUpdated: '2025-01-01T00:00:00Z',
            hasLocalModifications: false,
            enabled: true,
          },
        },
      };

      const merged = mergeConfig(defaults, overrides);

      expect(merged.agents).toHaveProperty('agent1');
      expect(merged.agents).toHaveProperty('agent2');
    });

    it('should include valid preserveFiles paths when targetDir is provided', () => {
      const defaults = getDefaultConfig();
      const overrides: Partial<OmccConfig> = {
        preserveFiles: ['valid/path.txt'],
      };

      const merged = mergeConfig(defaults, overrides, tempDir);

      expect(merged.preserveFiles).toContain('valid/path.txt');
    });

    it('should warn and exclude invalid preserveFiles paths when targetDir is provided', () => {
      const defaults = getDefaultConfig();
      const overrides: Partial<OmccConfig> = {
        preserveFiles: ['../../etc/passwd'],
      };

      const merged = mergeConfig(defaults, overrides, tempDir);

      expect(merged.preserveFiles).not.toContain('../../etc/passwd');
      expect(merged.preserveFiles).toHaveLength(4);
    });

    it('should deduplicate customComponents by path — later entry wins (line 213)', () => {
      const defaults = getDefaultConfig();
      const firstComponent: CustomComponentConfig = {
        type: 'agent',
        name: 'my-agent-v1',
        path: '.claude/agents/my-agent.md',
        managed: false,
      };
      const secondComponent: CustomComponentConfig = {
        type: 'agent',
        name: 'my-agent-v2',
        path: '.claude/agents/my-agent.md', // same path → triggers seen.set on second iteration
        managed: false,
      };
      const overrides: Partial<OmccConfig> = {
        customComponents: [firstComponent, secondComponent],
      };

      const merged = mergeConfig(defaults, overrides);

      // Only one entry should survive (later entry wins)
      expect(merged.customComponents).toHaveLength(1);
      expect(merged.customComponents?.[0].name).toBe('my-agent-v2');
    });

    it('should assign allFiles directly when targetDir is not provided (line 247)', () => {
      const defaults = getDefaultConfig();
      const overrides: Partial<OmccConfig> = {
        preserveFiles: ['some/file.txt', 'another/file.md'],
      };

      // No targetDir argument — skips validation and hits the else branch at line 247
      const merged = mergeConfig(defaults, overrides);

      expect(merged.preserveFiles).toContain('some/file.txt');
      expect(merged.preserveFiles).toContain('another/file.md');
    });
  });

  describe('updateConfig', () => {
    it('should update specific config values', async () => {
      // First save a config
      const initialConfig = getDefaultConfig();
      await saveConfig(tempDir, initialConfig);

      // Update it
      const updated = await updateConfig(tempDir, { version: '5.0.0' });

      expect(updated.version).toBe('5.0.0');

      // Verify file was updated
      const savedContent = await readFile(join(tempDir, '.omcustomrc.json'), 'utf-8');
      const savedConfig = JSON.parse(savedContent);
      expect(savedConfig.version).toBe('5.0.0');
    });
  });

  describe('getConfigValue', () => {
    it('should return specific config value', async () => {
      const config = getDefaultConfig();
      config.version = '1.5.0';
      await saveConfig(tempDir, config);

      const version = await getConfigValue(tempDir, 'version');

      expect(version).toBe('1.5.0');
    });
  });

  describe('setConfigValue', () => {
    it('should set specific config value', async () => {
      const config = getDefaultConfig();
      await saveConfig(tempDir, config);

      await setConfigValue(tempDir, 'language', 'ko');

      const savedContent = await readFile(join(tempDir, '.omcustomrc.json'), 'utf-8');
      const savedConfig = JSON.parse(savedContent);
      expect(savedConfig.language).toBe('ko');
    });
  });

  describe('configExists', () => {
    it('should return true when config exists', async () => {
      const config = getDefaultConfig();
      await saveConfig(tempDir, config);

      const exists = await configExists(tempDir);

      expect(exists).toBe(true);
    });

    it('should return false when config does not exist', async () => {
      const exists = await configExists(tempDir);

      expect(exists).toBe(false);
    });
  });

  describe('deleteConfig', () => {
    it('should delete config file', async () => {
      const config = getDefaultConfig();
      await saveConfig(tempDir, config);

      await deleteConfig(tempDir);

      const exists = await configExists(tempDir);
      expect(exists).toBe(false);
    });

    it('should not error when config does not exist', async () => {
      // Should not throw
      await deleteConfig(tempDir);

      const exists = await configExists(tempDir);
      expect(exists).toBe(false);
    });
  });

  describe('agent config management', () => {
    const testAgent: AgentConfig = {
      version: '1.0.0',
      source: 'local',
      lastUpdated: '2025-01-01T00:00:00Z',
      hasLocalModifications: false,
      enabled: true,
    };

    beforeEach(async () => {
      const config = getDefaultConfig();
      await saveConfig(tempDir, config);
    });

    describe('getAgentConfig', () => {
      it('should return agent config when exists', async () => {
        await setAgentConfig(tempDir, 'test-agent', testAgent);

        const agentConfig = await getAgentConfig(tempDir, 'test-agent');

        expect(agentConfig).toBeDefined();
        expect(agentConfig?.version).toBe('1.0.0');
        expect(agentConfig?.enabled).toBe(true);
      });

      it('should return undefined when agent does not exist', async () => {
        const agentConfig = await getAgentConfig(tempDir, 'nonexistent-agent');

        expect(agentConfig).toBeUndefined();
      });
    });

    describe('setAgentConfig', () => {
      it('should set agent config', async () => {
        await setAgentConfig(tempDir, 'new-agent', testAgent);

        const agentConfig = await getAgentConfig(tempDir, 'new-agent');
        expect(agentConfig).toEqual(testAgent);
      });

      it('should create agents object if undefined', async () => {
        // Create a config without agents property
        const configWithoutAgents: Partial<OmccConfig> = {
          configVersion: 1,
          version: '1.0.0',
          language: 'en',
        };
        await writeFile(join(tempDir, '.omcustomrc.json'), JSON.stringify(configWithoutAgents));

        // Now set an agent config - should create the agents object
        await setAgentConfig(tempDir, 'test-agent', testAgent);

        const agentConfig = await getAgentConfig(tempDir, 'test-agent');
        expect(agentConfig).toEqual(testAgent);
      });

      it('should update existing agent config', async () => {
        await setAgentConfig(tempDir, 'test-agent', testAgent);

        const updatedAgent: AgentConfig = {
          ...testAgent,
          version: '2.0.0',
          hasLocalModifications: true,
        };
        await setAgentConfig(tempDir, 'test-agent', updatedAgent);

        const agentConfig = await getAgentConfig(tempDir, 'test-agent');
        expect(agentConfig?.version).toBe('2.0.0');
        expect(agentConfig?.hasLocalModifications).toBe(true);
      });
    });

    describe('removeAgentConfig', () => {
      it('should remove agent config', async () => {
        await setAgentConfig(tempDir, 'test-agent', testAgent);
        await removeAgentConfig(tempDir, 'test-agent');

        const agentConfig = await getAgentConfig(tempDir, 'test-agent');
        expect(agentConfig).toBeUndefined();
      });

      it('should not error when agent does not exist', async () => {
        // Should not throw
        await removeAgentConfig(tempDir, 'nonexistent-agent');
      });
    });

    describe('getConfiguredAgents', () => {
      it('should return all configured agents', async () => {
        await setAgentConfig(tempDir, 'agent1', testAgent);
        await setAgentConfig(tempDir, 'agent2', { ...testAgent, version: '2.0.0' });

        const agents = await getConfiguredAgents(tempDir);

        expect(Object.keys(agents)).toHaveLength(2);
        expect(agents.agent1).toBeDefined();
        expect(agents.agent2).toBeDefined();
      });

      it('should return empty object when no agents configured', async () => {
        const agents = await getConfiguredAgents(tempDir);

        expect(agents).toEqual({});
      });

      it('should return empty object when agents property is undefined', async () => {
        // Create a config without agents property
        const configWithoutAgents: Partial<OmccConfig> = {
          configVersion: 1,
          version: '1.0.0',
          language: 'en',
        };
        await writeFile(join(tempDir, '.omcustomrc.json'), JSON.stringify(configWithoutAgents));

        const agents = await getConfiguredAgents(tempDir);

        expect(agents).toEqual({});
      });
    });
  });

  describe('validateConfig', () => {
    it('should return true for valid config', () => {
      const validConfig: OmccConfig = {
        configVersion: 1,
        version: '1.0.0',
        language: 'en',
        installedAt: '2025-01-01T00:00:00Z',
        lastUpdated: '2025-01-01T00:00:00Z',
        installedComponents: [],
      };

      expect(validateConfig(validConfig)).toBe(true);
    });

    it('should return true for config with language ko', () => {
      const validConfig: OmccConfig = {
        configVersion: 1,
        version: '1.0.0',
        language: 'ko',
        installedAt: '2025-01-01T00:00:00Z',
        lastUpdated: '2025-01-01T00:00:00Z',
        installedComponents: [],
      };

      expect(validateConfig(validConfig)).toBe(true);
    });

    it('should return false for null', () => {
      expect(validateConfig(null)).toBe(false);
    });

    it('should return false for non-object', () => {
      expect(validateConfig('string')).toBe(false);
      expect(validateConfig(123)).toBe(false);
      expect(validateConfig(undefined)).toBe(false);
    });

    it('should return false for missing configVersion', () => {
      const invalidConfig = {
        version: '1.0.0',
        language: 'en',
      };

      expect(validateConfig(invalidConfig)).toBe(false);
    });

    it('should return false for invalid configVersion type', () => {
      const invalidConfig = {
        configVersion: '1',
        version: '1.0.0',
        language: 'en',
      };

      expect(validateConfig(invalidConfig)).toBe(false);
    });

    it('should return false for missing version', () => {
      const invalidConfig = {
        configVersion: 1,
        language: 'en',
      };

      expect(validateConfig(invalidConfig)).toBe(false);
    });

    it('should return false for invalid language', () => {
      const invalidConfig = {
        configVersion: 1,
        version: '1.0.0',
        language: 'fr',
      };

      expect(validateConfig(invalidConfig)).toBe(false);
    });
  });
});
