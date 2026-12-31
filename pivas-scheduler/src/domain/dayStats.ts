import { parseDate } from './dates';
import type { RuleContext } from './rulesEngine';
import { getRules, headcountLimits, isWork, limitOn, ruleNamer, splitShiftNames } from './rulesEngine';
import type { DateStr } from './types';
import { LONG_LEAVE_TEXT } from './longLeaveDates';
import { cellKey } from './types';

// 某一天的班次统计：按 2、3、4、字母、夜班分组，列出每个班几个人，以及哪些班漏了

export interface DayShift {
  name: string;
  people: string[];
}

export interface DayGroup {
  key: string;
  label: string;
  count: number; // 上班人数
  shifts: DayShift[];
  missing: string[]; // 当天没人上的班次
}

export interface DayStats {
  total: number; // 上班总人数
  groups: DayGroup[];
  missing: string[];
  wrongCount: string[]; // 人数超过或不够规则要求的
  custom: DayShift[]; // 手填的内容（机动、外出培训…），不计入上班人数
  blank: string[]; // 空白格的人
}

const GROUPS: { key: string; label: string; test: RegExp }[] = [
  { key: '2', label: '2 开头', test: /^2/ },
  { key: '3', label: '3 开头', test: /^3/ },
  { key: '4', label: '4 开头', test: /^4/ },
  { key: 'letter', label: '字母班', test: /^[A-Za-z]/ },
  { key: 'other', label: '夜班及其他', test: /./ },
];

const norm = (name: string) => name.replace(/\s+/g, '');

export function dayStats(ctx: RuleContext, date: DateStr): DayStats {
  const rules = getRules(ctx.data);
  const namer = ruleNamer(rules);
  const byShift = new Map<string, string[]>();
  const aliased = new Map<string, number>(); // Z破 视为 Z：当天有 Z破 就不算漏了 Z
  const custom = new Map<string, string[]>();
  const blank: string[] = [];
  const add = (m: Map<string, string[]>, k: string, v: string) => m.set(k, [...(m.get(k) ?? []), v]);
  for (const p of ctx.people) {
    const v = ctx.onLeave.has(cellKey(p.id, date)) ? { custom: LONG_LEAVE_TEXT } : ctx.cells[cellKey(p.id, date)] ?? null;
    if (v === null) blank.push(p.name);
    else if ('custom' in v) add(custom, v.custom, p.name);
    else {
      const s = ctx.shiftsById.get(v.shiftId) ?? null;
      if (!isWork(s)) continue;
      add(byShift, norm(s!.name), p.name);
      if (namer(s!) !== norm(s!.name)) aliased.set(namer(s!), (aliased.get(namer(s!)) ?? 0) + 1);
    }
  }

  // 应该有人上的班：设了每天人数规则、当天又没有被“周几不上”排除的班次
  const day = parseDate(date).getDay();
  const notToday = new Set(rules.flatMap((r) => (r.enabled && r.type === 'noShiftOnWeekday' && r.weekdays.includes(day) ? splitShiftNames(r.shift).map(norm) : [])));
  const known = new Set(ctx.data.shifts.filter((s) => !s.deleted).map((s) => norm(s.name)));
  const missing = new Set<string>();
  const wrongCount: string[] = [];
  for (const limit of headcountLimits(rules)) {
    const name = norm(limit.shift);
    const { min, max } = limitOn(limit, date);
    const n = (byShift.get(name)?.length ?? 0) + (aliased.get(name) ?? 0);
    if (!known.has(name) || notToday.has(name) || max <= 0) continue;
    if (n === 0) missing.add(name);
    else if (n < min || n > max) wrongCount.push(`${name} ${n} 人（应 ${min === max ? min : `${min}~${max}`} 人）`);
  }

  const order = new Map([...ctx.data.shifts].sort((a, b) => a.order - b.order).map((s, i) => [norm(s.name), i]));
  const sorted = (names: string[]) => names.sort((a, b) => (order.get(a) ?? 999) - (order.get(b) ?? 999));
  const groupOf = (name: string) => GROUPS.find((g) => g.test.test(name))!.key;
  const groups = GROUPS.map((g) => {
    const names = sorted(Array.from(byShift.keys()).filter((n) => groupOf(n) === g.key));
    const shifts = names.map((name) => ({ name, people: byShift.get(name)! }));
    return {
      key: g.key,
      label: g.label,
      count: shifts.reduce((n, s) => n + s.people.length, 0),
      shifts,
      missing: sorted(Array.from(missing).filter((n) => groupOf(n) === g.key)),
    };
  });
  return {
    total: groups.reduce((n, g) => n + g.count, 0),
    groups,
    missing: groups.flatMap((g) => g.missing),
    wrongCount,
    custom: Array.from(custom, ([name, people]) => ({ name, people })),
    blank,
  };
}

// 排班表表头星期后面的数字：当天 3 开头的班次人数，3-6 不算（和原来的排班软件一致）
export function headerCount(ctx: RuleContext, date: DateStr): number {
  return ctx.people.filter((p) => {
    if (ctx.onLeave.has(cellKey(p.id, date))) return false;
    const v = ctx.cells[cellKey(p.id, date)];
    const name = v && 'shiftId' in v ? norm(ctx.shiftsById.get(v.shiftId)?.name ?? '') : '';
    return name.startsWith('3') && name !== '3-6';
  }).length;
}
