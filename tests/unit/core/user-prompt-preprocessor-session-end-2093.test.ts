/**
 * #2093: the session-end hint of user-prompt-preprocessor.sh fires only when the message as a
 * whole is an end intent. Questions and sentences about another subject stay silent, and so does
 * everything the allow-list does not name.
 */

import { describe, expect, it } from 'bun:test';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const SCRIPT = join(
  resolve(import.meta.dir, '../../../templates/.claude/hooks/scripts'),
  'user-prompt-preprocessor.sh'
);
const SIGNAL = 'Session-end signal detected';

function run(prompt: string, env: Record<string, string> = {}): Promise<[string, number]> {
  return new Promise((done) => {
    const child = spawn('bash', [SCRIPT], { cwd: tmpdir(), env: { ...process.env, ...env } });
    let stdout = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (c: string) => {
      stdout += c;
    });
    child.on('close', (code) => done([stdout, code ?? -1]));
    child.stdin.write(JSON.stringify({ prompt, hook_event_name: 'UserPromptSubmit' }));
    child.stdin.end();
  });
}

const MUST_FIRE: readonly string[] = [
  // Required by #2093 / R011
  '끝',
  '종료',
  '마무리',
  '마무리하자',
  '세션 종료',
  'done',
  'wrap up',
  'end session',
  // Punctuation, spacing and case
  '끝!',
  '끝.',
  '끝~',
  '  끝  ',
  '끝\n',
  '끝…',
  'Done.',
  'DONE',
  'Wrap up!',
  'End Session',
  // Endings and the session object
  '마무리 하자',
  '마무리해',
  '마무리해줘',
  '마무리해 주세요',
  '마무리합시다',
  '마무리하겠습니다',
  '종료해줘',
  '종료합니다',
  '끝내자',
  '끝낼게요',
  '세션 끝',
  '세션종료',
  '세션 종료해줘',
  '세션 마무리해주세요',
  '세션을 종료합니다',
  // Fillers
  '이제 마무리하자',
  '그럼 종료',
  '자, 끝',
  '오늘은 끝',
  '오늘 여기까지 마무리하자',
  '마무리해줘. 수고했어',
  '수고했어, 끝',
  // English variants
  "let's wrap up",
  'let’s wrap up',
  'wrap it up',
  'please wrap up',
  'wrap up please',
  'wrap up for today',
  'wrap up the session',
  'end the session',
  'done for today',
  "we're done for today",
  "i'm done for now",
  'ok, done',
  'thanks, wrap up',
  // Requests that name the session: filler + 세션 + end verb + polite or request ending
  '세션 끝내줘',
  '이제 세션 종료 부탁해',
  '세션 마무리해줘',
  '세션을 끝내 주세요',
  '세션 끝내자',
  '세션 끝내',
  '세션 끝내 줄래',
  '세션 끝내겠습니다',
  '세션 이만 마무리해주세요',
  '세션 종료 부탁드립니다',
  '세션 마무리 부탁해요',
  '세션 끝 부탁해',
  '이제 세션도 마무리하자',
  '그럼 세션 종료해 줄래',
  '수고했어, 세션 종료해 줘',
  '마무리 부탁해',
  // The day's end, named with 오늘
  '오늘은 여기까지 하자',
  '오늘은 여기까지',
  '오늘 여기까지 하겠습니다',
  '오늘은 여기까지만 할게',
  '자, 오늘은 여기까지 하자. 수고했어',
];

const MUST_NOT_FIRE: readonly string[] = [
  // Required by #2093
  'codex-fix-05는 끝났냐',
  '끝났냐',
  '끝났어?',
  '끝났나요',
  '언제 끝나냐',
  'is it done?',
  '테스트 끝나면 알려줘',
  '프로세스 종료 코드 확인해줘',
  'mark the task done',
  // Questions
  '끝?',
  '종료？',
  'done?',
  'wrap up?',
  '마무리할까',
  '마무리해도 될까',
  '세션 종료해야 해?',
  'is it done',
  'are we done',
  // Reports and ambiguous forms
  '끝났어',
  '끝났습니다',
  '끝내줘',
  '끝이야',
  "it's done",
  'not done',
  'all done',
  "i'm done",
  // Another subject
  '서버 종료해줘',
  '컨테이너 종료해',
  '작업 마무리해줘',
  '이 버그 고치고 마무리하자',
  '끝\n그리고 테스트 돌려줘',
  'done.txt 확인해줘',
  '끝자리 확인',
  '세션 종료 조건 설명해줘',
  'end session hook 고쳐줘',
  'wrap up this function in a try block',
  'done 처리해',
  // Negations
  '아직 안 끝',
  '끝내지 마',
  '마무리하지 마',
  "don't wrap up yet",
  // Session or "여기까지" words about something else
  '세션 종료 훅 고쳐줘',
  '세션 종료되면 알려줘',
  '세션 끝났냐',
  '세션 종료 조건이 뭐야',
  '이 함수는 여기까지 하자',
  '작업 끝내줘',
  '세션 종료해야 해',
  '세션 끝내줘?',
  '세션 끝내지 마',
  '세션 끝내주네',
  '세션 종료 부탁한 적 없어',
  '세션 종료 버튼 부탁해',
  '다음 세션에서 종료해줘',
  'tmux 세션 종료해줘',
  '서버 종료 부탁해',
  '여기까지 하자',
  '오늘은 여기까지 구현해줘',
  '오늘은 여기까지 읽었어',
  // Longer than the length cap, although every word is on the allow-list
  `${'좋아 '.repeat(120)}끝`,
];

describe('user-prompt-preprocessor.sh — session-end allow-list (#2093)', () => {
  for (const prompt of MUST_FIRE) {
    it.concurrent(`fires for ${JSON.stringify(prompt)}`, async () => {
      const [stdout, code] = await run(prompt);
      expect(code).toBe(0);
      expect(stdout).toContain(SIGNAL);
    });
  }

  for (const prompt of MUST_NOT_FIRE) {
    it.concurrent(`stays silent for ${JSON.stringify(prompt.slice(0, 40))}`, async () => {
      const [stdout, code] = await run(prompt);
      expect(code).toBe(0);
      expect(stdout).not.toContain(SIGNAL);
    });
  }

  // macOS grep -E segfaulted on roughly one run in twenty with the composed Korean pattern, which
  // read as "no signal". One run cannot show that; sixty can.
  it('signals on every one of 60 runs of the same prompt', async () => {
    const results = await Promise.all(Array.from({ length: 60 }, () => run('세션 종료')));
    expect(results.filter(([stdout]) => !stdout.includes(SIGNAL))).toHaveLength(0);
  });

  for (const locale of ['C', 'en_US.UTF-8']) {
    it(`classifies Korean the same way with LC_ALL=${locale}`, async () => {
      const [end] = await run('세션 마무리해 주세요', { LC_ALL: locale });
      const [question] = await run('마무리했냐', { LC_ALL: locale });
      expect(end).toContain(SIGNAL);
      expect(question).not.toContain(SIGNAL);
    });
  }
});
