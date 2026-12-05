import { describe, expect, it } from 'vitest';
import { matchesKind } from './batchDelete';
import { classifyText, shiftNameSet } from '../import/buildImport';
import { roundDates } from './dates';
import { DATA_REVISION } from './revision';
import { buildRuleContext, checkChanges, checkLeaveRules, evaluate, getRules } from './rulesEngine';
import { findSameDaySwap } from './sameDaySwap';
import { createSeedData } from './seed';
import type { AppData, RuleConfig, ShiftType } from './types';
import { cellKey } from './types';
import { upgradeData } from './upgrade';

// 12 月客户反馈（8、10~15 条）

const sid = (data: AppData, name: string) => data.shifts.find((s) => s.name === name && !s.deleted)!.id;
const pid = (data: AppData, name: string) => data.people.find((p) => p.name === name)!.id;

// 造一份“老版本”的数据：有 3(10)、没有 3-8 / 4-5，3-4 需还班，规则里有 3(10) 的规则
function oldData(): AppData {
  const data = createSeedData();
  delete data.revision;
  const s34 = data.shifts.find((s) => s.name === '3-4')!;
  s34.needReturn = true;
  data.shifts = data.shifts.filter((s) => s.name !== '3-8' && s.name !== '4-5');
  const old: ShiftType = { id: 'old310', name: '3(10)', category: 'fixedGroup', timeSlot: 'morning', canTakeLeave: false, needReturn: false, allowedLevels: ['L1', 'L2'], order: 8, builtIn: true };
  data.shifts.push(old);
  const rules: RuleConfig[] = [
    { id: 'count3(10)', type: 'dailyHeadcount', enabled: true, severity: 'soft', shift: '3(10)', min: 2, max: 2 },
    { id: '3(10)alternate', type: 'noConsecutiveShift', enabled: true, severity: 'soft', shift: '3(10)' },
    { id: 'consecutive', type: 'maxConsecutiveWork', enabled: false, severity: 'hard', days: 4, exemptNight: true },
  ];
  data.rules = rules;
  return data;
}

describe('老数据自动升级', () => {
  it('删除 3(10) 及其规则，新增 3-8、4-5 和新规则，停用还班；用户改过的规则保留', () => {
    const up = upgradeData(oldData());
    expect(up.revision).toBe(DATA_REVISION);
    expect(up.shifts.find((s) => s.name === '3(10)')!.deleted).toBe(true);
    const s38 = up.shifts.find((s) => s.name === '3-8')!;
    expect(s38).toMatchObject({ allowedLevels: ['L1', 'L2', 'L3'], category: 'normal' });
    expect(s38.deleted).toBeFalsy();
    expect(up.shifts.find((s) => s.name === '4-5')!.allowedLevels).toEqual(['L1', 'L2']);
    expect(up.shifts.every((s) => !s.needReturn)).toBe(true);
    // 3-8 排在 3-7 后面，顺序连续
    const orders = [...up.shifts].sort((a, b) => a.order - b.order).map((s) => s.name);
    expect(orders.indexOf('3-8')).toBe(orders.indexOf('3-7') + 1);

    const ids = getRules(up).map((r) => r.id);
    expect(ids).not.toContain('count3(10)');
    expect(ids).not.toContain('3(10)alternate');
    expect(ids).toEqual(expect.arrayContaining(['count3-8', 'limit3-8', 'count4-5', 'noWeekend3-2', 'countEach0-1']));
    expect(getRules(up).find((r) => r.id === 'consecutive')!.enabled).toBe(false);

    // 只升级一次
    expect(upgradeData(up)).toBe(up);
  });

  it('删除的班次在导入时不再认；3(8) 按 3-8 认', () => {
    const up = upgradeData(oldData());
    const names = shiftNameSet(up.shifts);
    expect(classifyText('3(10)', names)).toEqual({ kind: 'custom' });
    expect(classifyText('3（8）', names)).toMatchObject({ kind: 'shift', shiftName: '3-8' });
  });
});

describe('新班次规则', () => {
  const data = createSeedData();
  const ctx = buildRuleContext(data);
  const set = (name: string, day: number, shift: string) => {
    const p = pid(data, name);
    return { personId: p, date: ctx.dates[day], from: ctx.cells[cellKey(p, ctx.dates[day])] ?? null, to: { shiftId: sid(data, shift) }, role: 'manual' as const };
  };

  it('3-2 周六、周日不能排', () => {
    // 10/24 是周六
    expect(checkChanges(ctx, [set('吴迪', 5, '3-2')]).hard.map((v) => v.ruleId)).toContain('noWeekend3-2');
    expect(checkChanges(ctx, [set('吴迪', 7, '3-2')]).hard.map((v) => v.ruleId)).not.toContain('noWeekend3-2');
  });

  it('3-8 每人每轮最多 1 个', () => {
    // 陈静示例数据里已有 1 个 3-8
    expect(checkChanges(ctx, [set('陈静', 7, '3-8')]).hard.map((v) => v.ruleId)).toContain('limit3-8');
  });

  it('4-1 这类班每天 0~1 人：同一天排两个会提示', () => {
    const r = checkChanges(ctx, [set('张敏', 0, '4-1'), set('杨帆', 0, '4-1')]);
    expect(r.soft.some((v) => v.ruleId === 'countEach0-1' && v.message.includes('4-1 当天 2 人'))).toBe(true);
  });

  it('3-4~3-7 不能调休的规则照旧', () => {
    expect(checkLeaveRules(data, data.shifts.find((s) => s.name === '3-5')!, '2026-10-26').hard).toHaveLength(1);
  });
});

describe('同日互换', () => {
  it('把 2(1) 改成 4-1 时，当天上 4-1 的人自动改成 2(1)', () => {
    const data = createSeedData();
    const round = data.rounds[0];
    const d0 = roundDates(round.startDate, 14)[0];
    round.base[cellKey(pid(data, '张敏'), d0)] = { shiftId: sid(data, '2(1)') };
    round.base[cellKey(pid(data, '杨帆'), d0)] = { shiftId: sid(data, '4-1') };
    const ctx = buildRuleContext(data);
    const zhang = data.people.find((p) => p.name === '张敏')!;
    const swap = findSameDaySwap(ctx, zhang, d0, data.shifts.find((s) => s.name === '4-1')!)!;
    expect(swap.partner.name).toBe('杨帆');
    expect(swap.changes.map((c) => [c.personId, c.to])).toEqual([
      [zhang.id, { shiftId: sid(data, '4-1') }],
      [pid(data, '杨帆'), { shiftId: sid(data, '2(1)') }],
    ]);
    // 换完以后当天 4-1、2(1) 都是 1 人
    const after = { ...ctx.cells };
    for (const c of swap.changes) after[cellKey(c.personId, c.date)] = c.to;
    expect(evaluate(ctx, after).filter((v) => v.dates[0] === d0 && /^(4-1|2\(1\)) /.test(v.message))).toHaveLength(0);
  });

  it('当天还没排满时不互换', () => {
    const data = createSeedData();
    const ctx = buildRuleContext(data);
    const zhang = data.people.find((p) => p.name === '张敏')!;
    expect(findSameDaySwap(ctx, zhang, ctx.dates[0], data.shifts.find((s) => s.name === '4-1')!)).toBeNull();
  });
});

describe('批量删除', () => {
  it('按类型挑出要删的格子', () => {
    const data = createSeedData();
    const by = (n: string) => data.shifts.find((s) => s.name === n)!;
    const kinds = new Set(['leave', 'customText'] as const);
    expect(matchesKind({ shiftId: by('补五一').id }, by('补五一'), kinds as never)).toBe(true);
    expect(matchesKind({ custom: '机动' }, null, kinds as never)).toBe(true);
    expect(matchesKind({ shiftId: by('QA').id }, by('QA'), kinds as never)).toBe(false);
    expect(matchesKind({ shiftId: by('QA').id }, by('QA'), new Set(['customShift']) as never)).toBe(true);
    expect(matchesKind({ shiftId: by('3-1').id }, by('3-1'), new Set(['customShift']) as never)).toBe(false);
    expect(matchesKind({ shiftId: by('休').id }, by('休'), new Set(['all']) as never)).toBe(true);
    expect(matchesKind(null, null, new Set(['all']) as never)).toBe(false);
  });
});
