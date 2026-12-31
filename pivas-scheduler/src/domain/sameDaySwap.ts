import { isFixedCell } from './cellLock';
import { canPersonWork } from './rules';
import type { RuleContext } from './rulesEngine';
import { checkChanges, getRules, headcountLimits, isWork, limitOn, listed, ruleNamer } from './rulesEngine';
import type { CellChange, DateStr, Person, ShiftType } from './types';
import { cellKey } from './types';

// 同日换班：手工给某人选一个班，而这个班当天已经排满（如 4-1、B 每天 1 人）时，不是简单再加一个，而是：
// - 这个人原来在上班（如 2(1)）：和当天上这个班的人互换，对方改成 2(1)        —— 互换
// - 这个人原来是空白格：把对方的班拿过来，对方变成空白格（可以再接别的班）    —— 接过来
//   例：代安然空白格选 B，方海利（级别2）的 B 还给代安然，方海利变空白格
// - 原来是休、调休等：不能互换，只能“仍要排”

export interface SameDaySwap {
  mode: 'swap' | 'takeover';
  partner: Person;
  changes: CellChange[]; // 两处改动：这个人改成新班；对方改成这个人原来的班（或空白格）
  warnings: string[];
}

export type SameDayResult =
  | { kind: 'free' } // 当天还没排满，直接改
  | { kind: 'swap'; swap: SameDaySwap }
  | { kind: 'blocked'; reason: string }; // 已排满，又没法换

const norm = (name: string) => name.replace(/\s+/g, '');

// 这个班当天最多几个人（每天人数规则里最严的那条，周末按周末的范围）；没有人数规则时为 Infinity
export function dailyMax(ctx: RuleContext, shift: ShiftType, date: DateStr): number {
  const rules = getRules(ctx.data);
  const namer = ruleNamer(rules);
  return headcountLimits(rules)
    .filter((l) => listed([norm(l.shift)], shift, namer))
    .reduce((m, l) => Math.min(m, limitOn(l, date).max), Infinity);
}

export function holdersOn(ctx: RuleContext, date: DateStr, shift: ShiftType, exceptId?: string): Person[] {
  // Z菌、Z破 视为 Z：当天有人上 Z破，就算 Z 已经有人
  const namer = ruleNamer(getRules(ctx.data));
  return ctx.people.filter((p) => {
    if (p.id === exceptId || ctx.onLeave.has(cellKey(p.id, date))) return false;
    const v = ctx.cells[cellKey(p.id, date)];
    const s = v && 'shiftId' in v ? ctx.shiftsById.get(v.shiftId) : null;
    return !!s && namer(s) === namer(shift);
  });
}

export function sameDayChange(ctx: RuleContext, person: Person, date: DateStr, target: ShiftType): SameDayResult {
  const value = ctx.cells[cellKey(person.id, date)] ?? null;
  const current = value && 'shiftId' in value ? ctx.shiftsById.get(value.shiftId) ?? null : null;
  if (current?.id === target.id) return { kind: 'free' };

  const max = dailyMax(ctx, target, date);
  const holders = holdersOn(ctx, date, target, person.id);
  if (!Number.isFinite(max) || holders.length < max) return { kind: 'free' };

  const names = holders.map((h) => h.name).join('、');
  const mode: SameDaySwap['mode'] | null = value === null ? 'takeover' : current && isWork(current) ? 'swap' : null;
  if (!mode) {
    const what = value && 'custom' in value ? value.custom : current?.name ?? '';
    return { kind: 'blocked', reason: `当天 ${target.name} 已有 ${names}；${person.name} 当天是“${what}”，没法和他互换` };
  }

  // 优先从别的级别那里拿回来（如药师的空白格拿回级别2 上的 B），再看同级别的人
  const ordered = [...holders].sort((a, b) => Number(a.levelId === person.levelId) - Number(b.levelId === person.levelId));
  let best: SameDaySwap | null = null;
  let firstProblem = '';
  for (const h of ordered) {
    // 禁调班次排好后不能被别人换走
    if (isFixedCell(ctx, h.id, date)) {
      firstProblem ||= `${h.name} 的 ${target.name} 是禁调班次，要换先删除他的班次`;
      continue;
    }
    if (mode === 'swap' && current) {
      const why = canPersonWork(h, current);
      if (why) {
        firstProblem ||= `${h.name} 不能上 ${current.name}（${why}）`;
        continue;
      }
    }
    const changes: CellChange[] = [
      { personId: person.id, date, from: value, to: { shiftId: target.id }, role: 'manual' },
      { personId: h.id, date, from: ctx.cells[cellKey(h.id, date)] ?? null, to: mode === 'swap' ? { shiftId: current!.id } : null, role: 'manual' },
    ];
    const result = checkChanges(ctx, changes);
    if (result.hard.length > 0) {
      const v = result.hard[0];
      const who = v.personId ? `${ctx.data.people.find((p) => p.id === v.personId)?.name ?? ''}：` : '';
      firstProblem ||= `和 ${h.name} 互换会违反规则（${who}${v.message}）`;
      continue;
    }
    const warnings = result.soft.map((v) => (v.personId ? `${ctx.data.people.find((p) => p.id === v.personId)?.name ?? ''}：${v.message}` : v.message));
    if (!best || warnings.length < best.warnings.length) best = { mode, partner: h, changes, warnings };
    if (warnings.length === 0) break;
  }
  if (best) return { kind: 'swap', swap: best };
  return { kind: 'blocked', reason: `当天 ${target.name} 已有 ${names}，没法互换：${firstProblem}` };
}

// 兼容旧调用：能换就返回换法，否则 null
export function findSameDaySwap(ctx: RuleContext, person: Person, date: DateStr, target: ShiftType): SameDaySwap | null {
  const r = sameDayChange(ctx, person, date, target);
  return r.kind === 'swap' ? r.swap : null;
}
