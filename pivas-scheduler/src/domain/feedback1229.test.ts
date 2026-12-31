import { describe, expect, it } from 'vitest';
import { newApplication, processApplications } from './applications';
import { addDays, roundDates } from './dates';
import { dayStats } from './dayStats';
import { compOption, compUses, computeBalances, defaultLeaveYear, getLeaveConfig, LeaveBook, leaveCell, planLinkLeaves, unlinkedLeaves } from './leave';
import { longLeavePending, planLongLeave } from './longLeave';
import { isHiddenIn } from './longLeaveDates';
import { findLeavePlans } from './plans';
import { generateNextRound } from './rounds';
import { buildRuleContext, checkChanges, describeRule, evaluate, getRules } from './rulesEngine';
import { currentCells, describeCell, makeChangeSet } from './schedule';
import { sameDayChange } from './sameDaySwap';
import { createSeedData } from './seed';
import type { AppData, CellValue, LongLeave } from './types';
import { cellKey } from './types';
import { upgradeData } from './upgrade';

// 12/29 用户反馈

const START = '2026-11-23'; // 周一
const sid = (data: AppData, name: string) => data.shifts.find((s) => s.name === name)!.id;
const pid = (data: AppData, name: string) => data.people.find((p) => p.name === name)!.id;
const shift = (data: AppData, name: string): CellValue => ({ shiftId: sid(data, name) });

function blankData(startDate = START): AppData {
  const data = createSeedData();
  const round = data.rounds[0];
  round.startDate = startDate;
  round.base = {};
  for (const p of data.people) for (const d of roundDates(startDate, 14)) round.base[cellKey(p.id, d)] = shift(data, '休');
  return data;
}
const put = (data: AppData, name: string, day: number, v: string | CellValue) =>
  (data.rounds[0].base[cellKey(pid(data, name), addDays(data.rounds[0].startDate, day))] = typeof v === 'string' ? shift(data, v) : v);
const at = (data: AppData, name: string, day: number, roundId?: string) => {
  const round = data.rounds.find((r) => r.id === (roundId ?? data.currentRoundId))!;
  return describeCell(currentCells(data, round.id)[cellKey(pid(data, name), addDays(round.startDate, day))] ?? null, new Map(data.shifts.map((s) => [s.id, s])));
};
const longLeave = (data: AppData, name: string, from: number, to: number, patch: Partial<LongLeave> = {}) => {
  const l: LongLeave = { id: 'l1', personId: pid(data, name), type: '病假', startDate: addDays(START, from), endDate: addDays(START, to), releaseRest: true, offsets: [], note: '', createdAt: '2026-11-01T00:00:00.000Z', ...patch };
  data.longLeaves = [l];
  return l;
};

describe('问题1 长假动休', () => {
  // 张敏请长假，第 1 天（周二）上 3-1；当天其他人都是休
  function setup() {
    const data = blankData();
    put(data, '张敏', 1, '3-1');
    put(data, '王磊', 8, { shiftId: sid(data, '调休'), text: '补国庆', leave: { ownerId: pid(data, '王磊'), typeId: '2026:national1', mode: 'own' } });
    put(data, '王磊', 9, null);
    put(data, '刘洋', 9, null);
    longLeave(data, '张敏', 0, 13);
    return data;
  }

  it('优先动调休 / 空白格多的人，没有的排最后；把休挪过去，假退回，休的天数不变', () => {
    const data = setup();
    const r = planLongLeave(data, pid(data, '张敏'), START, true);
    expect(r.days).toHaveLength(1);
    const day = r.days[0];
    expect(day.status).toBe('rest');
    expect(day.restPersonId).toBe(pid(data, '王磊')); // 2 天可以换，最多
    const order = day.options.map((o) => o.steps[o.steps.length - 1].personId);
    expect(order[1]).toBe(pid(data, '刘洋'));
    expect(order.length).toBeGreaterThan(2);
    // 可以选挪到哪天：先列安排了假的，再列空白格
    expect(day.restMoves.map((m) => m.date)).toEqual([addDays(START, 8), addDays(START, 9)]);

    const before = computeBalances(data, '2026-12-06').get(pid(data, '王磊'))!.statutoryLeft;
    const after = { ...data, changes: [makeChangeSet(data.currentRoundId, 'longLeave', 't', r.changes)] };
    expect(at(after, '王磊', 1)).toBe('3-1');
    expect(at(after, '王磊', 8)).toBe('休');
    expect(at(after, '张敏', 1)).toBe('长假');
    expect(computeBalances(after, '2026-12-06').get(pid(data, '王磊'))!.statutoryLeft).toBe(before + 1);
    const rest = (d: AppData) => Array.from({ length: 14 }, (_, i) => at(d, '王磊', i)).filter((x) => x === '休').length;
    expect(rest(after)).toBe(rest(data));
    expect(longLeavePending(after)).toEqual([]);
  });

  it('可以自己选挪到哪天，也可以不挪', () => {
    const data = setup();
    const d1 = addDays(START, 1);
    const pick = planLongLeave(data, pid(data, '张敏'), START, true, {}, { [d1]: addDays(START, 9) });
    expect(pick.days[0].restTo).toBe(addDays(START, 9));
    const none = planLongLeave(data, pid(data, '张敏'), START, true, {}, { [d1]: 'none' });
    expect(none.days[0].restTo).toBeNull();
  });

  it('不允许动休时照旧列出来等人工', () => {
    const data = setup();
    expect(planLongLeave(data, pid(data, '张敏'), START, false).days[0].status).toBe('none');
  });

  it('方案不再只列 30 个', () => {
    const data = blankData();
    put(data, '张敏', 1, '3-1');
    for (const p of data.people) if (p.name !== '张敏') put(data, p.name, 1, '调休');
    const many = [...data.people];
    many.filter((p) => p.levelId === 'L1' && p.name !== '张敏').forEach((p) => {
      for (let i = 0; i < 10; i++) {
        const id = `${p.id}-${i}`;
        data.people.push({ ...p, id, name: p.name + i });
        for (const d of roundDates(START, 14)) data.rounds[0].base[cellKey(id, d)] = data.rounds[0].base[cellKey(p.id, d)];
      }
    });
    const { plans } = findLeavePlans({ ctx: buildRuleContext(data), requesterId: pid(data, '张敏'), dayIndex: 1, leaveShiftId: sid(data, '调休') });
    expect(plans.length).toBeGreaterThan(40);
  });
});

describe('问题2 长假起止日期', () => {
  it('期间休、调休、空白格都变长假，假退回；长假不参与联动；回来以后先是空白格', () => {
    const data = blankData();
    put(data, '王磊', 3, { shiftId: sid(data, '调休'), text: '补国庆', leave: { ownerId: pid(data, '王磊'), typeId: '2026:national1', mode: 'own' } });
    put(data, '王磊', 4, null);
    put(data, '张敏', 4, '3-1');
    const used = computeBalances(data, '2026-12-06').get(pid(data, '王磊'))!.statutoryUsed;
    longLeave(data, '王磊', 2, 6);
    expect([1, 2, 3, 4, 6, 7].map((i) => at(data, '王磊', i))).toEqual(['休', '长假', '长假', '长假', '长假', '']);
    // 登记时不勾“回来那一轮只留长假和空白格”，后面的休就保留
    data.longLeaves![0].releaseRest = false;
    expect(at(data, '王磊', 7)).toBe('休');
    expect(computeBalances(data, '2026-12-06').get(pid(data, '王磊'))!.statutoryUsed).toBe(used - 1);
    const { plans } = findLeavePlans({ ctx: buildRuleContext(data), requesterId: pid(data, '张敏'), dayIndex: 4, leaveShiftId: sid(data, '调休'), allowRest: true });
    expect(plans.length).toBeGreaterThan(0);
    expect(plans.every((p) => p.changes.every((c) => c.personId !== pid(data, '王磊')))).toBe(true);
    // 取消登记，格子和假期都恢复
    data.longLeaves = [];
    expect(at(data, '王磊', 3)).toBe('补国庆');
  });

  it('整轮都在长假里才隐藏；中途开始、中途回来的照常显示', () => {
    const data = blankData();
    const wang = data.people.find((p) => p.name === '王磊')!;
    const dates = roundDates(START, 14);
    longLeave(data, '王磊', 0, 13);
    expect(isHiddenIn(data, wang, dates)).toBe(true);
    longLeave(data, '王磊', 0, 12);
    expect(isHiddenIn(data, wang, dates)).toBe(false);
  });

  it('回来那一轮剩下的班也分出去，变成空白格；再下一轮长假都变空白格', () => {
    const data = blankData();
    put(data, '王磊', 1, '3-1'); // 长假中
    put(data, '王磊', 8, '3-3'); // 回来以后
    for (const d of [1, 8]) put(data, '张敏', d, '调休');
    longLeave(data, '王磊', 0, 4);
    expect(longLeavePending(data)).toEqual([{ personId: pid(data, '王磊'), count: 2 }]);
    const r = planLongLeave(data, pid(data, '王磊'), START, false);
    data.changes.push(makeChangeSet(data.currentRoundId, 'longLeave', 't', r.changes));
    expect([1, 8].map((d) => at(data, '王磊', d))).toEqual(['长假', '']);
    expect(longLeavePending(data)).toEqual([]);
    // 回来以后又给他排的班不会再被要求分出去
    data.changes.push(makeChangeSet(data.currentRoundId, 'manual', 't', [{ personId: pid(data, '王磊'), date: addDays(START, 8), from: null, to: shift(data, '3-3'), role: 'manual' }]));
    expect(longLeavePending(data)).toEqual([]);

    const { round } = generateNextRound(data, { useModified: true });
    data.rounds.push(round);
    expect([0, 1, 4].map((d) => at(data, '王磊', d, round.id))).toEqual(['', '', '']);
  });

  it('长假跨到下一轮：下一轮期间内是长假，结束以后是空白格', () => {
    const data = blankData();
    longLeave(data, '王磊', 0, 17);
    data.changes.push(makeChangeSet(data.currentRoundId, 'longLeave', 't', planLongLeave(data, pid(data, '王磊'), START, false).changes));
    const { round } = generateNextRound(data, { useModified: true });
    data.rounds.push(round);
    expect([0, 3, 4, 13].map((d) => at(data, '王磊', d, round.id))).toEqual(['长假', '长假', '', '']);
  });

  it('抵用法定假 / 年假时从剩余里扣，不抵用就不扣；长假期间的调休申请拒绝', () => {
    const data = blankData();
    const wang = pid(data, '王磊');
    longLeave(data, '王磊', 0, 20);
    const before = computeBalances(data, '2026-12-06').get(wang)!;
    data.longLeaves![0].offsets = [
      { ownerId: wang, typeId: '2026:national1', mode: 'own' },
      { ownerId: wang, typeId: '2026:annual', mode: 'own' },
    ];
    expect(computeBalances(data, '2026-12-06').get(wang)).toMatchObject({ statutoryLeft: before.statutoryLeft - 1, annualLeft: before.annualLeft - 1 });
    data.longLeaves![0].offsets = [];
    data.leaveApplications = [newApplication(wang, addDays(START, 2), '')];
    expect(processApplications(data, data.currentRoundId).data.leaveApplications![0].reason).toContain('长假');
  });
});

describe('问题3 跨轮连续上班', () => {
  const works = ['3-1', '3-3', '3', '3-1'];

  it('下一轮还没生成：锁行的人按自己这一行推算', () => {
    const data = blankData();
    data.people.find((p) => p.name === '张敏')!.status = 'noRotate';
    works.forEach((s, i) => put(data, '张敏', i, s)); // 每轮开头连上 4 天
    put(data, '张敏', 12, '3-3');
    const ctx = buildRuleContext(data);
    const set = { personId: pid(data, '张敏'), date: ctx.dates[13], from: ctx.cells[cellKey(pid(data, '张敏'), ctx.dates[13])], to: shift(data, '3-3'), role: 'manual' as const };
    const v = checkChanges(ctx, [set]).hard.find((x) => x.ruleId === 'consecutive')!;
    expect(v.message).toContain('连续上班 6 天');
    expect(v.message).toContain('按滚动推算的下一轮头 4 天');
  });

  it('下一轮还没生成：滚动的人按下一轮要接的那一行推算；改那一行也会查到他', () => {
    const data = blankData();
    // 级别1 顺序：张敏、王磊、刘洋、陈静、杨帆。人往下挪一行，最后的杨帆接第一行（张敏的行）
    works.forEach((s, i) => put(data, '张敏', i, s));
    put(data, '杨帆', 12, '3-3');
    const ctx = buildRuleContext(data);
    const set = (name: string, day: number, s: string) => ({ personId: pid(data, name), date: ctx.dates[day], from: ctx.cells[cellKey(pid(data, name), ctx.dates[day])], to: shift(data, s), role: 'manual' as const });
    expect(checkChanges(ctx, [set('杨帆', 13, '3-3')]).hard.map((v) => v.ruleId)).toContain('consecutive');
    expect(checkChanges(ctx, [set('张敏', 13, '3-3')]).hard.map((v) => v.ruleId)).not.toContain('consecutive');
    put(data, '杨帆', 13, '3-3');
    put(data, '张敏', 0, '休');
    const ctx2 = buildRuleContext(data);
    const r = checkChanges(ctx2, [{ ...set('张敏', 0, '3-1'), from: shift(data, '休') }]).hard.filter((v) => v.ruleId === 'consecutive');
    expect(r.map((v) => v.personId)).toEqual([pid(data, '杨帆')]);
  });

  it('下一轮已经生成：按实际排班；夜班、帮夜不计入', () => {
    const data = blankData();
    put(data, '张敏', 12, '3-3');
    put(data, '张敏', 13, '3-1');
    const { round } = generateNextRound(data, { useModified: true });
    data.rounds.push(round);
    const next = roundDates(round.startDate, 14);
    works.forEach((s, i) => (round.base[cellKey(pid(data, '张敏'), next[i])] = shift(data, s)));
    const consecutive = () => evaluate(buildRuleContext(data)).filter((v) => v.ruleId === 'consecutive');
    expect(consecutive()[0].message).toContain('下一轮头 4 天');
    round.base[cellKey(pid(data, '张敏'), next[0])] = shift(data, '夜1');
    expect(consecutive()).toEqual([]);
  });
});

describe('问题4 规则', () => {
  it('老规则升级：连上 5 天、3-6 和 3-8 合并成各最多 1 个、周末不上 4-4 和 Z', () => {
    const data = createSeedData();
    data.revision = 4;
    data.rules = [
      { id: 'consecutive', type: 'maxConsecutiveWork', enabled: true, severity: 'hard', days: 4, exemptNight: true },
      { id: 'limit3-6', type: 'roundGroupLimit', enabled: true, severity: 'hard', shifts: ['3-6'], max: 1 },
      { id: 'limit3-8', type: 'roundGroupLimit', enabled: true, severity: 'hard', shifts: ['3-8'], max: 1 },
      { id: 'noWeekend3-2', type: 'noShiftOnWeekday', enabled: true, severity: 'hard', shift: '3-2、3-4、3-5、3-7、D', weekdays: [0, 6] },
    ];
    const rules = getRules(upgradeData(data));
    const text = (id: string) => describeRule(rules.find((r) => r.id === id)!);
    expect(rules.find((r) => r.id === 'consecutive')).toMatchObject({ days: 5 });
    expect(text('limitEach1')).toBe('3-6、3-8 每人每轮各最多 1 个');
    expect(rules.some((r) => r.id === 'limit3-6' || r.id === 'limit3-8')).toBe(false);
    expect(text('noWeekend3-2')).toBe('周六、周日不上 3-2、3-4、3-5、3-7、D、4-4、Z');
    // 用户自己改过的天数不动
    data.rules[0] = { id: 'consecutive', type: 'maxConsecutiveWork', enabled: true, severity: 'hard', days: 3, exemptNight: true };
    expect(getRules(upgradeData(data)).find((r) => r.id === 'consecutive')).toMatchObject({ days: 3 });
  });

  it('3-6 和 3-8 各 1 个不违规，同一种 2 个才违规', () => {
    const data = blankData();
    put(data, '张敏', 1, '3-6');
    put(data, '张敏', 4, '3-8');
    const hits = () => evaluate(buildRuleContext(data)).filter((v) => v.ruleId === 'limitEach1');
    expect(hits()).toEqual([]);
    put(data, '张敏', 8, '3-8');
    expect(hits().map((v) => v.message)).toEqual(['3-8 本轮 2 个（最多 1 个）']);
  });

  it('Z菌、Z破 视为 Z：当天有 Z破 就不算漏 Z，再排 Z 要和他换，周末也不能上', () => {
    const data = blankData();
    put(data, '赵琳', 1, 'Z破');
    put(data, '孙浩', 1, '2(1)');
    const ctx = buildRuleContext(data);
    expect(dayStats(ctx, ctx.dates[1]).missing).not.toContain('Z');
    expect(dayStats(ctx, ctx.dates[2]).missing).toContain('Z');
    expect(sameDayChange(ctx, data.people.find((p) => p.name === '孙浩')!, ctx.dates[1], data.shifts.find((s) => s.name === 'Z')!).kind).not.toBe('free');
    const r = checkChanges(ctx, [{ personId: pid(data, '赵琳'), date: ctx.dates[5], from: shift(data, '休'), to: shift(data, 'Z菌'), role: 'manual' }]);
    expect(r.hard.map((v) => v.ruleId)).toContain('noWeekend3-2');
  });
});

describe('问题5 补记扣假和补休', () => {
  it('没对上的格子一直标出来，直到改好；补休雯这类自动对到同事', () => {
    const data = blankData();
    for (const p of data.people) data.leaveQuota = { ...data.leaveQuota, [p.id]: Object.fromEntries([...defaultLeaveYear(2026).types.map((t) => [t.id, 0]), ['2026:annual', 0]]) };
    put(data, '张敏', 1, { shiftId: sid(data, '调休'), text: '调休王' });
    put(data, '张敏', 2, { shiftId: sid(data, '补休'), text: '补休磊' });
    const r = planLinkLeaves(data);
    expect(r.left).toEqual([{ personId: pid(data, '张敏'), date: addDays(START, 1) }]);
    expect(r.changes.map((c) => c.to)).toEqual([{ shiftId: sid(data, '补休'), text: '补休磊', comp: { ownerId: pid(data, '王磊') } }]);
    data.changes.push(makeChangeSet(data.currentRoundId, 'fillLeave', 't', r.changes));
    const key = cellKey(pid(data, '张敏'), addDays(START, 1));
    expect(unlinkedLeaves(data, currentCells(data))).toEqual(new Set([key]));
    data.changes.push(makeChangeSet(data.currentRoundId, 'manual', 't', [{ personId: pid(data, '张敏'), date: addDays(START, 1), from: null, to: leaveCell(data, compOption(data, pid(data, '陈静'), '')), role: 'manual' }]));
    expect(unlinkedLeaves(data, currentCells(data)).size).toBe(0);
    expect(at(data, '张敏', 1)).toBe('补休静');
  });

  it('补休可以登记明细（婚假、丧假），不扣法定假和年假', () => {
    const data = blankData();
    const before = computeBalances(data, '2026-12-06').get(pid(data, '张敏'))!.total;
    put(data, '张敏', 3, leaveCell(data, compOption(data, '', '婚假')));
    expect(at(data, '张敏', 3)).toBe('补休');
    expect(compUses(data)).toMatchObject([{ userId: pid(data, '张敏'), ownerId: null, detail: '婚假' }]);
    expect(computeBalances(data, '2026-12-06').get(pid(data, '张敏'))!.total).toBe(before);
  });
});

describe('问题7 / 第 62 项 重置和预支', () => {
  it('默认只有年休假重置；法定假一直能用，新年度里算往年结转', () => {
    const data = blankData('2027-02-15');
    data.leaveQuota = { [pid(data, '张敏')]: { ...Object.fromEntries(defaultLeaveYear(2026).types.map((t) => [t.id, t.name === '国庆3' ? 1 : 0])), '2026:annual': 2 } };
    // 2026 年已经在用（存过设置）
    data.leaveConfig = { ...getLeaveConfig(data), years: [defaultLeaveYear(2026)] };
    const ids = (date: string) => new LeaveBook(data).available(pid(data, '张敏'), date).map((o) => o.ref!.typeId);
    expect(ids('2027-02-19')).toEqual(expect.arrayContaining(['2026:national3', '2026:annual']));
    expect(ids('2027-02-20')).toContain('2026:national3');
    expect(ids('2027-02-20')).not.toContain('2026:annual');
    expect(computeBalances(data, '2027-02-25').get(pid(data, '张敏'))).toMatchObject({ carriedStatutory: 1, carried: 1 });

    // 两种都可以分别改
    data.leaveConfig.years[0] = { ...data.leaveConfig.years[0], annualReset: false, statutoryReset: true, statutoryResetDate: '2027-02-18' };
    expect(ids('2027-02-18')).not.toContain('2026:national3');
    expect(ids('2027-03-01')).toContain('2026:annual');
  });

  it('预支列出以后所有还没到的法定假', () => {
    const data = blankData('2026-04-27');
    const system = new LeaveBook(data).system(pid(data, '张敏'), '2026-04-28');
    expect(system.slice(0, 7).map((o) => o.text)).toEqual(['借五一1', '借五一2', '借端午', '借中秋', '借国庆1', '借国庆2', '借国庆3']);
    expect(system.length).toBeGreaterThan(15); // 还有下一年的
    expect(system[system.length - 1].label).toBe('欠医院 1 天');
  });
});
