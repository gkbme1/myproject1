import { roundDates } from './dates';
import { isReleased, LONG_LEAVE_TEXT, longLeaveCell, longLeaveOn } from './longLeaveDates';
import { findLeavePlans } from './plans';
import type { LeavePlan } from './plans';
import { applyChangesToCells, buildRuleContext, isWork } from './rulesEngine';
import type { RuleContext } from './rulesEngine';
import { currentCells, getRound } from './schedule';
import type { AppData, CellChange, CellValue, DateStr, PersonId, Round, ShiftId } from './types';
import { cellKey } from './types';

export { LONG_LEAVE_TEXT } from './longLeaveDates';

// 请长假：他剩下的班自动分给别人。
// 优先给当天调休 / 补休 / 补五一这类的人（和空白格）；没人能接时，按设置可以动当天“休”的人，
// 动了“休”的，把休挪到这个人本轮的一个调休 / 空白格上，本轮休的天数不变，那天的假退回；
// 还是没人能接的，列出来让人工调整。

export type LongLeaveStatus = 'auto' | 'rest' | 'none';

export interface RestMove {
  date: DateStr;
  value: CellValue; // 这一天原来的调休 / 补国庆 / 空白格
}

export interface LongLeaveDay {
  date: DateStr;
  shiftId: ShiftId; // 这个人当天原来的班
  status: LongLeaveStatus; // auto=分给调休 / 空白格的人；rest=动了“休”；none=没人能接
  plan: LeavePlan | null;
  reason: string; // 没人能接的原因
  options: LeavePlan[]; // 当天所有可选的分法，人工可以换一个
  restPersonId: PersonId | null; // 动了谁的休
  restMoves: RestMove[]; // 他的休可以挪到哪几天
  restTo: DateStr | null; // 挪到哪天；null = 不挪（少休一天）
}

export interface LongLeaveResult {
  days: LongLeaveDay[];
  changes: CellChange[]; // 所有能安排的天合在一起的改动
}

// 每天的分法只和前面几天怎么分有关：换了后面某一天的人，前面的天不用重算
export type LongLeaveCache = Map<string, { options: LeavePlan[]; reason: string }>;

export type RestPicks = Record<DateStr, DateStr | 'none'>;

// 这个人本轮哪几天可以换成“休”：调休、补休、法定假和空白格。先用已经安排了假的（假退回来），再用空白格
export function restMoveDays(ctx: RuleContext, cells: Record<string, CellValue>, personId: PersonId, except?: DateStr): RestMove[] {
  const rank = (v: CellValue) => (v === null ? 1 : 0);
  return ctx.dates
    .filter((d) => d !== except && !ctx.onLeave.has(cellKey(personId, d)))
    .map((date) => ({ date, value: cells[cellKey(personId, date)] ?? null }))
    .filter(({ value }) => value === null || ('shiftId' in value && ctx.shiftsById.get(value.shiftId)?.category === 'leave'))
    .sort((a, b) => rank(a.value) - rank(b.value) || (except ? gap(a.date, except) - gap(b.date, except) : 0));
}

const gap = (a: DateStr, b: DateStr) => Math.abs(new Date(a).getTime() - new Date(b).getTime());

// 要分出去的班：长假期间的；选了“回来那一轮剩下的班也分出去”的，还包括本轮长假结束以后的
function daysToRelease(data: AppData, personId: PersonId, cells: Record<string, CellValue>, round: Round): DateStr[] {
  const dates = roundDates(round.startDate, round.days);
  const works = new Set(data.shifts.filter(isWork).map((s) => s.id));
  const hasWork = (d: DateStr) => {
    const v = cells[cellKey(personId, d)];
    return !!v && 'shiftId' in v && works.has(v.shiftId);
  };
  const frozen = data.people.find((p) => p.id === personId)?.status === 'frozen';
  return dates.filter((d) => {
    if (!hasWork(d)) return false;
    if (frozen || longLeaveOn(data, personId, d)) return true;
    return isReleased(data, round, personId, d);
  });
}

export function planLongLeave(
  data: AppData,
  personId: PersonId,
  fromDate: DateStr,
  allowRest: boolean,
  picks: Record<DateStr, number> = {},
  restPicks: RestPicks = {},
  cache: LongLeaveCache = new Map(),
): LongLeaveResult {
  const base = buildRuleContext(data);
  const off = data.shifts.find((s) => s.category === 'off' && !s.deleted);
  const release = new Set(daysToRelease(data, personId, base.cells, base.round));
  let cells = base.cells;
  const changes: CellChange[] = [];
  const days: LongLeaveDay[] = [];

  base.dates.forEach((date, dayIndex) => {
    if (date < fromDate || !release.has(date)) return;
    const v = cells[cellKey(personId, date)];
    const shift = v && 'shiftId' in v ? base.shiftsById.get(v.shiftId) ?? null : null;
    if (!shift || !isWork(shift)) return;

    const ctx = { ...base, cells };
    const record = longLeaveOn(data, personId, date);
    const frozen = data.people.find((p) => p.id === personId)?.status === 'frozen';
    const requesterTo: CellValue = record ? longLeaveCell(record) : frozen ? { custom: LONG_LEAVE_TEXT } : null;
    const spare = new Map<PersonId, number>();
    const restSpare = (pid: PersonId) => {
      if (!spare.has(pid)) spare.set(pid, restMoveDays(ctx, cells, pid, date).length);
      return spare.get(pid)!;
    };
    const search = (rest: boolean) => findLeavePlans({ ctx, requesterId: personId, dayIndex, leaveShiftId: '', allowRest: rest, restSpare, requesterTo });
    const cacheKey = `${date}|${allowRest}|${changes.map((c) => `${c.personId},${c.date},${JSON.stringify(c.to)}`).join(';')}`;
    let found = cache.get(cacheKey);
    if (!found) {
      const result = search(false);
      // 先列只用调休 / 补休 / 空白格的分法；允许动休时，再把动“休”的分法接在后面
      const list = result.plans.filter((p) => !p.usesRest);
      if (allowRest) list.push(...search(true).plans.filter((p) => p.usesRest));
      const why = result.excluded.slice(0, 2).map((e) => e.reason).join('；');
      found = { options: list, reason: why || '当天没有调休、补休或空白格的人能接这个班' };
      cache.set(cacheKey, found);
    }
    const { options, reason } = found;
    const plan = options[picks[date] ?? 0] ?? options[0] ?? null;
    if (!plan) {
      days.push({ date, shiftId: shift.id, status: 'none', plan: null, options, reason, restPersonId: null, restMoves: [], restTo: null });
      return;
    }
    changes.push(...plan.changes);
    cells = applyChangesToCells(cells, plan.changes);

    // 动了谁的休，就把这个休补到他本轮的一个调休 / 空白格上
    let restPersonId: PersonId | null = null;
    let restMoves: RestMove[] = [];
    let restTo: DateStr | null = null;
    if (plan.usesRest && off) {
      restPersonId = plan.steps[plan.steps.length - 1].personId;
      restMoves = restMoveDays(base, cells, restPersonId, date);
      const want = restPicks[date];
      const move = want === 'none' ? null : restMoves.find((m) => m.date === want) ?? restMoves[0] ?? null;
      if (move) {
        restTo = move.date;
        const change: CellChange = { personId: restPersonId, date: move.date, from: move.value, to: { shiftId: off.id }, role: 'cover' };
        changes.push(change);
        cells = applyChangesToCells(cells, [change]);
      }
    }
    days.push({ date, shiftId: shift.id, status: plan.usesRest ? 'rest' : 'auto', plan, options, reason: '', restPersonId, restMoves, restTo });
  });

  return { days, changes };
}

// 本轮（默认当前轮）还有班没分出去的长假人员
export function longLeavePending(data: AppData, roundId: string = data.currentRoundId): { personId: PersonId; count: number }[] {
  const round = getRound(data, roundId);
  const cells = currentCells(data, roundId);
  return (round.personIds ?? data.people.map((p) => p.id))
    .map((personId) => ({ personId, count: daysToRelease(data, personId, cells, round).length }))
    .filter((x) => x.count > 0);
}
