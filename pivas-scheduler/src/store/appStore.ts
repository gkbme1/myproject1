import { create } from 'zustand';
import { newApplication, processApplications } from '../domain/applications';
import { currentCells, lastAppliedIndex, makeChangeSet, redoCandidateIndex, roundChanges } from '../domain/schedule';
import { cellKey } from '../domain/types';
import type { ChangeExtra } from '../domain/schedule';
import type { AppData, AppSettings, CellChange, ChangeKind, CompInfo, LeaveApplication, LeaveConfig, LeaveRef, LongLeave, Person, Round, RuleConfig, ShiftId, ShiftType } from '../domain/types';
import { createSeedData } from '../domain/seed';
import { upgradeData } from '../domain/upgrade';
import { leaveCell, planFillBlanks } from '../domain/leave';
import type { LeaveOption } from '../domain/leave';
import { applyReturnLetters } from '../domain/returnLetters';
import { saveAppData, saveAppDataSync } from '../persistence/storage';

export type PageId = 'schedule' | 'leave' | 'people' | 'shifts' | 'rules' | 'stats' | 'data' | 'settings';
export type ScheduleTab = 'grid' | 'history' | 'requests' | 'applications';
export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

interface AppState {
  data: AppData | null;
  loadError: string;
  page: PageId;
  scheduleTab: ScheduleTab;
  saveStatus: SaveStatus;
  savedAt: string | null;
  saveError: string;
  showResume: boolean;
  previousActiveAt: string | null;
  historyFocus: { personId: string; date: string } | null; // 修改历史页顶部要展开修改链的格子

  openCellHistory(personId: string, date: string): void;
  clearHistoryFocus(): void;

  needsFirstImport: boolean; // 第一次使用，还没有任何排班数据

  init(data: AppData | null): void;
  replaceData(data: AppData): void; // 导入 Excel 后整体换成新数据
  loadSampleData(): void;
  setLoadError(message: string): void;
  setPage(page: PageId): void;
  setScheduleTab(tab: ScheduleTab): void;
  dismissResume(): void;

  commitChange(kind: ChangeKind, title: string, changes: CellChange[], extra?: ChangeExtra): void;
  updateRules(rules: RuleConfig[]): void;
  updateSettings(patch: Partial<AppSettings>): void;
  switchRound(roundId: string): void;
  // returnLetters：先把别的级别上的字母班还给药师的空白格，再处理调休申请
  // fillBlanks：最后剩下的空白格自动填入每人可以用的假期
  addRound(round: Round, processApplications?: boolean, returnLetters?: boolean, fillBlanks?: boolean): void;
  addApplication(personId: string, date: string, note: string, leave?: LeaveRef, comp?: CompInfo): void;
  removeApplication(id: string): void;
  clearApplications(): void;
  setApplicationLeave(id: string, option: Pick<LeaveOption, 'ref' | 'text' | 'comp'>): void;
  saveLongLeave(leave: LongLeave): void; // 登记 / 修改长假
  removeLongLeave(id: string): void;
  setLinkChecked(roundId: string, on: boolean): void; // 没对上假期的调休格子标红
  setLeaveQuota(values: Record<string, Record<string, number>>): void; // 每人每种假的初始天数
  setLeaveConfig(config: LeaveConfig): void;
  addPerson(person: Person, addToCurrentRound: boolean): void;
  addPersonToRound(personId: string): void;
  removePersonFromRound(personId: string): void;
  deletePerson(personId: string): void;
  setRoundPersonOrder(personIds: string[]): void;
  restoreData(data: AppData): void;
  undo(): void;
  redo(): void;

  updateShift(shiftId: ShiftId, patch: Partial<ShiftType>): void;
  addShift(shift: ShiftType): void;
  // 删除班次（只能删自定义的）：从可选列表里去掉；clearCells=true 时把本轮用到这些班次的格子删成空白格（记一条修改，可撤销）
  deleteShifts(shiftIds: ShiftId[], clearCells: boolean): void;
  restoreShift(shiftId: ShiftId): void;
  updatePerson(personId: string, patch: Partial<Person>): void;
}

// 本轮排班表里的人员顺序；老数据没有记录时按人员列表补出来再改
function withRoundPeople(data: AppData, fn: (ids: string[]) => string[]): AppData {
  return {
    ...data,
    rounds: data.rounds.map((r) => {
      if (r.id !== data.currentRoundId) return r;
      const ids = r.personIds ?? [...data.people].sort((a, b) => a.order - b.order).map((p) => p.id);
      return { ...r, personIds: fn(ids) };
    }),
  };
}

// 新人排在本轮同级别最后一个人的后面（序号连续），这个级别还没人时排在最后
function insertByLevel(data: AppData, ids: string[], personId: string): string[] {
  const levelId = data.people.find((p) => p.id === personId)?.levelId;
  const rest = ids.filter((id) => id !== personId);
  let at = -1;
  rest.forEach((id, i) => {
    if (data.people.find((p) => p.id === id)?.levelId === levelId) at = i;
  });
  return at < 0 ? [...rest, personId] : [...rest.slice(0, at + 1), personId, ...rest.slice(at + 1)];
}

const SAVE_DELAY_MS = 300;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

// 关闭窗口时如果还有排队中的保存，立刻同步写掉，保证最后一步不丢
window.addEventListener('beforeunload', () => {
  if (!saveTimer) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  const data = useAppStore.getState().data;
  if (data) saveAppDataSync({ ...data, lastActiveAt: new Date().toISOString() });
});

export const useAppStore = create<AppState>((set, get) => {
  // 每次数据变化都安排一次保存；连续操作只写最后一次
  const scheduleSave = () => {
    if (saveTimer) clearTimeout(saveTimer);
    set({ saveStatus: 'saving' });
    saveTimer = setTimeout(async () => {
      saveTimer = null;
      const data = get().data;
      if (!data) return;
      try {
        const savedAt = await saveAppData({ ...data, lastActiveAt: new Date().toISOString() });
        set({ saveStatus: 'saved', savedAt, saveError: '' });
      } catch (e) {
        set({ saveStatus: 'error', saveError: e instanceof Error ? e.message : String(e) });
      }
    }, SAVE_DELAY_MS);
  };

  const updateData = (fn: (data: AppData) => AppData) => {
    const data = get().data;
    if (!data) return;
    set({ data: fn(data) });
    scheduleSave();
  };

  return {
    data: null,
    loadError: '',
    page: 'schedule',
    scheduleTab: 'grid',
    saveStatus: 'idle',
    savedAt: null,
    saveError: '',
    showResume: false,
    previousActiveAt: null,
    historyFocus: null,
    needsFirstImport: false,

    openCellHistory(personId, date) {
      set({ page: 'schedule', scheduleTab: 'history', historyFocus: { personId, date } });
    },
    clearHistoryFocus() {
      set({ historyFocus: null });
    },

    init(loaded) {
      if (!loaded) {
        set({ needsFirstImport: true });
        return;
      }
      const data = upgradeData(loaded);
      set({
        data,
        previousActiveAt: data.lastActiveAt,
        showResume: !!data.lastActiveAt,
      });
      scheduleSave();
    },
    replaceData(data) {
      data = upgradeData(data);
      set({ data, needsFirstImport: false, page: 'schedule', scheduleTab: 'grid', historyFocus: null, showResume: false });
      scheduleSave();
    },
    loadSampleData() {
      set({ data: createSeedData(), needsFirstImport: false, page: 'schedule', scheduleTab: 'grid' });
      scheduleSave();
    },
    setLoadError(message) {
      set({ loadError: message });
    },
    setPage(page) {
      set({ page });
    },
    setScheduleTab(tab) {
      set({ page: 'schedule', scheduleTab: tab });
    },
    dismissResume() {
      set({ showResume: false });
    },

    commitChange(kind, title, changes, extra = {}) {
      if (changes.length === 0) return;
      updateData((data) => ({
        ...data,
        changes: [...data.changes, makeChangeSet(data.currentRoundId, kind, title, changes, { operator: data.settings?.operator, ...extra })],
      }));
    },
    updateRules(rules) {
      updateData((data) => ({ ...data, rules }));
    },
    updateSettings(patch) {
      updateData((data) => ({ ...data, settings: { operator: '管理员', ...data.settings, ...patch } }));
    },
    switchRound(roundId) {
      updateData((data) => ({ ...data, currentRoundId: roundId }));
      set({ historyFocus: null });
    },
    addRound(round, processApps = false, returnLetters = false, fillBlanks = false) {
      let processed = false;
      updateData((data) => {
        let next: AppData = { ...data, rounds: [...data.rounds, round], currentRoundId: round.id };
        if (returnLetters) {
          next = applyReturnLetters(next, round.id).data;
        }
        if (processApps) {
          const result = processApplications(next, round.id);
          processed = result.approved + result.rejected > 0;
          next = result.data;
        }
        if (fillBlanks) {
          const { changes } = planFillBlanks(next, round.id);
          if (changes.length > 0) {
            const cs = makeChangeSet(round.id, 'fillLeave', `空白格自动填入假期：${changes.length} 格`, changes, { operator: data.settings?.operator });
            next = { ...next, changes: [...next.changes, cs] };
          }
        }
        return next;
      });
      set({ page: 'schedule', scheduleTab: processed ? 'applications' : 'grid', historyFocus: null });
    },
    addApplication(personId, date, note, leave, comp) {
      updateData((data) => ({ ...data, leaveApplications: [...(data.leaveApplications ?? []), newApplication(personId, date, note, leave, comp)] }));
    },
    removeApplication(id) {
      updateData((data) => ({ ...data, leaveApplications: (data.leaveApplications ?? []).filter((a) => a.id !== id) }));
    },
    clearApplications() {
      updateData((data) => ({ ...data, leaveApplications: [] }));
    },
    setApplicationLeave(id, option) {
      // 改扣哪一种假：待处理的只改登记；已安排的连排班表里那一格一起改，改动记入修改记录。原来占用的假自动退回
      updateData((data) => {
        const app = (data.leaveApplications ?? []).find((a) => a.id === id);
        if (!app) return data;
        const to = leaveCell(data, option);
        const patch: Partial<LeaveApplication> = { note: option.text, leave: option.ref ?? undefined, comp: option.comp };
        const cs = data.changes.find((c) => c.id === app.changeSetId);
        const approved = app.status === 'approved' && !!cs && !cs.undone;
        if (approved) Object.assign(patch, { leaveShiftId: to.shiftId, cellText: to.text });
        const leaveApplications = (data.leaveApplications ?? []).map((a) => (a.id === id ? { ...a, ...patch } : a));
        if (!approved) return { ...data, leaveApplications };
        const from = currentCells(data, cs.roundId)[cellKey(app.personId, app.date)] ?? null;
        const isLeave = !!from && 'shiftId' in from && data.shifts.find((s) => s.id === from.shiftId)?.category === 'leave';
        if (!isLeave) return data; // 这一格后来已经改成别的班了，不再动它
        const person = data.people.find((p) => p.id === app.personId)?.name ?? '';
        const change = makeChangeSet(cs.roundId, 'manual', `${person} ${app.date.slice(5).replace('-', '/')} 假期改为 ${option.text}`, [
          { personId: app.personId, date: app.date, from, to, role: 'requester' },
        ], { operator: data.settings?.operator });
        return { ...data, leaveApplications, changes: [...data.changes, change] };
      });
    },
    saveLongLeave(leave) {
      updateData((data) => ({
        ...data,
        longLeaves: [...(data.longLeaves ?? []).filter((l) => l.id !== leave.id), leave],
        // 以前没填日期、直接冻结的人，填了日期就按日期算
        people: data.people.map((p) => (p.id === leave.personId && p.status === 'frozen' ? { ...p, status: 'active' } : p)),
      }));
    },
    removeLongLeave(id) {
      updateData((data) => ({ ...data, longLeaves: (data.longLeaves ?? []).filter((l) => l.id !== id) }));
    },
    setLinkChecked(roundId, on) {
      updateData((data) => {
        const rest = (data.linkCheckedRounds ?? []).filter((id) => id !== roundId);
        return { ...data, linkCheckedRounds: on ? [...rest, roundId] : rest };
      });
    },
    setLeaveQuota(values) {
      updateData((data) => {
        const leaveQuota = { ...data.leaveQuota };
        for (const [pid, patch] of Object.entries(values)) leaveQuota[pid] = { ...leaveQuota[pid], ...patch };
        return { ...data, leaveQuota };
      });
    },
    setLeaveConfig(leaveConfig) {
      updateData((data) => ({ ...data, leaveConfig }));
    },
    addPerson(person, addToCurrentRound) {
      updateData((data) => {
        const next = { ...data, people: [...data.people, person] };
        return addToCurrentRound ? withRoundPeople(next, (ids) => insertByLevel(next, ids, person.id)) : next;
      });
    },
    addPersonToRound(personId) {
      updateData((data) => withRoundPeople(data, (ids) => (ids.includes(personId) ? ids : insertByLevel(data, ids, personId))));
    },
    removePersonFromRound(personId) {
      updateData((data) => withRoundPeople(data, (ids) => ids.filter((id) => id !== personId)));
    },
    deletePerson(personId) {
      updateData((data) => {
        const { [personId]: _removed, ...leaveInitial } = data.leaveInitial ?? {};
        const { [personId]: _quota, ...leaveQuota } = data.leaveQuota ?? {};
        return {
          ...data,
          people: data.people.filter((p) => p.id !== personId),
          rounds: data.rounds.map((r) => (r.personIds ? { ...r, personIds: r.personIds.filter((id) => id !== personId) } : r)),
          leaveApplications: (data.leaveApplications ?? []).filter((a) => a.personId !== personId),
          longLeaves: (data.longLeaves ?? []).filter((l) => l.personId !== personId),
          leaveInitial,
          leaveQuota,
        };
      });
    },
    setRoundPersonOrder(personIds) {
      updateData((data) => ({
        ...data,
        rounds: data.rounds.map((r) => (r.id === data.currentRoundId ? { ...r, personIds } : r)),
      }));
    },
    restoreData(data) {
      data = upgradeData(data);
      set({ data, page: 'schedule', scheduleTab: 'grid', historyFocus: null, showResume: false });
      scheduleSave();
    },

    undo() {
      updateData((data) => {
        const own = roundChanges(data, data.currentRoundId);
        const idx = lastAppliedIndex(own);
        if (idx < 0) return data;
        const targetId = own[idx].id;
        return {
          ...data,
          changes: data.changes.map((c) => (c.id === targetId ? { ...c, undone: true, undoneAt: new Date().toISOString() } : c)),
        };
      });
    },

    redo() {
      updateData((data) => {
        const own = roundChanges(data, data.currentRoundId);
        const idx = redoCandidateIndex(own);
        if (idx < 0) return data;
        const targetId = own[idx].id;
        return {
          ...data,
          changes: data.changes.map((c) => (c.id === targetId ? { ...c, undone: false, undoneAt: undefined } : c)),
        };
      });
    },

    updateShift(shiftId, patch) {
      updateData((data) => ({
        ...data,
        shifts: data.shifts.map((s) => (s.id === shiftId ? { ...s, ...patch } : s)),
      }));
    },
    addShift(shift) {
      updateData((data) => ({ ...data, shifts: [...data.shifts, shift] }));
    },
    deleteShifts(shiftIds, clearCells) {
      updateData((data) => {
        const ids = new Set(shiftIds.filter((id) => data.shifts.some((s) => s.id === id && !s.builtIn)));
        if (ids.size === 0) return data;
        const shifts = data.shifts.map((s) => (ids.has(s.id) ? { ...s, deleted: true } : s));
        if (!clearCells) return { ...data, shifts };
        const cells = currentCells(data);
        const changes: CellChange[] = [];
        for (const [key, value] of Object.entries(cells)) {
          if (!value || !('shiftId' in value) || !ids.has(value.shiftId)) continue;
          const [personId, date] = key.split('|');
          changes.push({ personId, date, from: value, to: null, role: 'manual' });
        }
        const names = data.shifts.filter((s) => ids.has(s.id)).map((s) => s.name).join('、');
        return {
          ...data,
          shifts,
          changes:
            changes.length > 0
              ? [...data.changes, makeChangeSet(data.currentRoundId, 'delete', `删除班次 ${names}：本轮 ${changes.length} 个格子变成空白格`, changes, { operator: data.settings?.operator })]
              : data.changes,
        };
      });
    },
    restoreShift(shiftId) {
      updateData((data) => ({ ...data, shifts: data.shifts.map((s) => (s.id === shiftId ? { ...s, deleted: false } : s)) }));
    },
    updatePerson(personId, patch) {
      updateData((data) => ({
        ...data,
        people: data.people.map((p) => (p.id === personId ? { ...p, ...patch } : p)),
      }));
    },
  };
});
