import { describe, expect, it } from 'vitest';
import { roundDates } from './dates';
import { planLongLeave, LONG_LEAVE_TEXT } from './longLeave';
import { findLeavePlans } from './plans';
import { buildRuleContext, checkChanges, checkLeaveRules, DEFAULT_RULES, getRules, upgradeRules } from './rulesEngine';
import { createSeedData } from './seed';
import type { AppData, RuleConfig } from './types';
import { cellKey } from './types';

// 11 月客户反馈（1-9 条）对应的规则和联动

const shiftId = (data: AppData, name: string) => data.shifts.find((s) => s.name === name)!.id;
const personOf = (data: AppData, name: string) => data.people.find((p) => p.name === name)!;

// 把某人整轮的排班换成指定内容（空格分隔，14 个）
function setRow(data: AppData, name: string, row: string) {
  const round = data.rounds[0];
  const dates = roundDates(round.startDate, round.days);
  const p = personOf(data, name);
  row.split(' ').forEach((s, i) => {
    round.base[cellKey(p.id, dates[i])] = { shiftId: shiftId(data, s) };
  });
}

describe('规则升级', () => {
  it('老数据里分开的 A≤3、T≤3 合并成一条 A≤3、T≤3、A+T≤5，并补上新规则', () => {
    const old: RuleConfig[] = [
      { id: 'consecutive', type: 'maxConsecutiveWork', enabled: true, severity: 'hard', days: 4, exemptNight: true },
      { id: 'limitA', type: 'roundGroupLimit', enabled: true, severity: 'soft', shifts: ['A'], max: 3 },
      { id: 'limitT', type: 'roundGroupLimit', enabled: true, severity: 'soft', shifts: ['T'], max: 3 },
    ];
    const rules = upgradeRules(old);
    expect(rules.map((r) => r.id)).not.toContain('limitA');
    const combo = rules.find((r) => r.id === 'limitAT')!;
    expect(combo).toMatchObject({ type: 'comboLimit', severity: 'hard', totalMax: 5 });
    expect(rules.map((r) => r.id)).toEqual(expect.arrayContaining(['noLeaveWeekend', 'noLeave34567', 'balanceSwap', 'lockRest']));
    // 再升级一次不会重复
    expect(upgradeRules(rules)).toHaveLength(rules.length);
  });
});

describe('不能调休的日子和班次', () => {
  const data = createSeedData();
  const s = (n: string) => data.shifts.find((x) => x.name === n)!;
  it('周六、周日不能申请调休', () => {
    expect(checkLeaveRules(data, s('3-1'), '2026-10-24').hard[0]).toContain('周六');
    expect(checkLeaveRules(data, s('3-1'), '2026-10-25').hard[0]).toContain('周日');
    expect(checkLeaveRules(data, s('3-1'), '2026-10-26').hard).toHaveLength(0);
  });
  it('3-4、3-5、3-6、3-7 不能申请调休；改成只提示时只提示', () => {
    expect(checkLeaveRules(data, s('3-5'), '2026-10-26').hard).toHaveLength(1);
    const soft = { ...data, rules: getRules(data).map((r) => (r.id === 'noLeave34567' ? { ...r, severity: 'soft' as const } : r)) };
    const r = checkLeaveRules(soft, s('3-5'), '2026-10-26');
    expect(r.hard).toHaveLength(0);
    expect(r.soft).toHaveLength(1);
  });
});

describe('A≤3、T≤3、A+T≤5 一起判断', () => {
  it('A 3 个、T 2 个时再多一个 T 就拦截（A+T=6）', () => {
    const data = createSeedData();
    setRow(data, '许诺', 'A A A 休 T T 休 休 B C 休 D 休 休');
    const ctx = buildRuleContext(data);
    const p = personOf(data, '许诺');
    const date = ctx.dates[8];
    const r = checkChanges(ctx, [{ personId: p.id, date, from: ctx.cells[cellKey(p.id, date)], to: { shiftId: shiftId(data, 'T') }, role: 'manual' }]);
    expect(r.hard.map((v) => v.ruleId)).toContain('limitAT');
    expect(r.hard[0].message).toContain('A+T 共 6 个');
  });
});

describe('休锁定', () => {
  it('规则打开时，排好的“休”不会被拉来顶班；关掉后才会', () => {
    const data = createSeedData();
    const ctx = buildRuleContext(data);
    const requester = personOf(data, '张敏');
    const off = shiftId(data, '休');
    const leave = shiftId(data, '调休');
    for (let day = 0; day < 14; day++) {
      const v = ctx.cells[cellKey(requester.id, ctx.dates[day])];
      if (!v || !('shiftId' in v) || v.shiftId === off) continue;
      const { plans } = findLeavePlans({ ctx, requesterId: requester.id, dayIndex: day, leaveShiftId: leave });
      for (const plan of plans) {
        expect(plan.usesRest).toBe(false);
        const touchedOff = plan.changes.some((c) => c.role === 'cover' && c.from && 'shiftId' in c.from && c.from.shiftId === off && c.date === ctx.dates[day]);
        expect(touchedOff).toBe(false);
      }
    }
    const unlocked = { ...data, rules: getRules(data).map((r) => (r.id === 'lockRest' ? { ...r, enabled: false } : r)) };
    const ctx2 = buildRuleContext(unlocked);
    const any = Array.from({ length: 14 }, (_, day) => findLeavePlans({ ctx: ctx2, requesterId: requester.id, dayIndex: day, leaveShiftId: leave }).plans).flat();
    expect(any.some((p) => p.usesRest)).toBe(true);
  });
});

describe('跨天换班（一进一出）', () => {
  function scenario() {
    const data = createSeedData();
    // 何蕾第 1 天 T 调休；当天只有许诺（调休）能接 T，但许诺本轮已有 3 个 T
    setRow(data, '何蕾', 'T 休 B 休 C 休 休 D 休 B 休 休 C 休');
    setRow(data, '许诺', '调休 休 T 休 休 T 休 休 T 休 D 休 B 休');
    setRow(data, '代安然', '休 休 休 休 休 休 休 休 休 休 休 休 休 休');
    return data;
  }

  it('接 T 后超出数量时，自动在另一天把 T 换回给让班的人', () => {
    const data = scenario();
    const ctx = buildRuleContext(data);
    const he = personOf(data, '何蕾');
    const xu = personOf(data, '许诺');
    const { plans } = findLeavePlans({ ctx, requesterId: he.id, dayIndex: 0, leaveShiftId: shiftId(data, '调休') });
    const plan = plans.find((p) => p.steps[0].personId === xu.id)!;
    expect(plan).toBeTruthy();
    expect(plan.swaps).toHaveLength(1);
    const sw = plan.swaps[0];
    expect(sw).toMatchObject({ personId: xu.id, partnerId: he.id, shiftId: shiftId(data, 'T'), date: ctx.dates[2], otherShiftId: shiftId(data, 'B') });
    // 换完以后两个人的 T 数量都不变，整套改动不违反拦截规则
    expect(checkChanges(ctx, plan.changes).hard).toHaveLength(0);
    const tCount = (pid: string) => {
      const cells = { ...ctx.cells };
      for (const c of plan.changes) cells[cellKey(c.personId, c.date)] = c.to;
      return ctx.dates.filter((d) => {
        const v = cells[cellKey(pid, d)];
        return v && 'shiftId' in v && v.shiftId === shiftId(data, 'T');
      }).length;
    };
    expect(tCount(xu.id)).toBe(3);
    expect(tCount(he.id)).toBe(1);
  });

  it('关掉跨天换班规则后，超出数量的方案被拦截', () => {
    const data = scenario();
    const off = { ...data, rules: getRules(data).map((r) => (r.id === 'balanceSwap' ? { ...r, enabled: false } : r)) };
    const ctx = buildRuleContext(off);
    const { plans } = findLeavePlans({ ctx, requesterId: personOf(data, '何蕾').id, dayIndex: 0, leaveShiftId: shiftId(data, '调休') });
    expect(plans.find((p) => p.steps[0].personId === personOf(data, '许诺').id)).toBeUndefined();
  });
});

describe('请长假（冻结）', () => {
  it('本轮的班优先分给调休 / 空白格的人，没人接的列出来；默认不动休', () => {
    const data = createSeedData();
    const zhang = personOf(data, '张敏');
    zhang.status = 'frozen';
    // 第 1 天让吴迪调休，好让他能接张敏的 2(3)
    const round = data.rounds[0];
    const dates = roundDates(round.startDate, round.days);
    round.base[cellKey(personOf(data, '吴迪').id, dates[0])] = { shiftId: shiftId(data, '调休') };

    const result = planLongLeave(data, zhang.id, dates[0], false);
    expect(result.days.length).toBeGreaterThan(0);
    const first = result.days[0];
    expect(first.date).toBe(dates[0]);
    expect(first.status).toBe('auto');
    expect(first.plan!.changes[0]).toMatchObject({ personId: zhang.id, to: { custom: LONG_LEAVE_TEXT } });
    expect(result.days.every((d) => d.status !== 'rest')).toBe(true);
    // 每天的改动都不违反拦截规则（逐天累计后检查）
    const ctx = buildRuleContext(data);
    expect(checkChanges(ctx, result.changes).hard).toHaveLength(0);

    const withRest = planLongLeave(data, zhang.id, dates[0], true);
    expect(withRest.days.filter((d) => d.status === 'none').length).toBeLessThanOrEqual(result.days.filter((d) => d.status === 'none').length);
  });
});

it('默认规则 id 不重复', () => {
  expect(new Set(DEFAULT_RULES.map((r) => r.id)).size).toBe(DEFAULT_RULES.length);
});
