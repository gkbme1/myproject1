import { leaveBlockedReason } from './rules';
import type { RuleContext } from './rulesEngine';
import { checkLeaveRules, isWork, noLeaveShiftNames } from './rulesEngine';
import type { LeaveRuleCheck } from './rulesEngine';
import type { DateStr, PersonId, ShiftType } from './types';
import { cellKey } from './types';

// 哪些格子不能动：
// - 禁调班次（3-4~3-7、夜1、夜2、帮夜…）排好以后不能调休、不能换班，只能先删除班次来解锁；
//   但被动接到的（长假分配、别人调休时顶上的）不受这个限制，可以换班，也可以申请调休
// - 主动申请过调休的人：当天不能再申请、不能再选休，也不参与别人的调休方案；被动接班的人不限制

const norm = (name: string) => name.replace(/\s+/g, '');

const shiftAt = (ctx: RuleContext, personId: PersonId, date: DateStr): ShiftType | null => {
  const v = ctx.cells[cellKey(personId, date)];
  return v && 'shiftId' in v ? ctx.shiftsById.get(v.shiftId) ?? null : null;
};

export function isPassiveCell(ctx: RuleContext, personId: PersonId, date: DateStr): boolean {
  return ctx.roles[cellKey(personId, date)] === 'cover';
}

export function isFixedCell(ctx: RuleContext, personId: PersonId, date: DateStr, fixedNames: Set<string> = noLeaveShiftNames(ctx.data)): boolean {
  const s = shiftAt(ctx, personId, date);
  if (!s || !isWork(s) || isPassiveCell(ctx, personId, date)) return false;
  return !s.canTakeLeave || fixedNames.has(norm(s.name));
}

export function isRequesterCell(ctx: RuleContext, personId: PersonId, date: DateStr): boolean {
  return ctx.roles[cellKey(personId, date)] === 'requester' && shiftAt(ctx, personId, date)?.category === 'leave';
}

// 上着班的人这一天能不能申请调休（空白格不用申请，直接填，不走这里）
export function checkLeaveRequest(ctx: RuleContext, personId: PersonId, date: DateStr): LeaveRuleCheck {
  const shift = shiftAt(ctx, personId, date);
  const passive = isPassiveCell(ctx, personId, date);
  if (isRequesterCell(ctx, personId, date)) return { hard: ['当天已经申请过调休，不能再次申请'], soft: [] };
  const blocked = leaveBlockedReason(shift && passive && isWork(shift) ? { ...shift, canTakeLeave: true } : shift);
  if (blocked) return { hard: [blocked], soft: [] };
  return checkLeaveRules(ctx.data, passive ? null : shift, date);
}
