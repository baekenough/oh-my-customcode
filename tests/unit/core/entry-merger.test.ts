import { describe, expect, it } from 'bun:test';
import {
  mergeEntryDoc,
  parseEntryDoc,
  wrapInManagedMarkers,
} from '../../../src/core/entry-merger.js';
import { getEntryTemplateName } from '../../../src/core/layout.js';
import { resolveTemplatePath } from '../../../src/utils/fs.js';

describe('entry-merger', () => {
  describe('parseEntryDoc', () => {
    const START = '<!-- omcustom:start -->';
    const END = '<!-- omcustom:end -->';
    const doc = (...lines: string[]): string => lines.join('\n');

    it.each([
      ['nothing', ''],
      ['text only', doc('My text', 'No markers here')],
      ['a marker inside of a line', doc(`Use \`${START}\` in your docs`, `x ${END}`)],
      ['markers in a block of backticks', doc('a', '```markdown', START, 'x', END, '```', 'b')],
      ['markers in a block of tildes', doc('a', '~~~', START, 'x', END, '~~~', 'b')],
      ['one marker in each of two blocks', doc('```', START, '```', 'b', '```', END, '```')],
      ['three backticks in a block of four', doc('````', '```', START, '```', END, '````')],
      ['backticks in a block of tildes', doc('~~~', '```', START, '~~~', 'text')],
      ['a fence with text behind it, which closes nothing', doc('```', '```js', START, END, '```')],
      ['a fence with three spaces', doc('   ```', START, END, '   ```')],
      ['markers with four spaces', doc('text', '', `    ${START}`, 'x', `    ${END}`)],
      ['markers with a tab', doc('text', '', `\t${START}`, 'x', ` \t${END}`)],
      ['an open block without a marker behind it', doc('text', '```', 'x')],
    ])('no marker: %s', (_name, content) => {
      expect(parseEntryDoc(content)).toEqual({ kind: 'unmarked' });
    });

    it.each([
      ['alone', '', 'ours\n', ''],
      ['between text of the user', 'mine\n', 'ours\n', '\nmine too\n'],
      ['empty', 'mine\n', '', '\n'],
      ['with a block in it', 'mine\n', `a\n\`\`\`\n${START}\n\`\`\`\nb\n`, '\n'],
      ['behind a block with markers', `\`\`\`\n${START}\n${END}\n\`\`\`\n`, 'ours\n', '\n'],
      ['behind an indented fence, which opens nothing', 'text\n\n    ```\n', 'ours\n', '\n'],
      ['before an open block', '', 'ours\n', '\n```\nmine\n'],
      ['with Windows line endings', 'mine\r\n', 'ours\r\n', '\r\nmine too\r\n'],
    ])('one region: %s', (_name, before, managed, after) => {
      const eol = before.includes('\r') ? '\r\n' : '\n';
      const content = `${before}${START}${eol}${managed}${END}${after}`;
      expect(parseEntryDoc(content)).toEqual({
        kind: 'region',
        before: `${before}${START}${eol}`,
        managed,
        after: `${END}${after}`,
      });
    });

    it('takes markers with a BOM, up to three spaces and spaces behind them', () => {
      const content = `\uFEFF${START}\nours\n   ${END}   `;
      expect(parseEntryDoc(content)).toMatchObject({ kind: 'region', managed: 'ours\n' });
    });

    it.each([
      ['two regions', doc(START, 'a', END, 'mine', START, 'b', END), [1, 3, 5, 7]],
      ['a lone start', doc('mine', START, 'text'), [2]],
      ['a lone end', doc('mine', END, 'text'), [2]],
      ['the end first', doc(END, 'text', START), [1, 3]],
      ['two starts', doc(START, START, END), [1, 2, 3]],
      ['an end in a block that never ends', doc(START, 'a', '```', 'b', END, 'mine'), [1, 5]],
      ['both in a block that never ends', doc('```js', START, 'a', END), [2, 4]],
      ['a second start behind an open block', doc(START, 'a', END, '~~~', START), [1, 3, 5]],
      [
        'an end behind a fence that is too short to close',
        doc('mine', START, '````', '```', END),
        [2, 5],
      ],
    ])('nothing that is clear: %s', (_name, content, lines) => {
      expect(parseEntryDoc(content)).toEqual({ kind: 'unclear', lines });
      for (const text of [content, content.replaceAll('\n', '\r\n')]) {
        expect(mergeEntryDoc(text, 'NEW')).toEqual({
          content: text,
          warnings: [],
          unclearLines: lines,
        });
      }
    });

    it('finds the region of the shipped documents, whatever code is in them', async () => {
      for (const language of ['en', 'ko'] as const) {
        const shipped = await Bun.file(resolveTemplatePath(getEntryTemplateName(language))).text();
        const mine = `# Mine\n${wrapInManagedMarkers(shipped)}\n\n## Notes\n`;
        expect(parseEntryDoc(mine)).toMatchObject({ kind: 'region', managed: `${shipped}\n` });
        expect(mergeEntryDoc(mine, shipped).content).toBe(mine);
      }
    });
  });

  describe('mergeEntryDoc', () => {
    it('should wrap template when no markers exist in existing content', () => {
      const existingContent = 'Custom user content';
      const templateContent = 'Template content';

      const result = mergeEntryDoc(existingContent, templateContent);

      expect(result.content).toBe(`<!-- omcustom:start -->
Template content
<!-- omcustom:end -->

Custom user content`);
      expect(result.warnings.length).toBe(1);
      expect(result.warnings[0]).toContain('No managed sections found');
      expect(result.warnings[0]).toContain('preserved below');
    });

    it('should only wrap template when existing content is empty', () => {
      const existingContent = '';
      const templateContent = 'Template content';

      const result = mergeEntryDoc(existingContent, templateContent);

      expect(result.content).toBe(`<!-- omcustom:start -->
Template content
<!-- omcustom:end -->`);
      expect(result.warnings.length).toBe(1);
      expect(result.warnings[0]).toContain('wrapping template entirely');
    });

    const CODE = '    <!-- omcustom:start -->\n    MINE\n    <!-- omcustom:end -->\n';
    it.each([
      ['code with markers at the start', CODE],
      ['the same with CRLF', CODE.replaceAll('\n', '\r\n')],
      ['a tab at the start', '\tcode\n\n\n'],
      ['blank lines around it', '\n \n# Mine\n\n  \n'],
      ['a BOM', '\uFEFF# Mine\r\n'],
      ['no line end', '# Mine  '],
      ['a BOM and white space alone', '\uFEFF  \t\r\n\r\n'],
      ['white space alone', '\n'],
    ])('takes over every byte of the existing text: %s', (_name, existing) => {
      const first = mergeEntryDoc(existing, '# Template');
      expect(first.content).toEndWith(existing);
      expect(first.content).toBe(`${wrapInManagedMarkers('# Template')}\n\n${existing}`);
      expect(mergeEntryDoc(first.content, '# Template')).toEqual({
        content: first.content,
        warnings: [],
      });
    });

    it('should preserve multiline project content when no markers exist', () => {
      const existingContent = `# My Project

This is a project-specific README.
It has multiple lines of important content.

## Setup
Run \`npm install\` to get started.`;
      const templateContent = 'Template content';

      const result = mergeEntryDoc(existingContent, templateContent);

      expect(result.content).toBe(`<!-- omcustom:start -->
Template content
<!-- omcustom:end -->

# My Project

This is a project-specific README.
It has multiple lines of important content.

## Setup
Run \`npm install\` to get started.`);
      expect(result.warnings.length).toBe(1);
      expect(result.warnings[0]).toContain('preserved below');
    });

    describe('marker-less existing content (#1991)', () => {
      const templateContent = '# AI Agent System\n\nTemplate body\n\n## Rules\nTemplate rules';

      it('warns about duplication and how to clean up when the template H1 is already present', () => {
        const existingContent =
          '# AI Agent System\n\nOld template body\n\n## Project Notes\nKeep this note';

        const result = mergeEntryDoc(existingContent, templateContent);

        // Nothing of the existing file is lost: it is kept verbatim below the managed block
        expect(result.content).toBe(
          `${wrapInManagedMarkers(templateContent)}\n\n${existingContent.trim()}`
        );
        expect(result.warnings.length).toBe(1);
        const [warning] = result.warnings;
        expect(warning).toContain('No managed sections found');
        expect(warning).toContain('preserved below');
        expect(warning).toContain('"# AI Agent System"');
        expect(warning).toContain('appears to be duplicated');
        expect(warning).toContain('<!-- omcustom:start -->');
        expect(warning).toContain('<!-- omcustom:end -->');
        expect(warning).toContain('keep only project-specific sections outside it');
      });

      it('matches the H1 with trailing whitespace on the existing line', () => {
        const result = mergeEntryDoc('# AI Agent System   \nOld body', templateContent);

        expect(result.warnings[0]).toContain('appears to be duplicated');
      });

      it('matches the H1 after a leading BOM and when indented by 1-3 spaces', () => {
        for (const existing of ['\uFEFF# AI Agent System\nOld body', '   # AI Agent System\nOld']) {
          const result = mergeEntryDoc(existing, templateContent);

          expect(result.warnings[0]).toContain('"# AI Agent System"');
          expect(result.warnings[0]).toContain('appears to be duplicated');
        }
      });

      it('does not match an H1 indented by 4 spaces or a tab (an indented code line)', () => {
        for (const existing of ['    # AI Agent System\nOld', '\t# AI Agent System\nOld']) {
          const result = mergeEntryDoc(existing, templateContent);

          expect(result.warnings[0]).not.toContain('appears to be duplicated');
        }
      });

      it('does not let a fence marker indented by 4+ spaces hide a later H1', () => {
        const result = mergeEntryDoc('intro\n\n    ```\n# AI Agent System\nold', templateContent);

        expect(result.warnings[0]).toContain('appears to be duplicated');
      });

      it('still treats a fence indented by up to 3 spaces as a fence', () => {
        const result = mergeEntryDoc('intro\n   ```\n# AI Agent System\n   ```\n', templateContent);

        expect(result.warnings[0]).not.toContain('appears to be duplicated');
      });

      it('warns on every update when a custom section still holds the template H1 (managed markers present)', () => {
        const fence = '```';
        const existing = `${wrapInManagedMarkers('old template')}\n\n# AI Agent System\nold copy\n${fence}md\n# ignored\n${fence}\n`;

        const result = mergeEntryDoc(existing, templateContent);

        expect(result.content.startsWith(wrapInManagedMarkers(templateContent))).toBe(true);
        expect(result.content).toContain('# AI Agent System\nold copy');
        expect(result.warnings).toEqual([
          `The preserved content contains the template heading "# AI Agent System", so the template appears to be duplicated. To clean up, keep the <!-- omcustom:start --> ... <!-- omcustom:end --> block and keep only project-specific sections outside it.`,
        ]);
        expect(mergeEntryDoc(result.content, templateContent).warnings).toEqual(result.warnings);
      });

      it('does not warn when the custom sections next to managed markers hold no template H1', () => {
        const fence = '```';
        // The managed block itself holds the H1: only custom sections count
        const existing = `# My Project\n\n${wrapInManagedMarkers('# AI Agent System\nold')}\n\n## Notes\n${fence}md\n# AI Agent System\n${fence}\n`;

        expect(mergeEntryDoc(existing, templateContent).warnings).toEqual([]);
      });

      it('gives one duplication warning when several custom sections hold the template H1', () => {
        const existing = `# AI Agent System\nabove\n${wrapInManagedMarkers('old')}\n# AI Agent System\nbelow`;

        const warnings = mergeEntryDoc(existing, templateContent).warnings;

        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain('appears to be duplicated');
      });

      it('keeps the plain preserve-below warning when the template H1 is not present', () => {
        const existingContent = '# My Project\n\nProject notes only';

        const result = mergeEntryDoc(existingContent, templateContent);

        expect(result.content).toBe(
          `${wrapInManagedMarkers(templateContent)}\n\n${existingContent}`
        );
        expect(result.warnings).toEqual([
          'No managed sections found in existing content. Template inserted as managed section, existing content preserved below.',
        ]);
      });

      it('does not treat a template H1 that only appears inside an existing code block as duplication', () => {
        const existingContent = '# My Project\n\n```md\n# AI Agent System\n```\n';

        const result = mergeEntryDoc(existingContent, templateContent);

        expect(result.warnings[0]).not.toContain('appears to be duplicated');
      });

      it('ignores "#" lines inside template code blocks when finding the template H1', () => {
        const fencedTemplate = '```bash\n# install\n```\n\n# Real Title\nBody';

        const onlyFencedLine = mergeEntryDoc('# install\nnotes', fencedTemplate);
        const realTitle = mergeEntryDoc('# Real Title\nold body', fencedTemplate);

        expect(onlyFencedLine.warnings[0]).not.toContain('appears to be duplicated');
        expect(realTitle.warnings[0]).toContain('"# Real Title"');
      });

      it('keeps the plain warning when the template has no H1 at all', () => {
        const result = mergeEntryDoc('## Template body', '## Template body\nmore');

        expect(result.warnings[0]).not.toContain('appears to be duplicated');
      });
    });

    it('should replace managed section with new template', () => {
      const existingContent = `<!-- omcustom:start -->
Old template content
<!-- omcustom:end -->`;
      const templateContent = 'New template content';

      const result = mergeEntryDoc(existingContent, templateContent);

      expect(result.content).toBe(`<!-- omcustom:start -->
New template content
<!-- omcustom:end -->`);
      expect(result.warnings.length).toBe(0);
    });

    it('should preserve custom sections around managed section', () => {
      const existingContent = `Custom intro
<!-- omcustom:start -->
Old template
<!-- omcustom:end -->
Custom outro`;
      const templateContent = 'New template';

      const result = mergeEntryDoc(existingContent, templateContent);

      expect(result.content).toBe(`Custom intro
<!-- omcustom:start -->
New template
<!-- omcustom:end -->
Custom outro`);
      expect(result.warnings.length).toBe(0);
    });

    it('should handle multiple custom sections', () => {
      const existingContent = `First custom
<!-- omcustom:start -->
Template
<!-- omcustom:end -->
Second custom
Third custom`;
      const templateContent = 'New template';

      const result = mergeEntryDoc(existingContent, templateContent);

      expect(result.content).toBe(`First custom
<!-- omcustom:start -->
New template
<!-- omcustom:end -->
Second custom
Third custom`);
    });

    it('changes only the text between the markers, byte for byte', () => {
      const before = '\uFEFF# Mine\r\n  \r\n  <!-- omcustom:start -->  \r\n';
      const after = '\t \n   <!-- omcustom:end -->\r\nmine  \r\n\r\n';
      const result = mergeEntryDoc(`${before}old\r\n${after.slice(3)}`, 'new\nlines');

      expect(result).toEqual({ content: `${before}new\nlines\n${after.slice(3)}`, warnings: [] });
      expect(mergeEntryDoc(result.content, 'new\nlines').content).toBe(result.content);
    });

    it('should handle empty template content', () => {
      const existingContent = `<!-- omcustom:start -->
Old content
<!-- omcustom:end -->`;
      const templateContent = '';

      const result = mergeEntryDoc(existingContent, templateContent);

      expect(result.content).toBe(`<!-- omcustom:start -->

<!-- omcustom:end -->`);
      expect(result.warnings.length).toBe(0);
    });

    it('should handle multiline template content', () => {
      const existingContent = `Custom intro
<!-- omcustom:start -->
Old
<!-- omcustom:end -->`;
      const templateContent = `Line 1
Line 2
Line 3`;

      const result = mergeEntryDoc(existingContent, templateContent);

      expect(result.content).toBe(`Custom intro
<!-- omcustom:start -->
Line 1
Line 2
Line 3
<!-- omcustom:end -->`);
    });
  });

  describe('wrapInManagedMarkers', () => {
    it('should wrap content with start and end markers', () => {
      const content = 'Template content';
      const result = wrapInManagedMarkers(content);

      expect(result).toBe(`<!-- omcustom:start -->
Template content
<!-- omcustom:end -->`);
    });

    it('should handle multiline content', () => {
      const content = `Line 1
Line 2
Line 3`;
      const result = wrapInManagedMarkers(content);

      expect(result).toBe(`<!-- omcustom:start -->
Line 1
Line 2
Line 3
<!-- omcustom:end -->`);
    });

    it('should handle empty content', () => {
      const content = '';
      const result = wrapInManagedMarkers(content);

      expect(result).toBe(`<!-- omcustom:start -->

<!-- omcustom:end -->`);
    });

    it('should handle content with special characters', () => {
      const content = 'Content with <tags> and "quotes"';
      const result = wrapInManagedMarkers(content);

      expect(result).toBe(`<!-- omcustom:start -->
Content with <tags> and "quotes"
<!-- omcustom:end -->`);
    });
  });
});
