// 排班系统的核心数据结构。
// 原则：人员、班次都用 id 引用，不用表格行号；日期用真实日期(YYYY-MM-DD)，不用"第几天"。
// 所有对排班的改动都记成 ChangeSet，当前排班 = 基准排班 + 依次应用未撤销的 ChangeSet。

export type LevelId = string;
export type PersonId = string;
export type ShiftId = string;
export type DateStr = string; // YYYY-MM-DD

export interface Level {
  id: LevelId;
  name: string; // 技术员 / 高级技术员 / 第三方 / 药师
  shortName: string; // 级别1 ...
  order: number;
  nameColor?: string; // 排班表里姓名的颜色，和原来 Excel 里的习惯一致
}

// 班次分类，决定底色和联动时的优先级
export type ShiftCategory =
  | 'normal' // 普通班
  | 'special' // 特殊班
  | 'exclusive' // 特定班（只有一个级别能上）
  | 'pharmacist' // 药师班 A-T
  | 'fixedGroup' // 3(10) 这类固定小组轮换
  | 'night' // 夜班 / 帮夜
  | 'off' // 休
  | 'leave' // 调休 / 补休 / 补元旦 等
  | 'custom'; // 自定义班次（QA、Z菌…）

export type TimeSlot = 'morning' | 'noon' | 'night' | 'none';

export interface ShiftType {
  id: ShiftId;
  name: string;
  category: ShiftCategory;
  timeSlot: TimeSlot;
  canTakeLeave: boolean; // 这个班能不能申请调休
  needReturn: boolean; // 调休后需要还班（已停用：3-4~3-7 改为不能调休，用跨天换班保证一进一出）
  allowedLevels: LevelId[]; // 哪些级别能上
  order: number;
  builtIn: boolean; // 系统自带的班次不能删除，只能改属性
  // 已删除：不再出现在可选列表里；以前排过这个班的格子照常显示，可以在班次页恢复
  deleted?: boolean;
}

// active=正常；noRotate=锁行（生成下一轮时留在原行，但照常参与调休联动）；frozen=冻结（暂时不排）
export type PersonStatus = 'active' | 'noRotate' | 'frozen';

export interface Person {
  id: PersonId;
  name: string;
  levelId: LevelId;
  order: number; // 在排班表里的顺序
  status: PersonStatus;
  onlyShifts: ShiftId[]; // 只允许上的班次，空 = 按级别权限
  bannedShifts: ShiftId[]; // 禁止上的班次
  note: string;
}

// 一个格子的内容：某个班次，或者自定义文字，或者空白（删除班次后留下的可接班空位）。
// text：导入时表格里的原文和班次名不一样时保留原文（如"调休张"按调休算，界面仍显示"调休张"）
// leave：休假的格子扣的是谁的哪一种假；没有时表示没扣（休、补休、导入的原始排班）
// comp：补休的明细（用谁的补休、婚假 / 丧假等），只登记不扣假
// longLeaveId：长假格子，对应哪一条长假登记
export type CellValue = { shiftId: ShiftId; text?: string; leave?: LeaveRef; comp?: CompInfo } | { custom: string; longLeaveId?: string } | null;

export interface CompInfo {
  ownerId?: PersonId; // 用哪位同事的补休
  detail?: string; // 婚假、丧假、或自己填的说明
}

// ---------- 长假（产假、病假…） ----------
// 起止日期之间，除了还没分出去的班，格子都显示“长假”，不参与联动
export interface LongLeave {
  id: string;
  personId: PersonId;
  type: string; // 产假 / 病假 / 自己填
  startDate: DateStr;
  endDate: DateStr; // 含这一天
  releaseRest: boolean; // 回来那一轮剩下的班也分给别人，变成空白格
  offsets: LeaveRef[]; // 抵用的法定假、年休假
  note: string;
  createdAt: string;
}

// ---------- 假期 ----------
export interface LeaveRef {
  ownerId: PersonId; // 扣谁的假
  typeId: string; // 年度:假期，如 2026:national1、2026:annual、2026:debt
  mode: 'own' | 'colleague' | 'system'; // 自己的 / 借同事的 / 向系统（医院）借
}

// 一种法定假，名称和写进排班表的文字都可以改
export interface LeaveType {
  id: string;
  name: string; // 国庆1
  date: DateStr; // 放假那天，决定扣减顺序；过了这天才能用
  days: number; // 每人默认几天
  text: string; // 自己休时格子里写的：补国庆1
  borrowText: string; // 借给同事时格子里写的，后面接名字最后一个字：补国 → 补国斓
}

export interface LeaveYear {
  id: string; // 2026
  startDate: DateStr; // 年休假从这天起可以用
  annualReset?: boolean; // 年休假是否重置，默认是
  resetDate: DateStr; // 年休假这天重置，没休的折算工资，不能再用
  statutoryReset?: boolean; // 法定假是否重置，默认否：没休完的一直接着用
  statutoryResetDate?: DateStr; // 法定假重置日期，没填时和年休假同一天
  annualDays: number; // 每人默认年休假天数
  types: LeaveType[];
}

export interface LeaveConfig {
  annualText: string; // 休年休假时格子里写的
  annualBorrowText: string; // 借同事年休假时写的，后面接名字最后一个字
  systemPrefix: string; // 向系统借休时写的前缀
  years: LeaveYear[];
}

export interface Round {
  id: string;
  index: number; // 第几轮
  startDate: DateStr;
  days: number; // 一轮 14 天
  // 导入或生成时的原始排班，key = cellKey(personId, date)
  base: Record<string, CellValue>;
  // 这一轮排班表里的人员和顺序（导入时按 Excel 的行序）；没有时按人员列表显示
  personIds?: PersonId[];
  source?: RoundSource;
}

export interface RoundSource {
  fileName: string;
  title: string;
  importedAt: string;
}

export type ChangeKind =
  | 'manual' // 手工改班
  | 'leave' // 调休联动
  | 'return' // 还班
  | 'delete' // 删除班次
  | 'custom' // 填写自定义内容
  | 'longLeave' // 长假：冻结人员的班分配给别人
  | 'fillLeave' // 空白格自动填入假期、补记扣假
  | 'import'; // 导入

// 联动里每个人的角色，用来决定显示颜色：申请人蓝字，被联动改班的人红字
export type CellRole = 'requester' | 'cover' | 'manual';

export interface CellChange {
  personId: PersonId;
  date: DateStr;
  from: CellValue;
  to: CellValue;
  role: CellRole;
}

export interface ChangeSet {
  id: string;
  roundId: string;
  kind: ChangeKind;
  title: string; // 例：张敏 10/30 调休（方案 1，1 步）
  note: string; // 用户填写的备注
  at: string; // ISO 时间
  operator: string;
  changes: CellChange[];
  undone: boolean; // 被撤销后保留在日志里，界面上显示为"已撤销"
  undoneAt?: string;
  leave?: LeaveInfo; // 调休类修改的附加信息，供"调休申请记录"汇总
  longLeaveId?: string; // 长假分配：对应哪条长假登记
  applicationId?: string; // 由“下一轮调休申请表”自动安排时，对应的申请
  warnings?: string[]; // 执行时被确认放行的软规则提示
}

export interface LeaveInfo {
  personId: PersonId;
  date: DateStr;
  leaveShiftId: ShiftId;
  fromShiftId: ShiftId;
  coverPersonId: PersonId | null; // 直接接手这个班的人
  // 还班：3-4/3-5/3-7 调休后要还的班。done=已在本条修改里安排；pending=还没安排
  returnStatus: 'none' | 'done' | 'pending';
  returnDate?: DateStr;
}

// ---------- 排班规则（可在“规则”页里开关、改参数、设拦截或只提示） ----------
export type RuleSeverity = 'hard' | 'soft'; // hard=违规就拦截；soft=只提示

export type RuleConfig =
  | { id: string; type: 'maxConsecutiveWork'; enabled: boolean; severity: RuleSeverity; days: number; exemptNight: boolean }
  | { id: string; type: 'restAfterNight'; enabled: boolean; severity: RuleSeverity }
  | { id: string; type: 'nightWholeWeek'; enabled: boolean; severity: RuleSeverity; shifts: string[] }
  // shift 可以写多个班次，用顿号或逗号分隔（如 “3-2、3-4、3-5、3-7、D”）
  | { id: string; type: 'noShiftOnWeekday'; enabled: boolean; severity: RuleSeverity; shift: string; weekdays: number[] }
  | { id: string; type: 'roundGroupLimit'; enabled: boolean; severity: RuleSeverity; shifts: string[]; max: number }
  // 列出的班次各自有上限，不合计（如 3-6、3-8 各最多 1 个）
  | { id: string; type: 'roundEachLimit'; enabled: boolean; severity: RuleSeverity; shifts: string[]; max: number }
  // 这些班次视为另一个班次，按它的规则约束（如 Z菌、Z破 视为 Z）
  | { id: string; type: 'shiftAlias'; enabled: boolean; severity: RuleSeverity; shifts: string[]; shift: string }
  | { id: string; type: 'minRestDays'; enabled: boolean; severity: RuleSeverity; normal: number; withShift: string; withShiftDays: number }
  // 每天人数：min/max 是周一到周五；weekendMin/weekendMax 有值时周六、周日单独按它判断（如 3 班周末可以多排）
  | ({ id: string; type: 'dailyHeadcount'; enabled: boolean; severity: RuleSeverity; shift: string; min: number; max: number } & WeekendRange)
  // 一组班次各自每天的人数范围（如 2(1)、2(2)、3*、4-1… 每天 0~1 人）
  | ({ id: string; type: 'dailyHeadcountEach'; enabled: boolean; severity: RuleSeverity; shifts: string[]; min: number; max: number } & WeekendRange)
  | { id: string; type: 'noConsecutiveShift'; enabled: boolean; severity: RuleSeverity; shift: string }
  // 几个班次各自有上限，合计还有上限（如 A≤3、T≤3、A+T≤5），放在一条规则里一起判断
  | { id: string; type: 'comboLimit'; enabled: boolean; severity: RuleSeverity; items: { shift: string; max: number }[]; totalMax: number }
  // 这几天不能申请调休（如周六、周日）
  | { id: string; type: 'noLeaveOnWeekday'; enabled: boolean; severity: RuleSeverity; weekdays: number[] }
  // 这些班次不能申请调休（如 3-4、3-5、3-6、3-7）
  | { id: string; type: 'noLeaveShift'; enabled: boolean; severity: RuleSeverity; shifts: string[] }
  // 跨天换班：接了这些有数量限制的班，自动在另一天把同样的班换回给对方，保证一进一出
  | { id: string; type: 'balanceSwap'; enabled: boolean; severity: RuleSeverity; shifts: string[] }
  // 休锁定：排好的“休”不参与调休联动（不会被拉来顶班）
  | { id: string; type: 'lockRest'; enabled: boolean; severity: RuleSeverity };

export interface WeekendRange {
  weekendMin?: number;
  weekendMax?: number;
}

export interface AppSettings {
  operator: string; // 记在修改记录里的操作人
}

export interface AppData {
  schemaVersion: 1;
  revision?: number; // 数据升级到第几版（见 domain/upgrade.ts）
  levels: Level[];
  shifts: ShiftType[];
  people: Person[];
  rounds: Round[];
  currentRoundId: string;
  changes: ChangeSet[];
  lastActiveAt: string | null; // 上次使用时间，用于"欢迎回来"
  rules?: RuleConfig[]; // 没有时用默认规则
  settings?: AppSettings;
  leaveApplications?: LeaveApplication[]; // 下一轮调休申请表（登记后在生成下一轮时自动处理）
  leaveInitial?: Record<PersonId, number>; // 0.2.0 及以前的初始假期（不分法定假和年休假），只留作参考
  leaveConfig?: LeaveConfig; // 假期名称、日期、年度重置；没有时用默认的 13 天法定假 + 5 天年休假
  longLeaves?: LongLeave[]; // 长假登记
  linkCheckedRounds?: string[]; // 点过“导入的调休补记扣假”的轮次：没对上的格子一直标红，直到处理完
  leaveQuota?: Record<PersonId, Record<string, number>>; // 每人每种假的初始天数，没填的按年度设置
}

// 下一轮调休申请：按登记时间先后处理
export interface LeaveApplication {
  id: string;
  personId: PersonId;
  date: DateStr;
  registeredAt: string; // 登记时间，决定处理顺序
  note: string;
  status: 'pending' | 'approved' | 'rejected';
  processedAt?: string;
  reason?: string; // 被拒绝的原因
  summary?: string; // 通过时的顶班安排说明
  changeSetId?: string; // 通过时自动生成的修改记录
  leave?: LeaveRef; // 扣哪一种假；待处理时先占用，被拒绝后退回
  comp?: CompInfo; // 补休明细（不扣假）
  leaveShiftId?: string; // 通过时写进格子的班次
  cellText?: string; // 通过时格子里显示的文字（备注原文，如“补国庆”）
}

// 级别的显示名：级别在前、名称在括号里，如“级别1（技术员）”
export function levelLabel(level: Pick<Level, 'name' | 'shortName'>): string {
  return `${level.shortName}（${level.name}）`;
}

export function cellKey(personId: PersonId, date: DateStr): string {
  return `${personId}|${date}`;
}

export function sameCell(a: CellValue, b: CellValue): boolean {
  if (a === null || b === null) return a === b;
  if ('shiftId' in a) return 'shiftId' in b && a.shiftId === b.shiftId && (a.text ?? '') === (b.text ?? '') && a.leave?.typeId === b.leave?.typeId && a.leave?.ownerId === b.leave?.ownerId && a.comp?.ownerId === b.comp?.ownerId && a.comp?.detail === b.comp?.detail;
  return 'custom' in b && a.custom === b.custom;
}
