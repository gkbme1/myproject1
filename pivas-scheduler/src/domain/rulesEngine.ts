import { parseDate, roundDates } from './dates';
import { currentCells, getRound } from './schedule';
import type { AppData, CellChange, CellValue, DateStr, Person, PersonId, RuleConfig, RuleSeverity, Round, ShiftType } from './types';
import { cellKey } from './types';

// 排班规则引擎。所有改班操作（手工改班、调休联动、还班）都用 checkChanges 判断
// "这次改动有没有新增违规"：排班表里本来就存在的问题不算在这次改动头上。

export const DEFAULT_RULES: RuleConfig[] = [
  { id: 'consecutive', type: 'maxConsecutiveWork', enabled: true, severity: 'hard', days: 4, exemptNight: true },
  { id: 'restAfterNight', type: 'restAfterNight', enabled: true, severity: 'hard' },
  { id: 'bangyeSunday', type: 'noShiftOnWeekday', enabled: true, severity: 'hard', shift: '帮夜', weekdays: [0] },
  { id: 'limit34567', type: 'roundGroupLimit', enabled: true, severity: 'hard', shifts: ['3-4', '3-5', '3-6', '3-7'], max: 2 },
  { id: 'limitAT', type: 'comboLimit', enabled: true, severity: 'hard', items: [{ shift: 'A', max: 3 }, { shift: 'T', max: 3 }], totalMax: 5 },
  { id: 'nightWeek', type: 'nightWholeWeek', enabled: true, severity: 'soft', shifts: ['夜1', '夜2'] },
  { id: 'restDays', type: 'minRestDays', enabled: true, severity: 'soft', normal: 4, withShift: '帮夜', withShiftDays: 5 },
  { id: 'count3-1', type: 'dailyHeadcount', enabled: true, severity: 'soft', shift: '3-1', min: 2, max: 2 },
  { id: 'count3-3', type: 'dailyHeadcount', enabled: true, severity: 'soft', shift: '3-3', min: 2, max: 2 },
  { id: 'count3-8', type: 'dailyHeadcount', enabled: true, severity: 'soft', shift: '3-8', min: 2, max: 2 },
  { id: 'count3', type: 'dailyHeadcount', enabled: true, severity: 'soft', shift: '3', min: 1, max: 3 },
  { id: 'count2(3)', type: 'dailyHeadcount', enabled: true, severity: 'soft', shift: '2(3)', min: 0, max: 1 },
  { id: 'count2(4)', type: 'dailyHeadcount', enabled: true, severity: 'soft', shift: '2(4)', min: 0, max: 1 },
  { id: 'count2(5)', type: 'dailyHeadcount', enabled: true, severity: 'soft', shift: '2(5)', min: 0, max: 1 },
  { id: 'count2(6)', type: 'dailyHeadcount', enabled: true, severity: 'soft', shift: '2(6)', min: 0, max: 1 },
  { id: 'count3-2', type: 'dailyHeadcount', enabled: true, severity: 'soft', shift: '3-2', min: 0, max: 1 },
  { id: 'count4-5', type: 'dailyHeadcount', enabled: true, severity: 'soft', shift: '4-5', min: 1, max: 1 },
  {
    id: 'countEach0-1',
    type: 'dailyHeadcountEach',
    enabled: true,
    severity: 'soft',
    shifts: ['2(1)', '2(2)', '3*', '3*-1', '4-1', '4-2', '4-3', '4-4', 'Z', 'A', 'B', 'C', 'D', 'T'],
    min: 0,
    max: 1,
  },
  { id: 'limit3-8', type: 'roundGroupLimit', enabled: true, severity: 'hard', shifts: ['3-8'], max: 1 },
  { id: 'noWeekend3-2', type: 'noShiftOnWeekday', enabled: true, severity: 'hard', shift: '3-2', weekdays: [6, 0] },
  { id: 'noLeaveWeekend', type: 'noLeaveOnWeekday', enabled: true, severity: 'hard', weekdays: [6, 0] },
  { id: 'noLeave34567', type: 'noLeaveShift', enabled: true, severity: 'hard', shifts: ['3-4', '3-5', '3-6', '3-7'] },
  { id: 'balanceSwap', type: 'balanceSwap', enabled: true, severity: 'hard', shifts: ['A', 'T', '3-4', '3-5', '3-6', '3-7', '3-8'] },
  { id: 'lockRest', type: 'lockRest', enabled: true, severity: 'hard' },
];

// 只影响调休联动、本身不检查排班表的规则：规则页里不显示“拦截 / 只提示”
export const BEHAVIOR_RULE_TYPES: RuleConfig['type'][] = ['balanceSwap', 'lockRest'];

const norm = (name: string) => name.replace(/\s+/g, '');

const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

// 读取规则，并把老版本存下来的规则升级成新写法：
// - 原来分开的“A 每轮最多 3 个”“T 每轮最多 3 个”合并成一条 A≤3、T≤3、A+T≤5，避免 A+T 排到 6 个
// - 新版本新增的默认规则（老数据里没有的）自动加上
export function getRules(data: AppData): RuleConfig[] {
  if (!data.rules) return DEFAULT_RULES;
  return upgradeRules(data.rules);
}

const REMOVED_RULE_IDS = ['count3(10)', '3(10)alternate'];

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
  // 3(10) 班次已删除，它的规则一起去掉（3-8 的规则由下面补上）
  rules = rules.filter((r) => !REMOVED_RULE_IDS.includes(r.id));
  for (const def of DEFAULT_RULES) {
    if (!ids.has(def.id)) rules.push({ ...def });
  }
  return rules;
}

function enabledRule<T extends RuleConfig['type']>(data: AppData, type: T): Extract<RuleConfig, { type: T }>[] {
  return getRules(data).filter((r): r is Extract<RuleConfig, { type: T }> => r.enabled && r.type === type);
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
  return new Set(getRules(data).filter((r) => r.type === 'roundGroupLimit' || r.type === 'comboLimit').map((r) => r.id));
}

export interface LeaveRuleCheck {
  hard: string[]; // 不能申请调休的原因
  soft: string[]; // 可以调休，但要提示
}

// 能不能在这一天、这个班次申请调休（周末不能调休、3-4~3-7 不能调休 等）
export function checkLeaveRules(data: AppData, shift: ShiftType | null, date: DateStr): LeaveRuleCheck {
  const out: LeaveRuleCheck = { hard: [], soft: [] };
  const day = parseDate(date).getDay();
  for (const rule of getRules(data)) {
    if (!rule.enabled) continue;
    let msg = '';
    if (rule.type === 'noLeaveOnWeekday' && rule.weekdays.includes(day)) msg = `${WEEKDAY_NAMES[day]}不能申请调休`;
    if (rule.type === 'noLeaveShift' && shift && rule.shifts.map(norm).includes(norm(shift.name))) msg = `${shift.name} 这一轮的班不能申请调休`;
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
      return `${rule.weekdays.map((w) => WEEKDAY_NAMES[w]).join('、')}不能上 ${rule.shift}`;
    case 'roundGroupLimit':
      return `${rule.shifts.join('、')} 每人每轮合计最多 ${rule.max} 个`;
    case 'minRestDays':
      return `每人每轮至少休 ${rule.normal} 天；上 ${rule.withShift} 的人至少休 ${rule.withShiftDays} 天`;
    case 'dailyHeadcount':
      return rule.min === rule.max ? `${rule.shift} 每天 ${rule.min} 人` : `${rule.shift} 每天 ${rule.min}~${rule.max} 人`;
    case 'dailyHeadcountEach':
      return `${rule.shifts.join('、')} 各自每天 ${rule.min === rule.max ? rule.min : `${rule.min}~${rule.max}`} 人`;
    case 'noConsecutiveShift':
      return `${rule.shift} 上一休一，不能连着两天上`;
    case 'comboLimit':
      return `${rule.items.map((i) => `${i.shift}≤${i.max}`).join('，')}，${rule.items.map((i) => i.shift).join('+')}≤${rule.totalMax}（每人每轮，一起判断）`;
    case 'noLeaveOnWeekday':
      return `${rule.weekdays.map((w) => WEEKDAY_NAMES[w]).join('、')}不能申请调休`;
    case 'noLeaveShift':
      return `${rule.shifts.join('、')} 不能申请调休（数量限制照旧）`;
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
}

const LOOK_BACK_DAYS = 7;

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
  const roundPeopleIds = round.personIds ?? data.people.map((p) => p.id);
  const peopleById = new Map(data.people.map((p) => [p.id, p]));
  return {
    data,
    round,
    dates: roundDates(round.startDate, round.days),
    cells: cells ?? currentCells(data, round.id),
    prevDates: prevAll.slice(-LOOK_BACK_DAYS),
    prevCells: prev ? currentCells(data, prev.id) : {},
    shiftsById: new Map(data.shifts.map((s) => [s.id, s])),
    people: roundPeopleIds.map((id) => peopleById.get(id)).filter((p): p is Person => !!p && p.status !== 'frozen'),
  };
}

function shiftOf(ctx: RuleContext, cells: Record<string, CellValue>, personId: string, date: DateStr): ShiftType | null {
  const v = cells[cellKey(personId, date)];
  return v && 'shiftId' in v ? ctx.shiftsById.get(v.shiftId) ?? null : null;
}

export function isWork(s: ShiftType | null): boolean {
  return !!s && s.category !== 'off' && s.category !== 'leave';
}

function isRest(s: ShiftType | null): boolean {
  return !!s && (s.category === 'off' || s.category === 'leave');
}


function evaluatePerson(ctx: RuleContext, rules: RuleConfig[], person: Person, cells: Record<string, CellValue>, out: Violation[]) {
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
        let start = -1;
        for (let i = 0; i <= row.length; i++) {
          const s = row[i];
          const counts = i < row.length && isWork(s) && !(rule.exemptNight && s!.timeSlot === 'night');
          if (counts) {
            if (start < 0) start = i;
            continue;
          }
          if (start >= 0) {
            const len = i - start;
            if (len > rule.days && inRound(i - 1)) {
              const dates = allDates.slice(Math.max(start, offset), i);
              out.push({ ...base, dates, message: `连续上班 ${len} 天（最多 ${rule.days} 天）`, group: `${rule.id}|${pid}`, amount: len - rule.days });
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
          if (parseDate(ctx.dates[i]).getDay() !== 1) continue;
          const week = roundRow.slice(i, i + 7);
          const nightDays = week.filter((s) => s && names.includes(norm(s.name))).length;
          if (nightDays > 0 && nightDays < 7) {
            out.push({ ...base, dates: ctx.dates.slice(i, i + 7), message: `这一周夜班只上了 ${nightDays} 天，应周一到周日连上`, group: `${rule.id}|${pid}`, amount: 7 - nightDays });
          }
        }
        break;
      }
      case 'noShiftOnWeekday': {
        roundRow.forEach((s, i) => {
          if (s && norm(s.name) === norm(rule.shift) && rule.weekdays.includes(parseDate(ctx.dates[i]).getDay())) {
            out.push({ ...base, dates: [ctx.dates[i]], message: `${WEEKDAY_NAMES[parseDate(ctx.dates[i]).getDay()]}不能上 ${s.name}`, group: `${rule.id}|${pid}`, amount: 1 });
          }
        });
        break;
      }
      case 'roundGroupLimit': {
        const names = rule.shifts.map(norm);
        const hits = roundRow.map((s, i) => (s && names.includes(norm(s.name)) ? ctx.dates[i] : null)).filter((d): d is string => !!d);
        if (hits.length > rule.max) {
          out.push({ ...base, dates: hits, message: `${rule.shifts.join('、')} 本轮 ${hits.length} 个（最多 ${rule.max} 个）`, group: `${rule.id}|${pid}`, amount: hits.length - rule.max });
        }
        break;
      }
      case 'minRestDays': {
        if (person.status === 'noRotate') break;
        const rest = roundRow.filter(isRest).length;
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
        const hitsOf = (name: string) => roundRow.map((s, i) => (s && norm(s.name) === norm(name) ? ctx.dates[i] : null)).filter((d): d is string => !!d);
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
        break; // 每日人数见 evaluateDaily；其余只在调休时用
    }
  }
}

// 每天人数类规则拆成 “班次 + 范围” 逐个检查
export function headcountLimits(rules: RuleConfig[]): { rule: RuleConfig; shift: string; min: number; max: number }[] {
  const out: { rule: RuleConfig; shift: string; min: number; max: number }[] = [];
  for (const rule of rules) {
    if (!rule.enabled) continue;
    if (rule.type === 'dailyHeadcount') out.push({ rule, shift: rule.shift, min: rule.min, max: rule.max });
    if (rule.type === 'dailyHeadcountEach') for (const shift of rule.shifts) out.push({ rule, shift, min: rule.min, max: rule.max });
  }
  return out;
}

function evaluateDaily(ctx: RuleContext, rules: RuleConfig[], dates: DateStr[], cells: Record<string, CellValue>, out: Violation[]) {
  for (const { rule, shift, min, max } of headcountLimits(rules)) {
    for (const d of dates) {
      const count = ctx.people.filter((p) => {
        const s = shiftOf(ctx, cells, p.id, d);
        return s && norm(s.name) === norm(shift);
      }).length;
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
  const out: Violation[] = [];
  for (const person of ctx.people) {
    if (scope.personIds && !scope.personIds.has(person.id)) continue;
    evaluatePerson(ctx, rules, person, cells, out);
  }
  const dates = scope.dates ? ctx.dates.filter((d) => scope.dates!.has(d)) : ctx.dates;
  if (!scope.personIds || scope.dates) evaluateDaily(ctx, rules, dates, cells, out);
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

// 只比较受影响的人和日期，改动前后哪一组变差了，就把那一组改动后的违规报出来
export function checkChanges(ctx: RuleContext, changes: CellChange[]): ChangeCheck {
  const scope: EvaluateScope = {
    personIds: new Set(changes.map((c) => c.personId)),
    dates: new Set(changes.map((c) => c.date)),
  };
  const before = evaluate(ctx, ctx.cells, scope);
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
