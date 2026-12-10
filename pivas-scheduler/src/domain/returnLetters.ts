import { canPersonWork } from './rules';
import type { RuleContext } from './rulesEngine';
import { applyChangesToCells, buildRuleContext } from './rulesEngine';
import { makeChangeSet } from './schedule';
import { sameDayChange } from './sameDaySwap';
import type { AppData, CellChange } from './types';
import { cellKey } from './types';

// 字母班还给药师：药师（级别4）当天是空白格，而当天的 B / C / D 这类药师班被别的级别（如级别2）上着，
// 就把这个班还给药师，原来上的人变成空白格，可以再接级别1~3 的调休。
// 生成下一轮时可以先做这一步，再处理调休申请。

export interface LetterMove {
  date: string;
  toPersonId: string; // 拿回字母班的药师
  fromPersonId: string; // 原来上这个班的人，改成空白格
  shiftId: string;
}

export function planReturnLetters(data: AppData, roundId: string = data.currentRoundId): { moves: LetterMove[]; changes: CellChange[] } {
  const base = buildRuleContext(data, undefined, roundId);
  let ctx: RuleContext = base;
  const moves: LetterMove[] = [];
  const changes: CellChange[] = [];
  const letters = data.shifts.filter((s) => s.category === 'pharmacist' && !s.deleted).sort((a, b) => a.order - b.order);

  for (const date of base.dates) {
    for (const p of base.people) {
      if (p.status === 'frozen') continue;
      if ((ctx.cells[cellKey(p.id, date)] ?? null) !== null) continue; // 只处理空白格
      for (const s of letters) {
        if (canPersonWork(p, s)) continue;
        const r = sameDayChange(ctx, p, date, s);
        if (r.kind !== 'swap' || r.swap.mode !== 'takeover' || r.swap.partner.levelId === p.levelId) continue;
        moves.push({ date, toPersonId: p.id, fromPersonId: r.swap.partner.id, shiftId: s.id });
        changes.push(...r.swap.changes);
        ctx = { ...ctx, cells: applyChangesToCells(ctx.cells, r.swap.changes) };
        break;
      }
    }
  }
  return { moves, changes };
}

// 把还字母班的改动记成一条修改（没有可还的就原样返回）
export function applyReturnLetters(data: AppData, roundId: string = data.currentRoundId): { data: AppData; count: number } {
  const { moves, changes } = planReturnLetters(data, roundId);
  if (moves.length === 0) return { data, count: 0 };
  const cs = makeChangeSet(roundId, 'manual', `字母班还给药师：${moves.length} 个班`, changes, { operator: data.settings?.operator });
  return { data: { ...data, changes: [...data.changes, cs] }, count: moves.length };
}
