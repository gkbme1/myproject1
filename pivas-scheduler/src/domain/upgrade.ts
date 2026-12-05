import { DATA_REVISION } from './revision';
import { upgradeRules } from './rulesEngine';
import { newId } from './schedule';
import type { AppData, ShiftType } from './types';

// 打开老数据时自动升级（只做一次，升级后记下 revision）：
// 第 2 版（2026-12 客户反馈）：
//   - 删除 3(10) 班次和它的规则；新增 3-8（级别1、2、3 能上，每天 2 人，每人每轮最多 1 个）
//   - 新增 4-5（级别1、2 能上，每天 1 人）
//   - 3-4~3-7 改为不能调休后，停用“还班”
//   - 规则：3-2 周末不排、一批班次每天 0~1 人（见 rulesEngine 的默认规则）

const norm = (name: string) => name.replace(/\s+/g, '').replace(/[—–－]/g, '-');

function addShiftIfMissing(shifts: ShiftType[], name: string, template: Omit<ShiftType, 'id' | 'name' | 'order'>, after: string): ShiftType[] {
  const existing = shifts.find((s) => norm(s.name) === norm(name));
  if (existing) return shifts.map((s) => (s === existing ? { ...s, deleted: false } : s));
  const anchor = shifts.find((s) => norm(s.name) === after);
  const order = anchor ? anchor.order + 0.5 : Math.max(0, ...shifts.map((s) => s.order)) + 1;
  const added: ShiftType = { id: newId('s'), name, order, ...template };
  // 重新编排顺序，保持整数
  return [...shifts, added].sort((a, b) => a.order - b.order).map((s, i) => ({ ...s, order: i + 1 }));
}

export function upgradeData(data: AppData): AppData {
  if ((data.revision ?? 1) >= DATA_REVISION) return data;
  const levelIds = new Set(data.levels.map((l) => l.id));
  const lv = (...ids: string[]) => ids.filter((id) => levelIds.has(id));

  let shifts = data.shifts.map((s) => ({
    ...s,
    needReturn: false,
    ...(norm(s.name) === '3(10)' ? { deleted: true } : {}),
  }));
  shifts = addShiftIfMissing(
    shifts,
    '3-8',
    { category: 'normal', timeSlot: 'morning', canTakeLeave: true, needReturn: false, allowedLevels: lv('L1', 'L2', 'L3'), builtIn: true },
    '3-7',
  );
  shifts = addShiftIfMissing(
    shifts,
    '4-5',
    { category: 'normal', timeSlot: 'noon', canTakeLeave: true, needReturn: false, allowedLevels: lv('L1', 'L2'), builtIn: true },
    '4-4',
  );

  return {
    ...data,
    revision: DATA_REVISION,
    shifts,
    ...(data.rules ? { rules: upgradeRules(data.rules) } : {}),
  };
}
