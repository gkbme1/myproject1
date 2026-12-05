import { canPersonWork } from './rules';
import type { RuleContext } from './rulesEngine';
import { checkChanges, getRules, headcountLimits, isWork } from './rulesEngine';
import type { CellChange, DateStr, Person, ShiftType } from './types';
import { cellKey } from './types';

// 同日互换：手工把 A 的 2(1) 改成 4-1，而 4-1 当天已经排满（如每天 0~1 人），
// 就把当天上 4-1 的 B 改成 2(1)，两人互换，不会出现两个 4-1、2(1) 没人上。

export interface SameDaySwap {
  partner: Person;
  changes: CellChange[]; // 两处改动：A 改成新班，B 改成 A 原来的班
  warnings: string[];
}

const norm = (name: string) => name.replace(/\s+/g, '');

export function findSameDaySwap(ctx: RuleContext, person: Person, date: DateStr, target: ShiftType): SameDaySwap | null {
  const value = ctx.cells[cellKey(person.id, date)] ?? null;
  const current = value && 'shiftId' in value ? ctx.shiftsById.get(value.shiftId) ?? null : null;
  // 只有原来在上班才能互换（原来休息的，换了等于让对方休息）
  if (!current || !isWork(current) || current.id === target.id) return null;

  const max = headcountLimits(getRules(ctx.data))
    .filter((l) => norm(l.shift) === norm(target.name))
    .reduce((m, l) => Math.min(m, l.max), Infinity);
  if (!Number.isFinite(max)) return null;

  const shiftAt = (pid: string) => {
    const v = ctx.cells[cellKey(pid, date)];
    return v && 'shiftId' in v ? ctx.shiftsById.get(v.shiftId) ?? null : null;
  };
  const holders = ctx.people.filter((p) => p.id !== person.id && shiftAt(p.id)?.id === target.id);
  if (holders.length < max) return null; // 还没排满，直接改就行

  let best: SameDaySwap | null = null;
  for (const h of holders) {
    if (canPersonWork(h, current)) continue;
    const changes: CellChange[] = [
      { personId: person.id, date, from: value, to: { shiftId: target.id }, role: 'manual' },
      { personId: h.id, date, from: ctx.cells[cellKey(h.id, date)] ?? null, to: { shiftId: current.id }, role: 'manual' },
    ];
    const result = checkChanges(ctx, changes);
    if (result.hard.length > 0) continue;
    const warnings = result.soft.map((v) => (v.personId ? `${ctx.data.people.find((p) => p.id === v.personId)?.name ?? ''}：${v.message}` : v.message));
    if (!best || warnings.length < best.warnings.length) best = { partner: h, changes, warnings };
    if (warnings.length === 0) break;
  }
  return best;
}
