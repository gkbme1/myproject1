import { addDays, parseDate, roundDates } from './dates';
import { cellLastRole, currentCells, getRound } from './schedule';
import type { AppData, CellChange, CellRole, CellValue, DateStr, Person, PersonId, RuleConfig, RuleSeverity, Round, ShiftType } from './types';
import { cellKey } from './types';
import { isHiddenIn, isLongLeaveCell, longLeaveOn } from './longLeaveDates';
import { rotationOwners } from './rounds';

// 排班规则引擎。所有改班操作（手工改班、调休联动、还班）都用 checkChanges 判断
// "这次改动有没有新增违规"：排班表里本来就存在的问题不算在这次改动头上。

// 每天 0~1 人的班次
export const ONE_PER_DAY_SHIFTS = [
  '2(1)', '2(2)', '2(3)', '2(4)', '2(5)', '2(6)',
  '3*', '3*-1', '3-2', '3-4', '3-5', '3-6', '3-7',
  '4-1', '4-2', '4-3', '4-4', '4-5',
  'Z', 'A', 'B', 'C', 'D', 'T',
  '夜1', '夜2', '帮夜',
];

// 周六、周日不上的班次
export const WEEKEND_OFF_SHIFTS = ['3-2', '3-4', '3-5', '3-7', 'D', '4-4', 'Z'];

export const DEFAULT_RULES: RuleConfig[] = [
  { id: 'consecutive', type: 'maxConsecutiveWork', enabled: true, severity: 'hard', days: 5, exemptNight: true },
  { id: 'restAfterNight', type: 'restAfterNight', enabled: true, severity: 'hard' },
  { id: 'bangyeSunday', type: 'noShiftOnWeekday', enabled: true, severity: 'hard', shift: '帮夜', weekdays: [0] },
  { id: 'limit34567', type: 'roundGroupLimit', enabled: true, severity: 'hard', shifts: ['3-4', '3-5', '3-6', '3-7'], max: 2 },
  { id: 'limit3457', type: 'roundGroupLimit', enabled: true, severity: 'hard', shifts: ['3-4', '3-5', '3-7'], max: 1 },
  { id: 'limitEach1', type: 'roundEachLimit', enabled: true, severity: 'hard', shifts: ['3-6', '3-8'], max: 1 },
  { id: 'limitAT', type: 'comboLimit', enabled: true, severity: 'hard', items: [{ shift: 'A', max: 3 }, { shift: 'T', max: 3 }], totalMax: 5 },
  { id: 'nightWeek', type: 'nightWholeWeek', enabled: true, severity: 'soft', shifts: ['夜1', '夜2'] },
  { id: 'restDays', type: 'minRestDays', enabled: true, severity: 'soft', normal: 4, withShift: '帮夜', withShiftDays: 5 },
  // 每天人数：3 每天 1~3 人；3-1、3-3、3-8 每天 2 人；其余上班的班次每天 0~1 人
  // （留 0 的缺口：3-2 周末不排、周日不排帮夜等，避免规则互相矛盾）
  { id: 'count3', type: 'dailyHeadcount', enabled: true, severity: 'soft', shift: '3', min: 1, max: 3 },
  { id: 'countEach2', type: 'dailyHeadcountEach', enabled: true, severity: 'soft', shifts: ['3-1', '3-3', '3-8'], min: 2, max: 2 },
  {
    id: 'countEach0-1',
    type: 'dailyHeadcountEach',
    enabled: true,
    severity: 'soft',
    shifts: ONE_PER_DAY_SHIFTS,
    min: 0,
    max: 1,
  },
  { id: 'noWeekend3-2', type: 'noShiftOnWeekday', enabled: true, severity: 'hard', shift: WEEKEND_OFF_SHIFTS.join('、'), weekdays: [6, 0] },
  { id: 'noLeaveWeekend', type: 'noLeaveOnWeekday', enabled: true, severity: 'hard', weekdays: [6, 0] },
  { id: 'noLeave34567', type: 'noLeaveShift', enabled: true, severity: 'hard', shifts: ['3-4', '3-5', '3-6', '3-7', '夜1', '夜2', '帮夜'] },
  // 3-4~3-7 已经不能调休，不需要跨天换班
  { id: 'balanceSwap', type: 'balanceSwap', enabled: true, severity: 'hard', shifts: ['A', 'T', '3-8'] },
  { id: 'lockRest', type: 'lockRest', enabled: true, severity: 'hard' },
  { id: 'aliasZ', type: 'shiftAlias', enabled: true, severity: 'hard', shifts: ['Z菌', 'Z破'], shift: 'Z' },
];

// 只影响调休联动、本身不检查排班表的规则：规则页里不显示“拦截 / 只提示”
export const BEHAVIOR_RULE_TYPES: RuleConfig['type'][] = ['balanceSwap', 'lockRest', 'shiftAlias'];

// 找方案时会反复用到，算过的记下来
const normed = new Map<string, string>();
const norm = (name: string): string => {
  let v = normed.get(name);
  if (v === undefined) {
    if (normed.size > 5000) normed.clear();
    normed.set(name, (v = name.replace(/\s+/g, '')));
  }
  return v;
};

// 规则里填的班次文字拆成列表：“3-2、3-4，D” → ['3-2', '3-4', 'D']
export function splitShiftNames(text: string): string[] {
  return text
    .split(/[、,，;；\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

const weekdays = new Map<DateStr, number>();
function weekdayOf(date: DateStr): number {
  let d = weekdays.get(date);
  if (d === undefined) {
    if (weekdays.size > 2000) weekdays.clear();
    weekdays.set(date, (d = parseDate(date).getDay()));
  }
  return d;
}

const isWeekend = (date: DateStr) => {
  const d = weekdayOf(date);
  return d === 0 || d === 6;
};

const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
// 描述里按周一到周日的顺序写
const weekdayText = (days: number[]) => [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((w) => WEEKDAY_NAMES[w]);

// 读取规则，并把老版本存下来的规则升级成新写法：
// - 原来分开的“A 每轮最多 3 个”“T 每轮最多 3 个”合并成一条 A≤3、T≤3、A+T≤5，避免 A+T 排到 6 个
// - 新版本新增的默认规则（老数据里没有的）自动加上
export function getRules(data: AppData): RuleConfig[] {
  if (!data.rules) return DEFAULT_RULES;
  return upgradeRules(data.rules);
}

// 已删除或合并掉的规则：3(10) 的规则；分开写的每天人数规则合并进 countEach2 / countEach0-1
const REMOVED_RULE_IDS = [
  'count3(10)',
  '3(10)alternate',
  'count3-1',
  'count3-3',
  'count3-8',
  'count2(3)',
  'count2(4)',
  'count2(5)',
  'count2(6)',
  'count3-2',
  'count4-5',
];

export function upgradeRules(saved: RuleConfig[]): RuleConfig[] {
  let rules = [...saved];
  const ids = new Set(rules.map((r) => r.id));
  if (!ids.has('limitAT') && (ids.has('limitA') || ids.has('limitT'))) {
    const old = (id: string) => rules.find((r) => r.id === id && r.type === 'roundGroupLimit') as Extract<RuleConfig, { type: 'roundGroupLimit' }> | undefined;
    const a = old('limitA');
    const t = old('limitT');
    const combo: RuleConfig = {
      id: 'limitAT',
      type: 'comboLimit',
      enabled: true,
      severity: 'hard',
      items: [
        { shift: 'A', max: a?.max ?? 3 },
        { shift: 'T', max: t?.max ?? 3 },
      ],
      totalMax: 5,
    };
    const at = rules.findIndex((r) => r.id === 'limitA' || r.id === 'limitT');
    rules = rules.filter((r) => r.id !== 'limitA' && r.id !== 'limitT');
    rules.splice(at, 0, combo);
    ids.add('limitAT');
  }
  // 分开的“3-6 最多 1 个”“3-8 最多 1 个”合并成一条“各最多 1 个”（要增减班次直接在这一条里改）
  if (!ids.has('limitEach1') && (ids.has('limit3-6') || ids.has('limit3-8'))) {
    const old = rules.filter((r): r is Extract<RuleConfig, { type: 'roundGroupLimit' }> => r.type === 'roundGroupLimit' && (r.id === 'limit3-6' || r.id === 'limit3-8'));
    const on = old.filter((r) => r.enabled);
    const from = on.length > 0 ? on : old;
    // 更早的数据里可能只有其中一条，缺的那条按默认补上
    const missing = ['3-6', '3-8'].filter((n) => !ids.has('limit' + n));
    const each: RuleConfig = {
      id: 'limitEach1',
      type: 'roundEachLimit',
      enabled: on.length > 0,
      severity: from.some((r) => r.severity === 'hard') ? 'hard' : 'soft',
      shifts: Array.from(new Set([...from.flatMap((r) => r.shifts), ...missing])).sort(),
      max: 1,
    };
    const at = rules.findIndex((r) => r.id === 'limit3-6' || r.id === 'limit3-8');
    rules = rules.filter((r) => r.id !== 'limit3-6' && r.id !== 'limit3-8');
    rules.splice(at, 0, each);
    ids.add('limitEach1');
  }
  // 3(10) 班次已删除，它的规则一起去掉（3-8 的规则由下面补上）
  rules = rules.filter((r) => !REMOVED_RULE_IDS.includes(r.id));
  // 新增的规则插在默认顺序里前一条的后面，相关的规则挨在一起
  DEFAULT_RULES.forEach((def, i) => {
    if (ids.has(def.id)) return;
    const prev = i > 0 ? rules.findIndex((r) => r.id === DEFAULT_RULES[i - 1].id) : -1;
    rules.splice(prev >= 0 ? prev + 1 : rules.length, 0, { ...def });
  });
  return rules;
}

function enabledRule<T extends RuleConfig['type']>(data: AppData, type: T): Extract<RuleConfig, { type: T }>[] {
  return getRules(data).filter((r): r is Extract<RuleConfig, { type: T }> => r.enabled && r.type === type);
}

// 班次在规则里的名字：Z菌、Z破 按 Z 算
export type RuleNamer = (shift: ShiftType) => string;
export function ruleNamer(rules: RuleConfig[]): RuleNamer {
  const alias = new Map<string, string>();
  for (const r of rules) if (r.enabled && r.type === 'shiftAlias' && r.shift.trim()) for (const n of r.shifts) alias.set(norm(n), norm(r.shift));
  return (s) => alias.get(norm(s.name)) ?? norm(s.name);
}
// 规则里列的班次名包不包括这个班：写本名、或写它视为的那个班都算
export function listed(names: string[] | Set<string>, shift: ShiftType, namer: RuleNamer): boolean {
  const has = (n: string) => (names instanceof Set ? names.has(n) : names.includes(n));
  return has(norm(shift.name)) || has(namer(shift));
}

// 休锁定：排好的“休”不能被拉来顶班
export function isRestLocked(data: AppData): boolean {
  return enabledRule(data, 'lockRest').length > 0;
}

// 需要跨天换班（一进一出）的班次名
export function balanceShiftNames(data: AppData): Set<string> {
  return new Set(enabledRule(data, 'balanceSwap').flatMap((r) => r.shifts.map(norm)));
}

// 不能申请调休的班次（拦截的“不能调休”规则）：这些班也不在联动里被换走
export function noLeaveShiftNames(data: AppData): Set<string> {
  return new Set(enabledRule(data, 'noLeaveShift').filter((r) => r.severity === 'hard').flatMap((r) => r.shifts.map(norm)));
}

// 数量限制类规则（每轮个数），跨天换班能把它们抵消掉
export function limitRuleIds(data: AppData): Set<string> {
  return new Set(getRules(data).filter((r) => r.type === 'roundGroupLimit' || r.type === 'roundEachLimit' || r.type === 'comboLimit').map((r) => r.id));
}

export interface LeaveRuleCheck {
  hard: string[]; // 不能申请调休的原因
  soft: string[]; // 可以调休，但要提示
}

// 能不能在这一天、这个班次申请调休（周末不能调休、3-4~3-7 不能调休 等）
export function checkLeaveRules(data: AppData, shift: ShiftType | null, date: DateStr): LeaveRuleCheck {
  const out: LeaveRuleCheck = { hard: [], soft: [] };
  const day = weekdayOf(date);
  for (const rule of getRules(data)) {
    if (!rule.enabled) continue;
    let msg = '';
    if (rule.type === 'noLeaveOnWeekday' && rule.weekdays.includes(day)) msg = `${WEEKDAY_NAMES[day]}不能申请调休`;
    if (rule.type === 'noLeaveShift' && shift && listed(rule.shifts.map(norm), shift, ruleNamer(getRules(data)))) msg = `${shift.name} 这一轮的班不能申请调休`;
    if (msg) (rule.severity === 'hard' ? out.hard : out.soft).push(msg);
  }
  return out;
}

export function describeRule(rule: RuleConfig): string {
  switch (rule.type) {
    case 'maxConsecutiveWork':
      return `不能连续上班超过 ${rule.days} 天${rule.exemptNight ? '（夜班、帮夜不计入）' : ''}`;
    case 'restAfterNight':
      return '夜班后第一天必须休息（不能夜倒早，也不能接其他白班）';
    case 'nightWholeWeek':
      return `${rule.shifts.join('、')} 要周一到周日整周连上`;
    case 'noShiftOnWeekday':
      return `${weekdayText(rule.weekdays).join('、')}不上 ${splitShiftNames(rule.shift).join('、')}`;
    case 'roundGroupLimit':
      return `${rule.shifts.join('、')} 每人每轮${rule.shifts.length > 1 ? '合计' : ''}最多 ${rule.max} 个`;
    case 'roundEachLimit':
      return `${rule.shifts.join('、')} 每人每轮${rule.shifts.length > 1 ? '各' : ''}最多 ${rule.max} 个`;
    case 'shiftAlias':
      return `${rule.shifts.join('、')} 视为 ${rule.shift}：按 ${rule.shift} 的规则约束，当天排了就算排了 ${rule.shift}`;
    case 'minRestDays':
      return `每人每轮至少休 ${rule.normal} 天；上 ${rule.withShift} 的人至少休 ${rule.withShiftDays} 天`;
    case 'dailyHeadcount':
    case 'dailyHeadcountEach': {
      const range = (min: number, max: number) => (min === max ? `${min}` : `${min}~${max}`);
      const head = rule.type === 'dailyHeadcount' ? `${rule.shift} ` : `${rule.shifts.join('、')} 各自`;
      if (!hasWeekendRange(rule)) return `${head}每天 ${range(rule.min, rule.max)} 人`;
      return `${head}周一至周五每天 ${range(rule.min, rule.max)} 人，周六、周日每天 ${range(rule.weekendMin!, rule.weekendMax!)} 人`;
    }
    case 'noConsecutiveShift':
      return `${rule.shift} 上一休一，不能连着两天上`;
    case 'comboLimit':
      return `${rule.items.map((i) => `${i.shift}≤${i.max}`).join('，')}，${rule.items.map((i) => i.shift).join('+')}≤${rule.totalMax}（每人每轮，一起判断）`;
    case 'noLeaveOnWeekday':
      return `${weekdayText(rule.weekdays).join('、')}不能申请调休`;
    case 'noLeaveShift':
      return `${rule.shifts.join('、')} 不能申请调休，也不能换班（排好后要动，先删除班次；被动接到的不限制）`;
    case 'balanceSwap':
      return `跨天换班：接了 ${rule.shifts.join('、')} 的人，自动在另一天把同样的班换给对方，保证一进一出`;
    case 'lockRest':
      return '休锁定：排好的“休”不参与调休联动，不会被拉来顶班';
  }
}

export interface Violation {
  ruleId: string;
  severity: RuleSeverity;
  personId: PersonId | null; // 每日人数这类规则不针对某个人
  dates: DateStr[]; // 涉及的日期（只含本轮）
  message: string;
  group: string; // 同一个人同一条规则（或同一天同一条规则）算一组，用来比较改动前后
  amount: number; // 超出多少，用来判断改动后是变好了还是变差了
}

export interface RuleContext {
  data: AppData;
  round: Round;
  dates: DateStr[];
  cells: Record<string, CellValue>;
  // 上一轮最后几天的排班，用来判断跨轮的连班、夜班后休息
  prevDates: DateStr[];
  prevCells: Record<string, CellValue>;
  shiftsById: Map<string, ShiftType>;
  people: Person[];
  // 下一轮开头几天，用来判断跨轮连续上班：已经生成的用实际排班；还没生成的按滚动推算（人接哪一行的班）
  next: { dates: DateStr[]; cells: Record<string, CellValue> | null; owners: Map<PersonId, PersonId>; heirs: Map<PersonId, PersonId> };
  onLeave: Set<string>; // 长假中的格子
  roles: Record<string, CellRole>; // 每个格子最近一次改动时的角色：主动调休 / 被动接班 / 手工
}

const LOOK_BACK_DAYS = 7;
const LOOK_AHEAD_DAYS = 7;

function previousRound(data: AppData, round: Round): Round | null {
  const start = parseDate(round.startDate).getTime();
  const earlier = data.rounds.filter((r) => r.id !== round.id && parseDate(r.startDate).getTime() < start);
  earlier.sort((a, b) => parseDate(b.startDate).getTime() - parseDate(a.startDate).getTime());
  return earlier[0] ?? null;
}

export function buildRuleContext(data: AppData, cells?: Record<string, CellValue>, roundId: string = data.currentRoundId): RuleContext {
  const round = getRound(data, roundId);
  const prev = previousRound(data, round);
  const prevAll = prev ? roundDates(prev.startDate, prev.days) : [];
  const dates = roundDates(round.startDate, round.days);
  const nextStart = addDays(round.startDate, round.days);
  const nextRound = data.rounds.find((r) => r.startDate === nextStart) ?? null;
  const owners = rotationOwners(data, round).owners;
  const nextDates = roundDates(nextStart, Math.min(LOOK_AHEAD_DAYS, round.days));
  const prevDates = prevAll.slice(-LOOK_BACK_DAYS);
  const onLeave = new Set<string>();
  for (const l of data.longLeaves ?? []) for (const d of [...prevDates, ...dates, ...nextDates]) if (longLeaveOn(data, l.personId, d)) onLeave.add(cellKey(l.personId, d));
  const roundPeopleIds = round.personIds ?? data.people.map((p) => p.id);
  const peopleById = new Map(data.people.map((p) => [p.id, p]));
  return {
    data,
    round,
    dates,
    next: { dates: nextDates, cells: nextRound ? currentCells(data, nextRound.id) : null, owners, heirs: new Map(Array.from(owners, ([p, o]) => [o, p])) },
    onLeave,
    cells: cells ?? currentCells(data, round.id),
    prevDates,
    prevCells: prev ? currentCells(data, prev.id) : {},
    shiftsById: new Map(data.shifts.map((s) => [s.id, s])),
    roles: cellLastRole(data, round.id),
    people: roundPeopleIds.map((id) => peopleById.get(id)).filter((p): p is Person => !!p && !isHiddenIn(data, p, dates)),
  };
}

function shiftOf(ctx: RuleContext, cells: Record<string, CellValue>, personId: string, date: DateStr): ShiftType | null {
  if (ctx.onLeave.has(cellKey(personId, date))) return null; // 长假中，还没分出去的班不算他上
  const v = cells[cellKey(personId, date)];
  return v && 'shiftId' in v ? ctx.shiftsById.get(v.shiftId) ?? null : null;
}

export function isWork(s: ShiftType | null): boolean {
  return !!s && s.category !== 'off' && s.category !== 'leave';
}

function isRest(s: ShiftType | null): boolean {
  return !!s && (s.category === 'off' || s.category === 'leave');
}

// 这个人下一轮第 i 天的班
function nextShiftOf(ctx: RuleContext, cells: Record<string, CellValue>, personId: PersonId, i: number): ShiftType | null {
  const { next } = ctx;
  if (next.cells) return shiftOf(ctx, next.cells, personId, next.dates[i]);
  if (ctx.onLeave.has(cellKey(personId, next.dates[i]))) return null;
  const v = cells[cellKey(next.owners.get(personId) ?? personId, ctx.dates[i])];
  const s = v && 'shiftId' in v ? ctx.shiftsById.get(v.shiftId) ?? null : null;
  return s?.category === 'leave' ? null : s; // 调休、补休到下一轮变成空白格
}

function evaluatePerson(ctx: RuleContext, rules: RuleConfig[], namer: RuleNamer, person: Person, cells: Record<string, CellValue>, out: Violation[]) {
  const pid = person.id;
  // 上一轮最后几天 + 本轮，统一成一串，方便跨轮判断
  const allDates = [...ctx.prevDates, ...ctx.dates];
  const offset = ctx.prevDates.length;
  const row = allDates.map((d, i) => shiftOf(ctx, i < offset ? ctx.prevCells : cells, pid, d));
  const roundRow = row.slice(offset);
  const inRound = (i: number) => i >= offset;

  for (const rule of rules) {
    if (!rule.enabled) continue;
    const base = { ruleId: rule.id, severity: rule.severity, personId: pid };
    switch (rule.type) {
      case 'maxConsecutiveWork': {
        const longDates = [...allDates, ...ctx.next.dates];
        const longRow = [...row, ...ctx.next.dates.map((_, i) => nextShiftOf(ctx, cells, pid, i))];
        let start = -1;
        for (let i = 0; i <= longRow.length; i++) {
          const s = longRow[i];
          const counts = i < longRow.length && isWork(s) && !(rule.exemptNight && s!.timeSlot === 'night');
          if (counts) {
            if (start < 0) start = i;
            continue;
          }
          if (start >= 0) {
            const len = i - start;
            // 只看碰到本轮的连班；整段都在上一轮或下一轮里的不算
            if (len > rule.days && inRound(i - 1) && start < row.length) {
              const dates = longDates.slice(Math.max(start, offset), Math.min(i, row.length));
              const before = Math.max(0, offset - start);
              const after = Math.max(0, i - row.length);
              const cross = [before > 0 ? `上一轮末 ${before} 天` : '', after > 0 ? `${ctx.next.cells ? '' : '按滚动推算的'}下一轮头 ${after} 天` : ''].filter(Boolean).join('、');
              out.push({ ...base, dates, message: `连续上班 ${len} 天（最多 ${rule.days} 天${cross ? `，含${cross}` : ''}）`, group: `${rule.id}|${pid}`, amount: len - rule.days });
            }
            start = -1;
          }
        }
        break;
      }
      case 'restAfterNight': {
        for (let i = 0; i < row.length - 1; i++) {
          const s = row[i];
          const next = row[i + 1];
          if (s?.timeSlot === 'night' && isWork(next) && next!.timeSlot !== 'night' && inRound(i + 1)) {
            out.push({ ...base, dates: [allDates[i + 1]], message: `${s.name} 后第一天上了 ${next!.name}，夜班后必须休息`, group: `${rule.id}|${pid}`, amount: 1 });
          }
        }
        break;
      }
      case 'nightWholeWeek': {
        const names = rule.shifts.map(norm);
        // 只看本轮里完整的周一到周日
        for (let i = 0; i + 7 <= ctx.dates.length; i++) {
          if (weekdayOf(ctx.dates[i]) !== 1) continue;
          const week = roundRow.slice(i, i + 7);
          if (ctx.dates.slice(i, i + 7).some((d) => ctx.onLeave.has(cellKey(pid, d)))) continue;
          const nightDays = week.filter((s) => s && listed(names, s, namer)).length;
          if (nightDays > 0 && nightDays < 7) {
            out.push({ ...base, dates: ctx.dates.slice(i, i + 7), message: `这一周夜班只上了 ${nightDays} 天，应周一到周日连上`, group: `${rule.id}|${pid}`, amount: 7 - nightDays });
          }
        }
        break;
      }
      case 'noShiftOnWeekday': {
        const names = splitShiftNames(rule.shift).map(norm);
        roundRow.forEach((s, i) => {
          if (s && listed(names, s, namer) && rule.weekdays.includes(weekdayOf(ctx.dates[i]))) {
            out.push({ ...base, dates: [ctx.dates[i]], message: `${WEEKDAY_NAMES[weekdayOf(ctx.dates[i])]}不上 ${s.name}`, group: `${rule.id}|${pid}`, amount: 1 });
          }
        });
        break;
      }
      case 'roundGroupLimit': {
        const names = rule.shifts.map(norm);
        const hits = roundRow.map((s, i) => (s && listed(names, s, namer) ? ctx.dates[i] : null)).filter((d): d is string => !!d);
        if (hits.length > rule.max) {
          out.push({ ...base, dates: hits, message: `${rule.shifts.join('、')} 本轮 ${hits.length} 个（最多 ${rule.max} 个）`, group: `${rule.id}|${pid}`, amount: hits.length - rule.max });
        }
        break;
      }
      case 'roundEachLimit': {
        for (const name of rule.shifts.map(norm)) {
          const hits = roundRow.map((s, i) => (s && listed([name], s, namer) ? ctx.dates[i] : null)).filter((d): d is string => !!d);
          if (hits.length > rule.max) {
            out.push({ ...base, dates: hits, message: `${name} 本轮 ${hits.length} 个（最多 ${rule.max} 个）`, group: `${rule.id}|${name}|${pid}`, amount: hits.length - rule.max });
          }
        }
        break;
      }
      case 'minRestDays': {
        if (person.status === 'noRotate') break;
        // 长假的天数也算休息
        const rest = roundRow.filter((s, i) => isRest(s) || ctx.onLeave.has(cellKey(pid, ctx.dates[i])) || isLongLeaveCell(cells[cellKey(pid, ctx.dates[i])])).length;
        const hasShift = roundRow.some((s) => s && norm(s.name) === norm(rule.withShift));
        const need = hasShift ? rule.withShiftDays : rule.normal;
        if (rest < need) {
          out.push({ ...base, dates: [], message: `本轮只休 ${rest} 天（应休 ${need} 天）`, group: `${rule.id}|${pid}`, amount: need - rest });
        }
        break;
      }
      case 'noConsecutiveShift': {
        for (let i = 0; i < row.length - 1; i++) {
          if (row[i] && row[i + 1] && norm(row[i]!.name) === norm(rule.shift) && norm(row[i + 1]!.name) === norm(rule.shift) && inRound(i + 1)) {
            out.push({ ...base, dates: [allDates[i + 1]], message: `${rule.shift} 连着两天上`, group: `${rule.id}|${pid}`, amount: 1 });
          }
        }
        break;
      }
      case 'comboLimit': {
        const hitsOf = (name: string) => roundRow.map((s, i) => (s && listed([norm(name)], s, namer) ? ctx.dates[i] : null)).filter((d): d is string => !!d);
        const parts = rule.items.map((it) => ({ ...it, hits: hitsOf(it.shift) }));
        const total = parts.reduce((n, p) => n + p.hits.length, 0);
        const over = parts.filter((p) => p.hits.length > p.max);
        const amount = over.reduce((n, p) => n + p.hits.length - p.max, 0) + Math.max(0, total - rule.totalMax);
        if (amount > 0) {
          const msgs = over.map((p) => `${p.shift} ${p.hits.length} 个（最多 ${p.max}）`);
          if (total > rule.totalMax) msgs.push(`${parts.map((p) => p.shift).join('+')} 共 ${total} 个（最多 ${rule.totalMax}）`);
          out.push({ ...base, dates: parts.flatMap((p) => p.hits).sort(), message: '本轮 ' + msgs.join('，'), group: `${rule.id}|${pid}`, amount });
        }
        break;
      }
      case 'dailyHeadcount':
      case 'dailyHeadcountEach':
      case 'noLeaveOnWeekday':
      case 'noLeaveShift':
      case 'balanceSwap':
      case 'lockRest':
      case 'shiftAlias':
        break; // 每日人数见 evaluateDaily；其余只在调休时用
    }
  }
}

export function hasWeekendRange(rule: { weekendMin?: number; weekendMax?: number }): boolean {
  return typeof rule.weekendMin === 'number' && typeof rule.weekendMax === 'number';
}

export interface HeadcountLimit {
  rule: RuleConfig;
  shift: string;
  min: number;
  max: number;
  weekendMin?: number;
  weekendMax?: number;
}

// 每天人数类规则拆成 “班次 + 范围” 逐个检查
export function headcountLimits(rules: RuleConfig[]): HeadcountLimit[] {
  const out: HeadcountLimit[] = [];
  for (const rule of rules) {
    if (!rule.enabled) continue;
    if (rule.type !== 'dailyHeadcount' && rule.type !== 'dailyHeadcountEach') continue;
    const weekend = hasWeekendRange(rule) ? { weekendMin: rule.weekendMin, weekendMax: rule.weekendMax } : {};
    const shifts = rule.type === 'dailyHeadcount' ? [rule.shift] : rule.shifts;
    for (const shift of shifts) out.push({ rule, shift, min: rule.min, max: rule.max, ...weekend });
  }
  return out;
}

// 某一天适用的人数范围：周六、周日单独设置过的用周末的范围
export function limitOn(limit: HeadcountLimit, date: DateStr): { min: number; max: number } {
  if (isWeekend(date) && typeof limit.weekendMin === 'number' && typeof limit.weekendMax === 'number') {
    return { min: limit.weekendMin, max: limit.weekendMax };
  }
  return { min: limit.min, max: limit.max };
}

function evaluateDaily(ctx: RuleContext, rules: RuleConfig[], namer: RuleNamer, dates: DateStr[], cells: Record<string, CellValue>, out: Violation[]) {
  // 每天每个班几个人，先数一遍；Z破 同时算在 Z 里
  const counts = new Map<DateStr, Map<string, number>>();
  for (const d of dates) {
    const byName = new Map<string, number>();
    const add = (n: string) => byName.set(n, (byName.get(n) ?? 0) + 1);
    for (const p of ctx.people) {
      const s = shiftOf(ctx, cells, p.id, d);
      if (!s) continue;
      const own = norm(s.name);
      const as = namer(s);
      add(own);
      if (as !== own) add(as);
    }
    counts.set(d, byName);
  }
  for (const limit of headcountLimits(rules)) {
    const { rule, shift } = limit;
    for (const d of dates) {
      const { min, max } = limitOn(limit, d);
      const count = counts.get(d)!.get(norm(shift)) ?? 0;
      if (count < min || count > max) {
        out.push({
          ruleId: rule.id,
          severity: rule.severity,
          personId: null,
          dates: [d],
          message: `${shift} 当天 ${count} 人（应 ${min === max ? min : `${min}~${max}`} 人）`,
          group: `${rule.id}|${shift}|${d}`,
          amount: count < min ? min - count : count - max,
        });
      }
    }
  }
}

export interface EvaluateScope {
  personIds?: Set<string>;
  dates?: Set<DateStr>;
}

export function evaluate(ctx: RuleContext, cells: Record<string, CellValue> = ctx.cells, scope: EvaluateScope = {}): Violation[] {
  const rules = getRules(ctx.data);
  const namer = ruleNamer(rules);
  const out: Violation[] = [];
  for (const person of ctx.people) {
    if (scope.personIds && !scope.personIds.has(person.id)) continue;
    evaluatePerson(ctx, rules, namer, person, cells, out);
  }
  const dates = scope.dates ? ctx.dates.filter((d) => scope.dates!.has(d)) : ctx.dates;
  if (!scope.personIds || scope.dates) evaluateDaily(ctx, rules, namer, dates, cells, out);
  return out;
}

export interface ChangeCheck {
  hard: Violation[]; // 这次改动新增的、要拦截的违规
  soft: Violation[]; // 这次改动新增的、只提示的
}

export function applyChangesToCells(cells: Record<string, CellValue>, changes: CellChange[]): Record<string, CellValue> {
  const next = { ...cells };
  for (const ch of changes) next[cellKey(ch.personId, ch.date)] = ch.to;
  return next;
}

// 改动前的检查结果按人、按天记下来：找方案时同一张表要比较几千次
const beforeCache = new WeakMap<RuleContext, Map<string, Violation[]>>();
function evaluateBefore(ctx: RuleContext, personIds: Set<string>, dates: Set<DateStr>): Violation[] {
  let cache = beforeCache.get(ctx);
  if (!cache) beforeCache.set(ctx, (cache = new Map()));
  const get = (key: string, scope: EvaluateScope) => {
    let v = cache.get(key);
    if (!v) cache.set(key, (v = evaluate(ctx, ctx.cells, scope)));
    return v;
  };
  const none = new Set<string>();
  return [
    ...Array.from(personIds).flatMap((id) => get('p' + id, { personIds: new Set([id]) })),
    ...Array.from(dates).flatMap((d) => get('d' + d, { personIds: none, dates: new Set([d]) })),
  ];
}

// 只比较受影响的人和日期，改动前后哪一组变差了，就把那一组改动后的违规报出来
export function checkChanges(ctx: RuleContext, changes: CellChange[]): ChangeCheck {
  const personIds = new Set(changes.map((c) => c.personId));
  // 下一轮还没生成时，改了一行开头几天的班，会影响下一轮接这一行的人连续上班的天数
  if (!ctx.next.cells) {
    for (const c of changes) {
      const heir = ctx.next.heirs.get(c.personId);
      if (heir && ctx.dates.indexOf(c.date) < LOOK_AHEAD_DAYS) personIds.add(heir);
    }
  }
  const scope: EvaluateScope = {
    personIds,
    dates: new Set(changes.map((c) => c.date)),
  };
  const before = evaluateBefore(ctx, personIds, scope.dates!);
  const after = evaluate(ctx, applyChangesToCells(ctx.cells, changes), scope);

  const total = (list: Violation[]) => {
    const m = new Map<string, number>();
    for (const v of list) m.set(v.group, (m.get(v.group) ?? 0) + v.amount);
    return m;
  };
  const beforeTotals = total(before);
  const afterTotals = total(after);
  const worse = new Set(Array.from(afterTotals.entries()).filter(([g, amt]) => amt > (beforeTotals.get(g) ?? 0)).map(([g]) => g));
  const added = after.filter((v) => worse.has(v.group));
  return { hard: added.filter((v) => v.severity === 'hard'), soft: added.filter((v) => v.severity === 'soft') };
}

export function violationText(v: Violation, people: Map<string, Person>): string {
  return v.personId ? `${people.get(v.personId)?.name ?? ''}：${v.message}` : v.message;
}
