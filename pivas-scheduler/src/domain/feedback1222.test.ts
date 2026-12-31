import { describe, expect, it } from 'vitest';
import { newApplication, processApplications } from './applications';
import { checkLeaveRequest, isFixedCell } from './cellLock';
import { roundDates } from './dates';
import { dayStats, headerCount } from './dayStats';
import { computeBalances, defaultLeaveYear, getLeaveConfig, LeaveBook, leaveCell, planFillBlanks, planLinkLeaves } from './leave';
import type { LeaveOption } from './leave';
import { findLeavePlans } from './plans';
import { buildRuleContext, describeRule, getRules } from './rulesEngine';
import { currentCells, makeChangeSet } from './schedule';
import { createSeedData } from './seed';
import type { AppData, CellRole, CellValue } from './types';
import { cellKey } from './types';
import { upgradeData } from './upgrade';

// 12/22 用户反馈

const sid = (data: AppData, name: string) => data.shifts.find((s) => s.name === name)!.id;
const pid = (data: AppData, name: string) => data.people.find((p) => p.name === name)!.id;

// 一轮从 startDate 开始，所有人每天都休；再按需要改
function blankData(startDate: string): AppData {
  const data = createSeedData();
  const round = data.rounds[0];
  round.startDate = startDate;
  round.base = {};
  for (const p of data.people) for (const d of roundDates(startDate, 14)) round.base[cellKey(p.id, d)] = { shiftId: sid(data, '休') };
  return data;
}
const put = (data: AppData, name: string, date: string, v: CellValue) => (data.rounds[0].base[cellKey(pid(data, name), date)] = v);
const change = (data: AppData, name: string, date: string, to: CellValue, role: CellRole = 'manual') =>
  data.changes.push(makeChangeSet(data.currentRoundId, 'manual', 't', [{ personId: pid(data, name), date, from: null, to, role }]));
const quota = (data: AppData, name: string, statutory: string[], annual: number, year = '2026') => {
  const types = defaultLeaveYear(Number(year)).types;
  data.leaveQuota = {
    ...data.leaveQuota,
    [pid(data, name)]: { ...data.leaveQuota?.[pid(data, name)], ...Object.fromEntries(types.map((t) => [t.id, statutory.includes(t.name) ? 1 : 0])), [`${year}:annual`]: annual },
  };
};

describe('假期年度', () => {
  it('全年 13 天法定假，按需求里的顺序；第二年元宵节重置', () => {
    const y = defaultLeaveYear(2026);
    expect(y.types.map((t) => t.name)).toEqual(['元旦', '春节1', '春节2', '春节3', '春节4', '清明', '五一1', '五一2', '端午', '中秋', '国庆1', '国庆2', '国庆3']);
    expect(y.resetDate).toBe('2027-02-20');
    expect(defaultLeaveYear(2027).types.map((t) => t.date).slice(0, 6)).toEqual(['2027-01-01', '2027-02-05', '2027-02-06', '2027-02-07', '2027-02-08', '2027-04-05']);
  });

  it('改过的名称沿用到新一年，日期换成新一年的', () => {
    const data = blankData('2026-12-28');
    const config = getLeaveConfig(data);
    const y = config.years.find((x) => x.id === '2026')!;
    y.types[0] = { ...y.types[0], name: '新年', text: '补新年' };
    data.leaveConfig = { ...config, years: [y] };
    const next = getLeaveConfig(data).years.find((x) => x.id === '2027')!;
    expect(next.types[0]).toMatchObject({ id: '2027:yuandan', name: '新年', text: '补新年', date: '2027-01-01' });
  });
});

describe('扣减顺序', () => {
  // 需求里的例子：2027-02-18 申请，2026 年还剩元旦、春节1~4；2027 年的假先设成 0 只看 2026 年
  const setup = () => {
    const data = blankData('2027-02-08');
    for (const p of data.people) quota(data, p.name, [], 0, '2027');
    quota(data, '张敏', ['元旦', '春节1', '春节2', '春节3', '春节4'], 2);
    return data;
  };
  const texts = (o: LeaveOption[]) => o.map((x) => x.text);

  it('先用日期最早的法定假，再用年休假（写“调休”）', () => {
    const data = setup();
    const book = new LeaveBook(data);
    expect(texts(book.available(pid(data, '张敏'), '2027-02-18'))).toEqual(['补元旦', '补春节1', '补春节2', '补春节3', '补春节4', '调休']);
    quota(data, '张敏', [], 2);
    expect(new LeaveBook(data).next(pid(data, '张敏'), '2027-02-18')).toMatchObject({ text: '调休', ref: { typeId: '2026:annual' } });
  });

  it('待处理的申请先占用：第一条补元旦，下一条自动变成补春节1；拒绝后退回', () => {
    const data = setup();
    const p = pid(data, '张敏');
    const first = new LeaveBook(data).next(p, '2027-02-18')!;
    data.leaveApplications = [newApplication(p, '2027-02-18', first.text, first.ref!)];
    expect(new LeaveBook(data).next(p, '2027-02-19')!.text).toBe('补春节1');
    expect(computeBalances(data, '2027-02-19', '2026').get(p)!.statutoryLeft).toBe(4);
    // 当天本来就是休：拒绝，假退回
    const r = processApplications(data, data.currentRoundId);
    expect(r.data.leaveApplications![0].status).toBe('rejected');
    expect(computeBalances(r.data, '2027-02-19', '2026').get(p)!.statutoryLeft).toBe(5);
  });

  it('重置日当天起，上一年的假不能再用；还没到日子的法定假也不能用', () => {
    const data = setup();
    expect(new LeaveBook(data).next(pid(data, '张敏'), '2027-02-20')).toBeNull();
    const d2 = blankData('2026-04-27');
    const names = texts(new LeaveBook(d2).available(pid(d2, '张敏'), '2026-05-02'));
    expect(names).toContain('补五一1');
    expect(names).not.toContain('补五一2');
  });

  it('借同事的假：休的是申请人，扣的是同事；格子写“补国＋名字最后一个字”', () => {
    const data = setup();
    quota(data, '张敏', [], 0);
    quota(data, '王磊', ['国庆1'], 1);
    const zhang = pid(data, '张敏');
    const wang = pid(data, '王磊');
    const book = new LeaveBook(data);
    expect(book.next(zhang, '2027-02-18')).toBeNull();
    const lend = book.available(wang, '2027-02-18', zhang);
    expect(texts(lend)).toEqual(['补国磊', '调休磊']);
    change(data, '张敏', '2027-02-18', leaveCell(data, lend[0]));
    const b = computeBalances(data, '2027-02-19', '2026');
    expect(b.get(wang)).toMatchObject({ statutoryLeft: 0, lent: 1 });
    expect(b.get(zhang)).toMatchObject({ statutoryLeft: 0, borrowed: 1, total: 0 });
  });

  it('向系统借：预支以后的法定假，合计变成负数；到了日子就还上', () => {
    const data = blankData('2026-04-27');
    quota(data, '张敏', ['国庆1'], 0);
    const zhang = pid(data, '张敏');
    const o = new LeaveBook(data).system(zhang, '2026-04-28')[0];
    expect(o).toMatchObject({ text: '借国庆1', ref: { mode: 'system', typeId: '2026:national1' } });
    change(data, '张敏', '2026-04-28', leaveCell(data, o));
    expect(computeBalances(data, '2026-05-10').get(zhang)).toMatchObject({ owed: 1, total: -1 });
    expect(computeBalances(data, '2026-10-05').get(zhang)).toMatchObject({ owed: 0, statutoryLeft: 0, total: 0 });
    expect(new LeaveBook(data).next(zhang, '2026-11-01')).toBeNull(); // 预支过的不能再用一次
  });
});

describe('空白格自动填入假期', () => {
  it('按顺序填，填完为止；改成上班后假期退回，后面可以再用', () => {
    const data = blankData('2026-11-23');
    const dates = roundDates('2026-11-23', 14);
    for (const p of data.people) quota(data, p.name, [], 0);
    quota(data, '张敏', ['国庆3'], 1);
    const zhang = pid(data, '张敏');
    for (const d of dates.slice(0, 3)) put(data, '张敏', d, null);
    const fill = planFillBlanks(data);
    expect(fill.changes.map((c) => c.to && 'shiftId' in c.to && (c.to.text ?? '调休'))).toEqual(['补国庆3', '调休']);
    expect(fill.left).toEqual([{ personId: zhang, date: dates[2] }]);
    data.changes.push(makeChangeSet(data.currentRoundId, 'fillLeave', 't', fill.changes));
    expect(computeBalances(data, dates[13]).get(zhang)!.total).toBe(0);
    change(data, '张敏', dates[0], { shiftId: sid(data, '3-1') });
    expect(computeBalances(data, dates[13]).get(zhang)).toMatchObject({ statutoryLeft: 1, total: 1 });
  });

  it('当天是空白格的调休申请直接通过，不用顶班', () => {
    const data = blankData('2026-11-23');
    put(data, '张敏', '2026-11-24', null);
    data.leaveApplications = [newApplication(pid(data, '张敏'), '2026-11-24', '')];
    const r = processApplications(data, data.currentRoundId);
    expect(r.approved).toBe(1);
    expect(currentCells(r.data)[cellKey(pid(data, '张敏'), '2026-11-24')]).toMatchObject({ leave: { typeId: '2026:yuandan' } });
  });

  it('导入的“补国庆”“调休”“补国磊”按文字补记扣假，补休不扣', () => {
    const data = blankData('2026-11-23');
    const dates = roundDates('2026-11-23', 14);
    const leave = sid(data, '调休');
    put(data, '张敏', dates[0], { shiftId: leave, text: '补国庆' });
    put(data, '张敏', dates[1], { shiftId: leave });
    put(data, '张敏', dates[2], { shiftId: leave, text: '补国磊' });
    put(data, '张敏', dates[3], { shiftId: sid(data, '补休') });
    const r = planLinkLeaves(data);
    expect(r.left).toEqual([]);
    expect(r.changes.map((c) => c.to && 'shiftId' in c.to && c.to.leave)).toEqual([
      { ownerId: pid(data, '张敏'), typeId: '2026:national1', mode: 'own' },
      { ownerId: pid(data, '张敏'), typeId: '2026:annual', mode: 'own' },
      { ownerId: pid(data, '王磊'), typeId: '2026:national1', mode: 'colleague' },
    ]);
  });
});

describe('禁调班次和主动 / 被动', () => {
  const day = '2026-11-24';
  it('3-6、夜班排好后锁住；被动接到的可以调休和换班', () => {
    const data = blankData('2026-11-23');
    put(data, '张敏', day, { shiftId: sid(data, '3-6') });
    put(data, '王磊', day, { shiftId: sid(data, '夜1') });
    put(data, '刘洋', day, { shiftId: sid(data, '3-1') });
    let ctx = buildRuleContext(data);
    expect(isFixedCell(ctx, pid(data, '张敏'), day)).toBe(true);
    expect(isFixedCell(ctx, pid(data, '王磊'), day)).toBe(true);
    expect(isFixedCell(ctx, pid(data, '刘洋'), day)).toBe(false);
    expect(checkLeaveRequest(ctx, pid(data, '张敏'), day).hard).toHaveLength(1);
    change(data, '张敏', day, { shiftId: sid(data, '3-6') }, 'cover');
    ctx = buildRuleContext(data);
    expect(isFixedCell(ctx, pid(data, '张敏'), day)).toBe(false);
    expect(checkLeaveRequest(ctx, pid(data, '张敏'), day).hard).toEqual([]);
  });

  it('主动申请过调休的不能再申请；被动接班的能申请，也能出现在后面的方案里', () => {
    const data = blankData('2026-11-23');
    const [zhang, wang, liu] = ['张敏', '王磊', '刘洋'].map((n) => pid(data, n));
    put(data, '张敏', day, { shiftId: sid(data, '3-1') });
    put(data, '王磊', day, { shiftId: sid(data, '调休') });
    put(data, '刘洋', day, { shiftId: sid(data, '3-2') });
    put(data, '陈静', day, { shiftId: sid(data, '调休') });
    const plan = findLeavePlans({ ctx: buildRuleContext(data), requesterId: zhang, dayIndex: 1, leaveShiftId: sid(data, '调休') }).plans.find((p) => p.steps.length === 1 && p.steps[0].personId === wang)!;
    data.changes.push(makeChangeSet(data.currentRoundId, 'leave', 't', plan.changes));
    const ctx = buildRuleContext(data);
    expect(checkLeaveRequest(ctx, zhang, day).hard[0]).toContain('已经申请过');
    expect(checkLeaveRequest(ctx, wang, day).hard).toEqual([]);
    const second = findLeavePlans({ ctx, requesterId: liu, dayIndex: 1, leaveShiftId: sid(data, '调休') });
    expect(second.plans.some((p) => p.steps.some((s) => s.personId === wang))).toBe(true);
    expect(second.plans.every((p) => p.changes.every((c) => c.personId !== zhang))).toBe(true);
  });
});

describe('规则和每天统计', () => {
  it('老数据升级后带上新的个数限制，紧跟在原来那条后面；描述改成“不上”', () => {
    const data = createSeedData();
    data.revision = 3;
    data.rules = getRules(data)
      .filter((r) => r.id !== 'limit3457' && r.id !== 'limitEach1')
      .map((r) => (r.id === 'noLeave34567' && r.type === 'noLeaveShift' ? { ...r, shifts: ['3-4', '3-5', '3-6', '3-7'] } : r));
    const rules = getRules(upgradeData(data));
    const ids = rules.map((r) => r.id);
    expect(ids.slice(ids.indexOf('limit34567'), ids.indexOf('limit34567') + 3)).toEqual(['limit34567', 'limit3457', 'limitEach1']);
    expect(rules.find((r) => r.id === 'noLeave34567')).toMatchObject({ shifts: ['3-4', '3-5', '3-6', '3-7', '夜1', '夜2', '帮夜'] });
    expect(describeRule(rules.find((r) => r.id === 'bangyeSunday')!)).toBe('周日不上 帮夜');
    expect(describeRule(rules.find((r) => r.id === 'limitEach1')!)).toBe('3-6、3-8 每人每轮各最多 1 个');
  });

  it('按 2 / 3 / 4 / 字母统计人数，列出漏排的班；周末不排的班不算漏', () => {
    const data = blankData('2026-11-23');
    put(data, '张敏', '2026-11-24', { shiftId: sid(data, '3-1') });
    put(data, '王磊', '2026-11-24', { shiftId: sid(data, '3-6') });
    put(data, '何蕾', '2026-11-24', { shiftId: sid(data, 'A') });
    const ctx = buildRuleContext(data);
    const s = dayStats(ctx, '2026-11-24');
    expect(s.total).toBe(3);
    expect(s.groups.find((g) => g.key === '3')).toMatchObject({ count: 2, shifts: [{ name: '3-1', people: ['张敏'] }, { name: '3-6', people: ['王磊'] }] });
    expect(s.missing).toContain('3-2');
    expect(s.missing).not.toContain('3-6');
    expect(s.wrongCount).toEqual(['3-1 1 人（应 2 人）']);
    expect(dayStats(ctx, '2026-11-28').missing).not.toContain('3-2');
    expect(headerCount(ctx, '2026-11-24')).toBe(1); // 3-6 不算
  });
});
