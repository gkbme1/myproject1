import { addDays, formatDate, parseDate } from './dates';
import { currentCells } from './schedule';
import type { AppData, CellChange, CellValue, CompInfo, DateStr, LeaveConfig, LeaveRef, LeaveType, LeaveYear, PersonId, ShiftType } from './types';
import { cellKey } from './types';

// 假期统计与联动。
// 每个休假的格子上直接记着“扣谁的哪一种假”（LeaveRef），剩余假期由所有格子现算：
// 撤销、改成上班、删掉格子，假期自动退回，不需要另外记账。
// 还没处理的“下一轮调休申请”先占用假期；被拒绝后不再占用，等于退回。
//
// 扣减顺序：日期靠前的法定假 → 年休假。都没有时可以借同事的，再没有才向系统借（欠医院，合计会变成负数）。

// 春节（初一）、元宵、端午、中秋的公历日期。表外的年份按农历推算，个别年份可能差一天，可以在假期页改
const LUNAR: Record<number, [string, string, string, string]> = {
  2025: ['01-29', '02-12', '05-31', '10-06'],
  2026: ['02-17', '03-03', '06-19', '09-25'],
  2027: ['02-06', '02-20', '06-09', '09-15'],
  2028: ['01-26', '02-09', '05-28', '10-03'],
  2029: ['02-13', '02-27', '06-16', '09-22'],
  2030: ['02-03', '02-17', '06-05', '09-12'],
  2031: ['01-23', '02-06', '06-24', '10-01'],
};

function lunarDates(year: number): { spring: DateStr; lantern: DateStr; duanwu: DateStr; zhongqiu: DateStr } {
  const known = LUNAR[year];
  if (known) {
    const [a, b, c, d] = known.map((x) => `${year}-${x}`);
    return { spring: a, lantern: b, duanwu: c, zhongqiu: d };
  }
  const fmt = new Intl.DateTimeFormat('en-u-ca-chinese', { month: 'numeric', day: 'numeric' });
  const find = (key: string) => {
    for (let d = `${year}-01-15`; d < `${year}-12-31`; d = addDays(d, 1)) if (fmt.format(parseDate(d)) === key) return d;
    return `${year}-${key === '1/1' ? '02-05' : key === '5/5' ? '06-10' : '09-20'}`;
  };
  const spring = find('1/1');
  return { spring, lantern: addDays(spring, 14), duanwu: find('5/5'), zhongqiu: find('8/15') };
}

function qingming(year: number): DateStr {
  const y = year % 100;
  return formatDate(new Date(year, 3, Math.floor(y * 0.2422 + 4.81) - Math.floor(y / 4)));
}

// 全体公民节假日 13 天，按日期先后
export function defaultLeaveYear(year: number): LeaveYear {
  const lunar = lunarDates(year);
  const row = (key: string, name: string, date: DateStr, borrowText: string): LeaveType => ({ id: `${year}:${key}`, name, date, days: 1, text: '补' + name, borrowText });
  return {
    id: String(year),
    startDate: `${year}-01-01`,
    resetDate: lunarDates(year + 1).lantern, // 第二年元宵节重置
    annualDays: 5,
    types: [
      row('yuandan', '元旦', `${year}-01-01`, '补元'),
      row('spring1', '春节1', addDays(lunar.spring, -1), '补春'),
      row('spring2', '春节2', lunar.spring, '补春'),
      row('spring3', '春节3', addDays(lunar.spring, 1), '补春'),
      row('spring4', '春节4', addDays(lunar.spring, 2), '补春'),
      row('qingming', '清明', qingming(year), '补清'),
      row('labor1', '五一1', `${year}-05-01`, '补五'),
      row('labor2', '五一2', `${year}-05-02`, '补五'),
      row('duanwu', '端午', lunar.duanwu, '补端'),
      row('zhongqiu', '中秋', lunar.zhongqiu, '补中'),
      row('national1', '国庆1', `${year}-10-01`, '补国'),
      row('national2', '国庆2', `${year}-10-02`, '补国'),
      row('national3', '国庆3', `${year}-10-03`, '补国'),
    ].sort((a, b) => a.date.localeCompare(b.date)),
  };
}

export const annualTypeId = (yearId: string) => `${yearId}:annual`;
const debtTypeId = (yearId: string) => `${yearId}:debt`;
export const yearIdOf = (typeId: string) => typeId.split(':')[0];
export const isAnnual = (typeId: string) => typeId.endsWith(':annual');
const isDebt = (typeId: string) => typeId.endsWith(':debt');

// 新一年沿用用户改过的名称、天数和自己加的假期，日期换成新一年的
function carryYear(prev: LeaveYear, year: number): LeaveYear {
  const def = defaultLeaveYear(year);
  const diff = year - Number(prev.id);
  const types = prev.types.map((t) => {
    const key = t.id.split(':')[1];
    const same = def.types.find((d) => d.id === `${year}:${key}`);
    const [y, ...md] = t.date.split('-');
    return { ...t, id: `${year}:${key}`, date: same ? same.date : [Number(y) + diff, ...md].join('-') };
  });
  return { ...def, annualDays: prev.annualDays, annualReset: prev.annualReset, statutoryReset: prev.statutoryReset, types: types.sort((a, b) => a.date.localeCompare(b.date)) };
}

// 年休假、法定假分别到哪天为止能用（不含这一天）；不重置的一直能用
const NEVER = '9999-12-31';
export const annualEnd = (y: LeaveYear): DateStr => (y.annualReset === false ? NEVER : y.resetDate);
export const statutoryEnd = (y: LeaveYear): DateStr => (y.statutoryReset ? y.statutoryResetDate ?? y.resetDate : NEVER);

// 假期设置：用户存过的年度照用，排班涉及到但还没有的年度自动补上
export function getLeaveConfig(data: AppData): LeaveConfig {
  const saved = data.leaveConfig;
  const years = [...(saved?.years ?? [])];
  const has = new Set(years.map((y) => Number(y.id)));
  const starts = data.rounds.map((r) => r.startDate).sort();
  const auto = new Set<string>(); // 开始用软件之前的年度
  if (starts.length > 0) {
    const firstYear = Number(starts[0].slice(0, 4));
    const last = data.rounds.reduce((m, r) => (r.startDate > m ? addDays(r.startDate, r.days * 2) : m), starts[0]);
    const from = starts[0] < lunarDates(firstYear).lantern ? firstYear - 1 : firstYear;
    for (let y = from; y <= Number(last.slice(0, 4)) + 1; y++) {
      if (has.has(y)) continue;
      const prev = years.filter((x) => Number(x.id) < y).sort((a, b) => Number(b.id) - Number(a.id))[0];
      // 开始用软件之前的那一年没有记录，法定假照旧到元宵节为止，不能算成一直没休
      if (y < firstYear) auto.add(String(y));
      years.push(prev && !auto.has(prev.id) ? carryYear(prev, y) : { ...defaultLeaveYear(y), ...(y < firstYear ? { statutoryReset: true } : {}) });
    }
  }
  return {
    annualText: saved?.annualText ?? '调休',
    annualBorrowText: saved?.annualBorrowText ?? '调休',
    systemPrefix: saved?.systemPrefix ?? '借',
    years: years.sort((a, b) => Number(a.id) - Number(b.id)),
  };
}

// 这个人这种假一共几天：单独改过的用改过的，否则用年度设置
export function quotaOf(data: AppData, year: LeaveYear, personId: PersonId, typeId: string): number {
  const own = data.leaveQuota?.[personId]?.[typeId];
  if (own !== undefined) return own;
  if (isAnnual(typeId)) return year.annualDays;
  return year.types.find((t) => t.id === typeId)?.days ?? 0;
}

// ---------- 用掉的假期 ----------

export interface LeaveUse {
  ref: LeaveRef;
  userId: PersonId; // 谁休的（扣的是 ref.ownerId 的假）
  date: DateStr;
  text: string;
  roundIndex: number | null; // null = 还没处理的申请，先占用
  longLeaveId?: string; // 长假抵用的
  applicationId?: string;
}

export interface UseExclusion {
  cell?: string; // 正在修改的格子：它占用的假期会空出来
  applicationId?: string;
  longLeaveId?: string;
}

export function leaveOf(value: CellValue | undefined): LeaveRef | null {
  return value && 'shiftId' in value ? value.leave ?? null : null;
}

export function leaveUses(data: AppData, exclude: UseExclusion = {}): LeaveUse[] {
  const out: LeaveUse[] = [];
  const names = new Map(data.shifts.map((s) => [s.id, s.name]));
  for (const round of data.rounds) {
    const inRound = round.personIds ? new Set(round.personIds) : null;
    for (const [key, value] of Object.entries(currentCells(data, round.id))) {
      const ref = leaveOf(value);
      if (!ref || key === exclude.cell || !value || !('shiftId' in value)) continue;
      const [userId, date] = key.split('|');
      if (inRound && !inRound.has(userId)) continue;
      out.push({ ref, userId, date, text: value.text || names.get(value.shiftId) || '', roundIndex: round.index });
    }
  }
  for (const a of data.leaveApplications ?? []) {
    if (a.status !== 'pending' || !a.leave || a.id === exclude.applicationId) continue;
    out.push({ ref: a.leave, userId: a.personId, date: a.date, text: a.note, roundIndex: null, applicationId: a.id });
  }
  for (const l of data.longLeaves ?? []) {
    if (l.id === exclude.longLeaveId) continue;
    for (const ref of l.offsets) out.push({ ref, userId: l.personId, date: l.startDate, text: `${l.type}抵用`, roundIndex: null, longLeaveId: l.id });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

// 补休明细：不扣假的补休类格子，谁休的、用谁的、什么事由
export interface CompUse {
  userId: PersonId;
  ownerId: PersonId | null; // 用了哪位同事的补休；自己的为 null
  date: DateStr;
  text: string;
  detail: string;
  roundIndex: number;
}

export function compUses(data: AppData): CompUse[] {
  const plain = new Set(plainLeaveOptions(data).map((o) => norm(o.text)));
  const names = new Map(data.shifts.map((s) => [s.id, s.name]));
  const out: CompUse[] = [];
  for (const round of data.rounds) {
    const inRound = round.personIds ? new Set(round.personIds) : null;
    for (const [key, v] of Object.entries(currentCells(data, round.id))) {
      if (!v || !('shiftId' in v) || v.leave) continue;
      const text = v.text || names.get(v.shiftId) || '';
      if (!v.comp && !plain.has(norm(text))) continue;
      const [userId, date] = key.split('|');
      if (inRound && !inRound.has(userId)) continue;
      out.push({ userId, ownerId: v.comp?.ownerId ?? null, date, text, detail: v.comp?.detail ?? '', roundIndex: round.index });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

// ---------- 可以用的假期 ----------

export interface LeaveOption {
  ref: LeaveRef | null; // null = 不扣假（如补休）
  text: string; // 写进格子的文字
  label: string; // 选项上显示的文字
  comp?: CompInfo; // 补休明细
}

export class LeaveBook {
  readonly config: LeaveConfig;
  private used = new Map<string, number>();

  constructor(
    readonly data: AppData,
    exclude: UseExclusion = {},
  ) {
    this.config = getLeaveConfig(data);
    for (const u of leaveUses(data, exclude)) this.take(u.ref);
  }

  take(ref: LeaveRef) {
    const k = `${ref.ownerId}|${ref.typeId}`;
    this.used.set(k, (this.used.get(k) ?? 0) + 1);
  }

  left(year: LeaveYear, personId: PersonId, typeId: string): number {
    return quotaOf(this.data, year, personId, typeId) - (this.used.get(`${personId}|${typeId}`) ?? 0);
  }


  // 这一天之前已经到了、还没用完的假：法定假按日期从早到晚，然后是年休假
  available(ownerId: PersonId, date: DateStr, userId: PersonId = ownerId): LeaveOption[] {
    const own = ownerId === userId;
    const suffix = own ? '' : (this.data.people.find((p) => p.id === ownerId)?.name ?? '').slice(-1);
    const mode = own ? 'own' : 'colleague';
    const years = this.config.years.filter((y) => y.startDate <= date);
    const annual = years.filter((y) => date < annualEnd(y) && this.left(y, ownerId, annualTypeId(y.id)) > 0);
    const statutory = years
      .filter((y) => date < statutoryEnd(y))
      .flatMap((y) => y.types.filter((t) => t.date < date && this.left(y, ownerId, t.id) > 0).map((t) => ({ y, t })))
      .sort((a, b) => a.t.date.localeCompare(b.t.date));
    const many = new Set([...statutory.map((x) => x.y.id), ...annual.map((y) => y.id)]).size > 1;
    return [
      ...statutory.map(({ y, t }) => ({
        ref: { ownerId, typeId: t.id, mode } as LeaveRef,
        text: own ? t.text : t.borrowText + suffix,
        label: (own ? t.text : t.name) + (many ? `（${y.id}）` : ''),
      })),
      ...annual.map((y) => ({
          ref: { ownerId, typeId: annualTypeId(y.id), mode } as LeaveRef,
          text: own ? this.config.annualText : this.config.annualBorrowText + suffix,
          label: `${own ? this.config.annualText : '年休假'}（${many ? y.id + ' ' : ''}年假剩 ${this.left(y, ownerId, annualTypeId(y.id))}）`,
        })),
    ];
  }

  // 默认扣哪一种：日期最早的法定假，没有就用年休假，都没有返回 null（要借休）
  next(personId: PersonId, date: DateStr): LeaveOption | null {
    return this.available(personId, date)[0] ?? null;
  }

  // 向系统借：预支自己以后的法定假（到日子就还上了，还没到的全部列出来），或者直接欠医院 1 天
  system(personId: PersonId, date: DateStr): LeaveOption[] {
    const prefix = this.config.systemPrefix;
    const future = this.config.years
      .flatMap((y) => y.types.filter((t) => t.date >= date && this.left(y, personId, t.id) > 0))
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((t) => ({ ref: { ownerId: personId, typeId: t.id, mode: 'system' } as LeaveRef, text: prefix + t.name, label: `预支 ${t.name}（${t.date}）` }));
    const year = leaveYearOn(this.config, date);
    return [...future, { ref: { ownerId: personId, typeId: debtTypeId(year.id), mode: 'system' }, text: prefix + '休', label: '欠医院 1 天' }];
  }

  // 已经登记的这份假现在还够不够扣
  stillValid(ref: LeaveRef, date: DateStr): boolean {
    if (ref.mode === 'system') return true;
    return this.available(ref.ownerId, date, '').some((o) => o.ref!.typeId === ref.typeId);
  }
}

// ---------- 写进格子 ----------

const norm = (s: string) => s.replace(/\s+/g, '');
const baseName = (s: string) => norm(s).replace(/\d+$/, '');

export function leaveCell(data: AppData, option: Pick<LeaveOption, 'ref' | 'text' | 'comp'>): { shiftId: string; text?: string; leave?: LeaveRef; comp?: CompInfo } {
  const leaves = data.shifts.filter((s) => s.category === 'leave' && !s.deleted);
  const text = option.text.trim();
  const named = leaves.find((s) => norm(s.name) === norm(text));
  const byComp = option.comp ? leaves.find((s) => norm(text).startsWith(norm(s.name))) ?? leaves.find((s) => s.name === '补休') : undefined;
  const shift = named ?? byComp ?? leaves.find((s) => s.name === '调休') ?? leaves[0] ?? data.shifts.find((s) => s.category === 'leave');
  return { shiftId: shift?.id ?? '', ...(named || !text ? {} : { text }), ...(option.ref ? { leave: option.ref } : {}), ...(option.comp ? { comp: option.comp } : {}) };
}

// 班次页里自己加的、和法定假 / 年休假都对不上的调休类班次（如 补休）：可以选，但不扣假
export function plainLeaveOptions(data: AppData, config: LeaveConfig = getLeaveConfig(data)): LeaveOption[] {
  const known = new Set([norm(config.annualText), '调休', ...config.years.flatMap((y) => y.types.flatMap((t) => [norm(t.text), baseName(t.text)]))]);
  return data.shifts
    .filter((s: ShiftType) => s.category === 'leave' && !s.deleted && !known.has(norm(s.name)))
    .sort((a, b) => a.order - b.order)
    .map((s) => ({ ref: null, text: s.name, label: `${s.name}（不扣假）` }));
}

// 用同事的补休：格子写“补休＋名字最后一个字”；明细（婚假、丧假…）只登记，不扣假
export function compOption(data: AppData, ownerId: PersonId | '', detail: string): LeaveOption {
  const owner = ownerId ? data.people.find((p) => p.id === ownerId) : undefined;
  const d = detail.trim();
  const comp: CompInfo = { ...(owner ? { ownerId: owner.id } : {}), ...(d ? { detail: d } : {}) };
  const text = '补休' + (owner ? owner.name.slice(-1) : '');
  return { ref: null, text, label: text, ...(owner || d ? { comp } : {}) };
}

// “补休雯”→ 名字以“雯”结尾的同事的补休；对不上或有几个人时返回 null，要手工选
export function matchCompText(data: AppData, text: string, personId: PersonId): CompInfo | null {
  const t = norm(text);
  if (!t.startsWith('补休') || t.length !== 3) return null;
  const owners = data.people.filter((p) => p.id !== personId && p.name.endsWith(t.slice(-1)));
  return owners.length === 1 ? { ownerId: owners[0].id } : null;
}

// 按文字找对应的假：“补国庆”→ 自己最早的国庆假；“补国斓”→ 借名字里带“斓”的同事；“调休”→ 年休假
export function matchLeaveText(book: LeaveBook, text: string, personId: PersonId, date: DateStr): LeaveOption | null {
  const t = norm(text);
  const { config } = book;
  const own = book.available(personId, date);
  const exact = own.find((o) => norm(o.text) === t) ?? own.find((o) => baseName(o.text) === t);
  if (exact) return { ...exact, text };
  const prefixes = new Set([config.annualBorrowText, ...config.years.flatMap((y) => y.types.map((x) => x.borrowText))]);
  for (const prefix of prefixes) {
    if (!prefix || !t.startsWith(prefix) || t.length !== prefix.length + 1) continue;
    const lenders = book.data.people.filter((p) => p.id !== personId && p.name.includes(t.slice(-1)));
    if (lenders.length !== 1) continue;
    const hit = book.available(lenders[0].id, date, personId).find((o) => o.text.startsWith(prefix) && isAnnual(o.ref!.typeId) === (prefix === config.annualBorrowText));
    if (hit) return { ...hit, text };
  }
  return null;
}

// ---------- 批量处理一轮 ----------

function roundCells(data: AppData, roundId: string) {
  const round = data.rounds.find((r) => r.id === roundId)!;
  const cells = currentCells(data, roundId);
  const peopleById = new Map(data.people.map((p) => [p.id, p]));
  const people = (round.personIds ?? data.people.map((p) => p.id)).map((id) => peopleById.get(id)).filter((p) => !!p && p.status !== 'frozen');
  const dates = Array.from({ length: round.days }, (_, i) => addDays(round.startDate, i));
  return { cells, dates, people: people.map((p) => p!) };
}

export interface FillResult {
  changes: CellChange[];
  left: { personId: PersonId; date: DateStr }[]; // 没有假可用，仍然空着，要人工借休或排班
}

// 空白格自动填入这个人可以用的假期（先法定假后年休假）
export function planFillBlanks(data: AppData, roundId: string = data.currentRoundId): FillResult {
  const { cells, dates, people } = roundCells(data, roundId);
  const book = new LeaveBook(data);
  const out: FillResult = { changes: [], left: [] };
  for (const p of people) {
    for (const date of dates) {
      if ((cells[cellKey(p.id, date)] ?? null) !== null) continue;
      const option = book.next(p.id, date);
      if (!option) {
        out.left.push({ personId: p.id, date });
        continue;
      }
      book.take(option.ref!);
      out.changes.push({ personId: p.id, date, from: null, to: leaveCell(data, option), role: 'manual' });
    }
  }
  return out;
}

// 导入的表、老数据里的“补国庆”“调休”没有记扣谁的假：按文字对上，补记扣减
export function planLinkLeaves(data: AppData, roundId: string = data.currentRoundId): FillResult {
  const { cells, dates, people } = roundCells(data, roundId);
  const plain = new Set(plainLeaveOptions(data).map((o) => norm(o.text)));
  const shifts = new Map(data.shifts.map((s) => [s.id, s]));
  const book = new LeaveBook(data);
  const out: FillResult = { changes: [], left: [] };
  for (const p of people) {
    for (const date of dates) {
      const v = cells[cellKey(p.id, date)] ?? null;
      if (!v || !('shiftId' in v) || v.leave || v.comp) continue;
      const shift = shifts.get(v.shiftId);
      if (shift?.category !== 'leave') continue;
      const text = v.text || shift.name;
      if (plain.has(norm(text))) continue;
      const comp = matchCompText(data, text, p.id);
      if (comp) {
        out.changes.push({ personId: p.id, date, from: v, to: { ...v, comp }, role: 'manual' });
        continue;
      }
      const option = matchLeaveText(book, text, p.id, date);
      if (!option) {
        out.left.push({ personId: p.id, date });
        continue;
      }
      book.take(option.ref!);
      out.changes.push({ personId: p.id, date, from: v, to: { ...v, leave: option.ref! }, role: 'manual' });
    }
  }
  return out;
}

// 还没对上是哪天假、也没登记补休明细的调休类格子（补记扣假以后剩下的，就是没对上的）
export function unlinkedLeaves(data: AppData, cells: Record<string, CellValue>): Set<string> {
  const plain = new Set(plainLeaveOptions(data).map((o) => norm(o.text)));
  const shifts = new Map(data.shifts.map((s) => [s.id, s]));
  const out = new Set<string>();
  for (const [key, v] of Object.entries(cells)) {
    if (!v || !('shiftId' in v) || v.leave || v.comp) continue;
    const shift = shifts.get(v.shiftId);
    if (shift?.category === 'leave' && !plain.has(norm(v.text || shift.name))) out.add(key);
  }
  return out;
}

// ---------- 统计 ----------

export interface LeaveBalance {
  statutoryTotal: number; // 初始：全年法定假
  statutoryUsed: number;
  statutoryLeft: number; // 截止日之前已经到了、还没用的
  statutoryFuture: number; // 还没到日子的
  annualTotal: number;
  annualUsed: number;
  annualLeft: number;
  lent: number; // 借给同事的（已包含在上面的已扣里）
  borrowed: number; // 向同事借的（扣在同事名下）
  owed: number; // 向系统借、到截止日还没还上的
  carried: number; // 往年没休完、不重置，现在还能用的（法定假 + 年休假）
  carriedStatutory: number;
  total: number; // 法定剩余 + 年假剩余 + 往年结转 − 欠系统
  uses: LeaveUse[]; // 扣在这个人名下的明细
  borrowedUses: LeaveUse[];
}

export function leaveYearOn(config: LeaveConfig, date: DateStr): LeaveYear {
  return config.years.find((y) => y.startDate <= date && date < y.resetDate) ?? config.years[config.years.length - 1];
}

// 某一年度截止到 asOf 的剩余假期；往年没休完又不重置的，另外列在 carried 里
export function computeBalances(data: AppData, asOf: DateStr, yearId?: string): Map<PersonId, LeaveBalance> {
  const config = getLeaveConfig(data);
  const year = config.years.find((y) => y.id === yearId) ?? leaveYearOn(config, asOf);
  const all = leaveUses(data);
  const result = yearBalances(data, asOf, year, all);
  for (const y of config.years) {
    if (y.startDate >= year.startDate) continue;
    const statutory = asOf < statutoryEnd(y);
    const annual = asOf < annualEnd(y) && asOf >= y.resetDate;
    if (!statutory && !annual) continue;
    for (const [pid, b] of yearBalances(data, asOf, y, all)) {
      const sum = result.get(pid)!;
      const s = statutory ? b.statutoryLeft : 0;
      const a = annual ? b.annualLeft : 0;
      sum.carriedStatutory += s;
      sum.carried += s + a;
      if (statutory) sum.owed += b.owed;
      sum.total += s + a - (statutory ? b.owed : 0);
    }
  }
  return result;
}

function yearBalances(data: AppData, asOf: DateStr, year: LeaveYear, all: LeaveUse[]): Map<PersonId, LeaveBalance> {
  const uses = all.filter((u) => yearIdOf(u.ref.typeId) === year.id);
  const released = new Set(year.types.filter((t) => t.date < asOf).map((t) => t.id));
  const annual = annualTypeId(year.id);
  const result = new Map<PersonId, LeaveBalance>();
  for (const p of data.people) {
    const mine = uses.filter((u) => u.ref.ownerId === p.id);
    const quota = (id: string) => quotaOf(data, year, p.id, id);
    const statutoryTotal = year.types.reduce((n, t) => n + quota(t.id), 0);
    const statutoryFuture = year.types.filter((t) => !released.has(t.id)).reduce((n, t) => n + quota(t.id), 0);
    const statutoryUses = mine.filter((u) => !isAnnual(u.ref.typeId) && !isDebt(u.ref.typeId));
    const early = statutoryUses.filter((u) => !released.has(u.ref.typeId)).length;
    const annualUsed = mine.filter((u) => u.ref.typeId === annual).length;
    const statutoryLeft = statutoryTotal - statutoryFuture - (statutoryUses.length - early);
    const annualTotal = quota(annual);
    const owed = early + mine.filter((u) => isDebt(u.ref.typeId)).length;
    const borrowedUses = uses.filter((u) => u.userId === p.id && u.ref.mode === 'colleague');
    result.set(p.id, {
      statutoryTotal,
      statutoryUsed: statutoryUses.length,
      statutoryLeft,
      statutoryFuture,
      annualTotal,
      annualUsed,
      annualLeft: annualTotal - annualUsed,
      lent: mine.filter((u) => u.ref.mode === 'colleague').length,
      borrowed: borrowedUses.length,
      owed,
      carried: 0,
      carriedStatutory: 0,
      total: statutoryLeft + annualTotal - annualUsed - owed,
      uses: mine,
      borrowedUses,
    });
  }
  return result;
}

// “用陈斓的补休，婚假”这类说明
export function describeComp(data: AppData, comp: CompInfo): string {
  const owner = comp.ownerId ? `用 ${data.people.find((p) => p.id === comp.ownerId)?.name ?? '?'} 的补休` : '补休';
  return `${owner}${comp.detail ? `（${comp.detail}）` : ''}，不扣法定假和年假`;
}

// “扣陈斓的国庆1”这类说明
export function describeLeaveRef(data: AppData, ref: LeaveRef, config: LeaveConfig = getLeaveConfig(data)): string {
  const year = config.years.find((y) => y.id === yearIdOf(ref.typeId));
  const type = isAnnual(ref.typeId) ? '年休假' : isDebt(ref.typeId) ? '欠医院 1 天' : year?.types.find((t) => t.id === ref.typeId)?.name ?? '已删除的假期';
  const what = year ? `${year.id} 年${type}` : type;
  if (ref.mode === 'colleague') return `向同事借休，扣 ${data.people.find((p) => p.id === ref.ownerId)?.name ?? '?'} 的${what}`;
  if (ref.mode === 'system') return `向系统借休：${what}`;
  return `扣${what}`;
}
