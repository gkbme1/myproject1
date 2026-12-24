import { findLeavePlans } from './plans';
import type { LeavePlan } from './plans';
import { applyChangesToCells, buildRuleContext, isWork } from './rulesEngine';
import type { AppData, CellChange, CellValue, DateStr, PersonId, ShiftId } from './types';
import { cellKey } from './types';

// 请长假（冻结人员）：排班表里隐藏这个人，他本轮剩下的班自动分给别人。
// 优先给当天调休 / 补休 / 补五一这类的人（和空白格）；没人能接时，按设置可以动当天“休”的人，
// 动了休的天标出来提醒人工确认；还是没人能接的，列出来让人工调整。

export const LONG_LEAVE_TEXT = '长假';

export type LongLeaveStatus = 'auto' | 'rest' | 'none';

export interface LongLeaveDay {
  date: DateStr;
  shiftId: ShiftId; // 这个人当天原来的班
  status: LongLeaveStatus; // auto=分给调休 / 空白格的人；rest=动了“休”；none=没人能接
  plan: LeavePlan | null;
  reason: string; // 没人能接的原因
  options: LeavePlan[]; // 当天所有可选的分法，人工可以换一个
}

export interface LongLeaveResult {
  days: LongLeaveDay[];
  changes: CellChange[]; // 所有能安排的天合在一起的改动
}

export function planLongLeave(data: AppData, personId: PersonId, fromDate: DateStr, allowRest: boolean, picks: Record<DateStr, number> = {}): LongLeaveResult {
  const base = buildRuleContext(data);
  let cells = base.cells;
  const changes: CellChange[] = [];
  const days: LongLeaveDay[] = [];

  base.dates.forEach((date, dayIndex) => {
    if (date < fromDate) return;
    const v = cells[cellKey(personId, date)];
    const shift = v && 'shiftId' in v ? base.shiftsById.get(v.shiftId) ?? null : null;
    if (!shift || !isWork(shift)) return;

    const ctx = { ...base, cells };
    const search = (rest: boolean) =>
      findLeavePlans({ ctx, requesterId: personId, dayIndex, leaveShiftId: '', allowRest: rest, requesterTo: { custom: LONG_LEAVE_TEXT } });
    let result = search(false);
    // 先只找调休 / 补休 / 空白格的人；找不到再考虑动“休”
    let options = result.plans.filter((p) => !p.usesRest);
    if (options.length === 0 && allowRest) {
      if (result.plans.length === 0) result = search(true);
      options = result.plans;
    }
    const plan = options[picks[date] ?? 0] ?? options[0] ?? null;
    if (!plan) {
      const why = result.excluded.slice(0, 2).map((e) => e.reason).join('；');
      days.push({ date, shiftId: shift.id, status: 'none', plan: null, options, reason: why || '当天没有调休、补休或空白格的人能接这个班' });
      return;
    }
    days.push({ date, shiftId: shift.id, status: plan.usesRest ? 'rest' : 'auto', plan, options, reason: '' });
    changes.push(...plan.changes);
    cells = applyChangesToCells(cells, plan.changes);
  });

  return { days, changes };
}

// 冻结人员本轮从某天起还有几个班没分出去（排班表顶部提示用）
export function pendingLongLeaveShifts(data: AppData, personId: PersonId, cells: Record<string, CellValue>, dates: DateStr[]): number {
  const shiftsById = new Map(data.shifts.map((s) => [s.id, s]));
  return dates.filter((d) => {
    const v = cells[cellKey(personId, d)];
    return isWork(v && 'shiftId' in v ? shiftsById.get(v.shiftId) ?? null : null);
  }).length;
}
