import { describe, expect, it } from 'vitest';
import { newApplication, nextRoundDates, processApplications } from './applications';
import { computeBalances } from './leave';
import { generateNextRound } from './rounds';
import { buildRuleContext, checkChanges, describeRule, evaluate, getRules, splitShiftNames } from './rulesEngine';
import { dailyMax } from './sameDaySwap';
import { currentCells } from './schedule';
import { createSeedData } from './seed';
import type { AppData, RuleConfig } from './types';
import { cellKey } from './types';

// 12/14 用户反馈

const shift = (data: AppData, name: string) => data.shifts.find((s) => s.name === name)!;
const withRule = (data: AppData, id: string, patch: Partial<RuleConfig>): AppData => ({
  ...data,
  rules: getRules(data).map((r) => (r.id === id ? ({ ...r, ...patch } as RuleConfig) : r)),
});

describe('问题1：周六周日不能上的班次可以填多个', () => {
  it('“3-2、3-4、3-5、3-7、D” 拆成多个班次', () => {
    expect(splitShiftNames('3-2、3-4，3-5, 3-7 D')).toEqual(['3-2', '3-4', '3-5', '3-7', 'D']);
  });

  it('规则里填了多个班次时，每个都会被拦截（以前整串当成一个班名，一个都拦不住）', () => {
    const base = createSeedData();
    const data = withRule(base, 'noWeekend3-2', { shift: '3-2、3-4、3-5、3-7、D' });
    const ctx = buildRuleContext(data);
    const sat = ctx.dates.find((d) => new Date(d + 'T00:00:00').getDay() === 6)!;
    const mon = ctx.dates.find((d) => new Date(d + 'T00:00:00').getDay() === 1)!;
    const p = ctx.people.find((x) => x.levelId === 'L1')!;
    for (const name of ['3-4', '3-7', '3-2']) {
      const r = checkChanges(ctx, [{ personId: p.id, date: sat, from: ctx.cells[cellKey(p.id, sat)] ?? null, to: { shiftId: shift(data, name).id }, role: 'manual' }]);
      expect(r.hard.some((v) => v.ruleId === 'noWeekend3-2'), name).toBe(true);
      const w = checkChanges(ctx, [{ personId: p.id, date: mon, from: ctx.cells[cellKey(p.id, mon)] ?? null, to: { shiftId: shift(data, name).id }, role: 'manual' }]);
      expect(w.hard.some((v) => v.ruleId === 'noWeekend3-2'), name).toBe(false);
    }
    expect(describeRule(getRules(data).find((r) => r.id === 'noWeekend3-2')!)).toBe('周六、周日不上 3-2、3-4、3-5、3-7、D');
  });
});

describe('问题2：每天人数周一至周五、周六周日分开设置', () => {
  it('勾了周末单独设置后，周末按周末的上下限判断', () => {
    const base = createSeedData();
    const ctx0 = buildRuleContext(base);
    const sat = ctx0.dates.find((d) => new Date(d + 'T00:00:00').getDay() === 6)!;
    const mon = ctx0.dates.find((d) => new Date(d + 'T00:00:00').getDay() === 1)!;
    // 周六、周一都排 5 个人上 3
    const round = base.rounds[0];
    const l1 = ctx0.people.filter((p) => p.levelId === 'L1').slice(0, 5);
    for (const p of l1) for (const d of [sat, mon]) round.base[cellKey(p.id, d)] = { shiftId: shift(base, '3').id };
    const count3 = (data: AppData, d: string) =>
      evaluate(buildRuleContext(data)).filter((v) => v.ruleId === 'count3' && v.dates[0] === d && v.message.startsWith('3 当天'));

    // 不分组：两天都超过 1~3
    expect(count3(base, sat)).toHaveLength(1);
    expect(count3(base, mon)).toHaveLength(1);
    // 周末 2~6：周六不再提示，周一照旧
    const split = withRule(base, 'count3', { weekendMin: 2, weekendMax: 6 });
    expect(count3(split, sat)).toHaveLength(0);
    expect(count3(split, mon)).toHaveLength(1);
    expect(describeRule(getRules(split).find((r) => r.id === 'count3')!)).toBe('3 周一至周五每天 1~3 人，周六、周日每天 2~6 人');
    // 换班时“当天已排满”也按周末上限
    const ctx = buildRuleContext(split);
    expect(dailyMax(ctx, shift(split, '3'), sat)).toBe(6);
    expect(dailyMax(ctx, shift(split, '3'), mon)).toBe(3);
  });
});

describe('问题4：调休申请的备注带进下一轮排班表', () => {
  function setup() {
    const data: AppData = createSeedData();
    const dates = nextRoundDates(data);
    const { round } = generateNextRound(data, { useModified: true });
    const next = { ...data, rounds: [...data.rounds, round], currentRoundId: round.id };
    const cells = currentCells(next, round.id);
    const name = (pid: string, d: string) => {
      const v = cells[cellKey(pid, d)];
      return v && 'shiftId' in v ? data.shifts.find((s) => s.id === v.shiftId)!.name : '';
    };
    // 找一天和两个人：不写备注时两人都能安排（排除周末、休息、不能调休的班）
    for (const day of dates) {
      if ([0, 6].includes(new Date(day + 'T00:00:00').getDay())) continue;
      const cands = round.personIds!.filter((id) => ['2(3)', '2(4)', '2(5)', '3-1', '3-3', '3'].includes(name(id, day)));
      if (cands.length < 2) continue;
      const trial = { ...next, leaveApplications: cands.slice(0, 2).map((id, i) => ({ ...newApplication(id, day, ''), registeredAt: `2026-12-14T08:00:0${i}.000Z` })) };
      const r = processApplications(trial, round.id);
      if (r.approved === 2) return { next, round, day, workers: cands.slice(0, 2) };
    }
    throw new Error('示例数据里找不到能安排的调休');
  }

  it('备注“补国庆”写进格子，按调休算，扣假期', () => {
    const { next, round, day, workers } = setup();
    next.leaveApplications = [{ ...newApplication(workers[0], day, '补国庆'), registeredAt: '2026-12-14T08:00:00.000Z' }];
    const result = processApplications(next, round.id);
    const app = result.data.leaveApplications![0];
    expect(app.status).toBe('approved');
    expect(app.cellText).toBe('补国庆');
    const cell = currentCells(result.data, round.id)[cellKey(workers[0], day)];
    expect(cell).toMatchObject({ shiftId: shift(next, '调休').id, text: '补国庆' });
    const b = computeBalances(result.data, day).get(workers[0])!;
    expect(b.uses.map((u) => [u.text, u.ref.typeId])).toEqual([['补国庆', '2026:national1']]);
  });

  it('备注正好是已有的调休类班次（补五一）时直接用那个班次；没写备注时按扣减顺序自动用最早的法定假', () => {
    const { next, round, day, workers } = setup();
    next.leaveApplications = [
      { ...newApplication(workers[0], day, '补五一'), registeredAt: '2026-12-14T08:00:00.000Z' },
      { ...newApplication(workers[1], day, ''), registeredAt: '2026-12-14T08:00:01.000Z' },
    ];
    const result = processApplications(next, round.id);
    const cells = currentCells(result.data, round.id);
    expect(cells[cellKey(workers[0], day)]).toMatchObject({ shiftId: shift(next, '补五一').id, leave: { typeId: '2026:labor1' } });
    expect(result.approved).toBe(2);
    expect(cells[cellKey(workers[1], day)]).toMatchObject({ shiftId: shift(next, '补元旦').id, leave: { typeId: '2026:yuandan' } });
  });
});

