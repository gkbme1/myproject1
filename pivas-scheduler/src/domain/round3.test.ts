import { describe, expect, it } from 'vitest';
import { roundDates } from './dates';
import { planReturnLetters } from './returnLetters';
import { buildRuleContext, DEFAULT_RULES, getRules } from './rulesEngine';
import { sameDayChange } from './sameDaySwap';
import { createSeedData } from './seed';
import type { AppData, RuleConfig } from './types';
import { cellKey } from './types';
import { upgradeData } from './upgrade';

// 12/07 客户反馈

const sid = (data: AppData, name: string) => data.shifts.find((s) => s.name === name && !s.deleted)!.id;
const person = (data: AppData, name: string) => data.people.find((p) => p.name === name)!;
const shift = (data: AppData, name: string) => data.shifts.find((s) => s.name === name && !s.deleted)!;

function setCell(data: AppData, name: string, day: number, value: string | null) {
  const round = data.rounds[0];
  const date = roundDates(round.startDate, round.days)[day];
  round.base[cellKey(person(data, name).id, date)] = value === null ? null : { shiftId: sid(data, value) };
  return date;
}

describe('规则整合（第 3 版升级）', () => {
  it('跨天换班去掉 3-4~3-7；每天人数规则合并，0~1 人补全', () => {
    const data = createSeedData();
    data.revision = 2;
    const rules: RuleConfig[] = [
      { id: 'count3-1', type: 'dailyHeadcount', enabled: true, severity: 'soft', shift: '3-1', min: 2, max: 2 },
      { id: 'count4-5', type: 'dailyHeadcount', enabled: true, severity: 'soft', shift: '4-5', min: 1, max: 1 },
      { id: 'countEach0-1', type: 'dailyHeadcountEach', enabled: true, severity: 'hard', shifts: ['2(1)', 'QA'], min: 0, max: 1 },
      { id: 'balanceSwap', type: 'balanceSwap', enabled: true, severity: 'hard', shifts: ['A', 'T', '3-4', '3-5', '3-6', '3-7', '3-8'] },
    ];
    data.rules = rules;
    const up = getRules(upgradeData(data));
    const ids = up.map((r) => r.id);
    expect(ids).not.toContain('count3-1');
    expect(ids).not.toContain('count4-5');
    expect(ids).toContain('countEach2');
    const each = up.find((r) => r.id === 'countEach0-1') as Extract<RuleConfig, { type: 'dailyHeadcountEach' }>;
    expect(each.shifts).toEqual(expect.arrayContaining(['2(6)', '3-2', '3-7', '4-5', '夜1', '帮夜', 'QA']));
    expect(each.severity).toBe('hard'); // 用户改过的拦截方式保留
    const swap = up.find((r) => r.id === 'balanceSwap') as Extract<RuleConfig, { type: 'balanceSwap' }>;
    expect(swap.shifts).toEqual(['A', 'T', '3-8']);
  });

  it('默认规则里 3、3-1、3-3、3-8 和休息类不在 0~1 人里', () => {
    const each = DEFAULT_RULES.find((r) => r.id === 'countEach0-1') as Extract<RuleConfig, { type: 'dailyHeadcountEach' }>;
    for (const n of ['3', '3-1', '3-3', '3-8', '休', '调休']) expect(each.shifts).not.toContain(n);
  });
});

describe('同日换班', () => {
  it('3-1 选 4-1：当天 4-1 已有人，和他互换；禁调班次 3-5 不能被换走', () => {
    const data = createSeedData();
    const date = setCell(data, '张敏', 8, '3-1');
    setCell(data, '杨帆', 8, '4-1');
    setCell(data, '陈静', 8, '3-5');
    const ctx = buildRuleContext(data);
    const fixed = sameDayChange(ctx, person(data, '张敏'), date, shift(data, '3-5'));
    expect(fixed.kind === 'blocked' && fixed.reason).toContain('禁调班次');
    const r = sameDayChange(ctx, person(data, '张敏'), date, shift(data, '4-1'));
    expect(r.kind).toBe('swap');
    if (r.kind !== 'swap') return;
    expect(r.swap.mode).toBe('swap');
    expect(r.swap.partner.name).toBe('杨帆');
    expect(r.swap.changes[1].to).toEqual({ shiftId: sid(data, '3-1') });
  });

  it('空白格选 B：把级别2 上的 B 接过来，对方变空白格', () => {
    const data = createSeedData();
    const date = setCell(data, '何蕾', 7, null);
    setCell(data, '赵琳', 7, 'B');
    const ctx = buildRuleContext(data);
    const r = sameDayChange(ctx, person(data, '何蕾'), date, shift(data, 'B'));
    expect(r.kind).toBe('swap');
    if (r.kind !== 'swap') return;
    expect(r.swap.mode).toBe('takeover');
    expect(r.swap.partner.name).toBe('赵琳');
    expect(r.swap.changes[1].to).toBeNull();
  });

  it('休息的人选一个已排满的班：不能互换，标成不能选', () => {
    const data = createSeedData();
    const date = setCell(data, '何蕾', 7, '休');
    setCell(data, '赵琳', 7, 'B');
    const ctx = buildRuleContext(data);
    const r = sameDayChange(ctx, person(data, '何蕾'), date, shift(data, 'B'));
    expect(r.kind).toBe('blocked');
  });

  it('当天还没人上的班：直接改', () => {
    const data = createSeedData();
    const ctx = buildRuleContext(data);
    expect(sameDayChange(ctx, person(data, '张敏'), ctx.dates[0], shift(data, '4-1')).kind).toBe('free');
  });
});

describe('字母班还给药师', () => {
  it('药师空白格那天，级别2 上的 B 还给药师', () => {
    const data = createSeedData();
    const date = setCell(data, '何蕾', 7, null);
    setCell(data, '赵琳', 7, 'B');
    const { moves, changes } = planReturnLetters(data);
    const m = moves.find((x) => x.date === date)!;
    expect(m).toMatchObject({ toPersonId: person(data, '何蕾').id, fromPersonId: person(data, '赵琳').id, shiftId: sid(data, 'B') });
    expect(changes.filter((c) => c.date === date && c.personId === person(data, '赵琳').id)[0].to).toBeNull();
  });
});
