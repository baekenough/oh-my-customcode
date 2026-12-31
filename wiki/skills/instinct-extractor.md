---
title: instinct-extractor
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/instinct-extractor/SKILL.md
related:
  - [[skill-extractor]]
---

# instinct-extractor

Moved in v2.0.52 to `/skill-extractor --days 14`.

## Overview

The old command `/instinct-extractor` holds only a notice: it tells the user the new name and what to type with the same arguments, does not start the successor, and names any agent file that still lists the old name in `skills:`. The five notices go in a later release.

## Where the function is now

Mining recurring failure patterns across sessions is the `--days N` mode of [[skill-extractor]] (procedure in its `cross-session.md`).

## Key Details

- **Scope**: package
- **User-invocable**: yes
- **Effort**: not specified

## Relationships

- **Successor**: [[skill-extractor]]
- **See also**: [skill reference](../../docs/reference/skills.md) (names that changed in v2.0.52)

## Sources

- `.claude/skills/instinct-extractor/SKILL.md`
- Content-drift resync 2026-12-22 (v2.0.43): transcript 검색 대상을 실제 파일 배치(`<slug>/<uuid>.jsonl`)로 고치고 검색 범위 설명을 추가했습니다.
- Content-drift resync 2026-12-31 (v2.0.51, SKILL 0.2.0): 원본의 연계 표에서 제거된 `feedback-collector` 행이 빠졌습니다. 이 페이지에는 그 내용이 없어 본문 변경은 없습니다.
- Content-drift resync 2026-12-31 (v2.0.52): 호출 전용으로 정정하고, 실제 transcript 레코드에서 추출하는 방식으로 바꿨습니다.
- Content-drift resync 2026-12-31 (v2.0.52, after review): 목록은 원문 없이 만들고, 레코드는 가리는 명령으로만 읽습니다.
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): replaced by a moved-name notice.
