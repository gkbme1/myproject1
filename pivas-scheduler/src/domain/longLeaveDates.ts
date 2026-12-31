import { addDays, roundDates } from './dates';
import type { AppData, CellValue, DateStr, LongLeave, Person, PersonId, Round } from './types';
import { cellKey } from './types';

// 长假登记和排班表的关系：起止日期之间的格子现算成“长假”，不另外写修改记录，
// 所以改日期、取消登记，排班表马上跟着变回来。

export const LONG_LEAVE_TEXT = '长假';

export function longLeaveOn(data: AppData, personId: PersonId, date: DateStr): LongLeave | null {
  return (data.longLeaves ?? []).find((l) => l.personId === personId && l.startDate <= date && date <= l.endDate) ?? null;
}

export function longLeaveCell(l: LongLeave): CellValue {
  return { custom: LONG_LEAVE_TEXT, longLeaveId: l.id };
}

export function isLongLeaveCell(v: CellValue | undefined): boolean {
  return !!v && 'custom' in v && (!!v.longLeaveId || v.custom === LONG_LEAVE_TEXT);
}

// 整轮都不排班的人：没填日期的冻结，或者 14 天都在长假里。排班表和导出里默认不显示
export function isHiddenIn(data: AppData, person: Person, dates: DateStr[]): boolean {
  return person.status === 'frozen' || dates.every((d) => !!longLeaveOn(data, person.id, d));
}

// 回来的那一轮：长假结束以后的格子要不要腾空（登记时可以选）。
// 登记以后又给他排过的、登记以后才导入的表里排好的，是有意排的，不动
export function isReleased(data: AppData, round: Round, personId: PersonId, date: DateStr): boolean {
  const end = addDays(round.startDate, round.days - 1);
  return (data.longLeaves ?? []).some(
    (l) =>
      l.personId === personId &&
      l.releaseRest &&
      l.startDate <= end &&
      l.endDate >= round.startDate &&
      date > l.endDate &&
      !longLeaveOn(data, personId, date) &&
      !(round.source?.fileName && round.source.importedAt > l.createdAt) &&
      !data.changes.some((c) => !c.undone && c.roundId === round.id && c.at > l.createdAt && c.changes.some((ch) => ch.personId === personId && ch.date === date)),
  );
}

// 长假期间：上班的班次先留着（要分给别人），其余都显示长假；回来以后的休、调休腾成空白格；登记取消或改短后，多出来的长假格子变成空白格
export function applyLongLeaves(data: AppData, round: Round, cells: Record<string, CellValue>): Record<string, CellValue> {
  const works = new Set(data.shifts.filter((s) => s.category !== 'off' && s.category !== 'leave').map((s) => s.id));
  for (const [key, v] of Object.entries(cells)) {
    if (!v || !('custom' in v) || !v.longLeaveId) continue;
    const [pid, date] = key.split('|');
    if (longLeaveOn(data, pid, date)?.id !== v.longLeaveId) cells[key] = null;
  }
  if (!data.longLeaves?.length) return cells;
  const dates = roundDates(round.startDate, round.days);
  const inRound = round.personIds ? new Set(round.personIds) : null;
  for (const l of data.longLeaves) {
    if (inRound && !inRound.has(l.personId)) continue;
    for (const d of dates) {
      if (d > l.endDate && isReleased(data, round, l.personId, d)) {
        const key = cellKey(l.personId, d);
        const v = cells[key];
        if (v && 'shiftId' in v && !works.has(v.shiftId)) cells[key] = null;
        continue;
      }
      if (d < l.startDate || d > l.endDate) continue;
      const key = cellKey(l.personId, d);
      const v = cells[key];
      if (v && 'shiftId' in v && works.has(v.shiftId)) continue;
      cells[key] = longLeaveCell(l);
    }
  }
  return cells;
}
