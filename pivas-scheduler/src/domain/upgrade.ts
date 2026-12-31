import { DATA_REVISION } from './revision';
import { ONE_PER_DAY_SHIFTS, splitShiftNames, upgradeRules, WEEKEND_OFF_SHIFTS } from './rulesEngine';
import { newId } from './schedule';
import type { AppData, ShiftType } from './types';

// 打开老数据时自动升级（每版只做一次，升级后记下 revision）：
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

function upgradeTo2(data: AppData): AppData {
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
  return { ...data, shifts };
}

// 第 3 版（2026-12-07 客户反馈）：
//   - 跨天换班去掉 3-4~3-7（已经不能调休）
//   - 每天 0~1 人的班次补全（2(1)~2(6)、3*、3-2、3-4~3-7、4-1~4-5、字母班、夜班），分开的人数规则合并
function upgradeTo3(data: AppData): AppData {
  if (!data.rules) return data;
  const removed = new Set(['3-4', '3-5', '3-6', '3-7']);
  const rules = data.rules.map((r) => {
    if (r.type === 'balanceSwap') return { ...r, shifts: r.shifts.filter((x) => !removed.has(norm(x))) };
    if (r.type === 'dailyHeadcountEach' && r.id === 'countEach0-1') {
      const extra = r.shifts.filter((x) => !ONE_PER_DAY_SHIFTS.includes(norm(x)));
      return { ...r, shifts: [...ONE_PER_DAY_SHIFTS, ...extra], min: 0, max: 1 };
    }
    return r;
  });
  return { ...data, rules };
}

// 第 4 版（2026-12-22 客户反馈）：夜1、夜2、帮夜 也算禁调班次（不能调休、不能换班）
function upgradeTo4(data: AppData): AppData {
  if (!data.rules) return data;
  return {
    ...data,
    rules: data.rules.map((r) =>
      r.type === 'noLeaveShift' && r.id === 'noLeave34567' ? { ...r, shifts: [...r.shifts, ...['夜1', '夜2', '帮夜'].filter((n) => !r.shifts.map(norm).includes(n))] } : r,
    ),
  };
}

// 第 5 版（2026-12-29 客户反馈）：连续上班上限 4 → 5 天；周六、周日不上的班次加上 4-4、Z
// （3-6、3-8 合并成“各最多 1 个”、Z菌 / Z破 视为 Z 见 rulesEngine 的 upgradeRules）
function upgradeTo5(data: AppData): AppData {
  if (!data.rules) return data;
  return {
    ...data,
    rules: data.rules.map((r) => {
      if (r.type === 'maxConsecutiveWork' && r.id === 'consecutive' && r.days === 4) return { ...r, days: 5 };
      if (r.type === 'noShiftOnWeekday' && r.id === 'noWeekend3-2') return { ...r, shift: Array.from(new Set([...splitShiftNames(r.shift), ...WEEKEND_OFF_SHIFTS])).join('、') };
      return r;
    }),
  };
}

export function upgradeData(data: AppData): AppData {
  const from = data.revision ?? 1;
  if (from >= DATA_REVISION) return data;
  let next = data;
  if (from < 2) next = upgradeTo2(next);
  if (from < 3) next = upgradeTo3(next);
  if (from < 4) next = upgradeTo4(next);
  if (from < 5) next = upgradeTo5(next);
  return {
    ...next,
    revision: DATA_REVISION,
    ...(next.rules ? { rules: upgradeRules(next.rules) } : {}),
  };
}
