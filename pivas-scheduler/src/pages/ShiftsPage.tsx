import { levelLabel } from '../domain/types';
import { useState } from 'react';
import { SaveIndicator } from '../components/SaveIndicator';
import { currentCells, newId } from '../domain/schedule';
import type { AppData, ShiftCategory, ShiftType, TimeSlot } from '../domain/types';
import { useAppStore } from '../store/appStore';

export const CATEGORY_NAMES: Record<ShiftCategory, string> = {
  normal: '普通班',
  special: '特殊班',
  exclusive: '特定班',
  pharmacist: '药师班',
  fixedGroup: '固定小组',
  night: '夜班',
  off: '休息',
  leave: '调休类',
  custom: '自定义',
};

const CATEGORY_COLORS: Record<ShiftCategory, string> = {
  normal: '#ffffff',
  special: '#e7f4ec',
  exclusive: '#c9e8d4',
  pharmacist: '#e8eefa',
  fixedGroup: '#f0eafa',
  night: '#334155',
  off: '#ffffff',
  leave: '#d6e6fb',
  custom: '#f2f4f7',
};

const TIME_NAMES: Record<TimeSlot, string> = { morning: '早', noon: '中', night: '夜', none: '—' };

const COLUMNS = '28px 28px 110px 120px 80px 64px repeat(4, minmax(70px, 1fr)) 64px';

// 新增 / 修改班次时可选的分类和时段（顺序按排班人员的习惯）
const CATEGORY_OPTIONS: ShiftCategory[] = ['special', 'normal', 'fixedGroup', 'exclusive', 'leave', 'custom', 'night', 'pharmacist'];
const TIME_OPTIONS: TimeSlot[] = ['morning', 'noon', 'night', 'none'];

// 调休类班次不分时段、所有级别都能用、本身不能再调休
function categoryDefaults(category: ShiftCategory, levelIds: string[]): Partial<ShiftType> {
  if (category === 'leave') return { category, timeSlot: 'none', canTakeLeave: false, needReturn: false, allowedLevels: levelIds };
  if (category === 'night') return { category, timeSlot: 'night', canTakeLeave: false };
  return { category };
}

export function ShiftsPage({ data }: { data: AppData }) {
  const updateShift = useAppStore((s) => s.updateShift);
  const addShift = useAppStore((s) => s.addShift);
  const deleteShifts = useAppStore((s) => s.deleteShifts);
  const restoreShift = useAppStore((s) => s.restoreShift);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [newName, setNewName] = useState('');
  const [newCategory, setNewCategory] = useState<ShiftCategory | ''>('');
  const [newTime, setNewTime] = useState<TimeSlot | ''>('');
  const levels = [...data.levels].sort((a, b) => a.order - b.order);
  const allShifts = [...data.shifts].sort((a, b) => a.order - b.order);
  const shifts = allShifts.filter((s) => !s.deleted);
  const deletedShifts = allShifts.filter((s) => s.deleted);
  const deletable = shifts.filter((s) => !s.builtIn);
  const picked = deletable.filter((s) => selected.has(s.id));

  // 本轮排了这些班次的格子数
  const usage = (ids: Set<string>) =>
    Object.values(currentCells(data)).filter((v) => v && 'shiftId' in v && ids.has(v.shiftId)).length;

  const remove = (list: ShiftType[]) => {
    if (list.length === 0) return;
    const names = list.map((s) => s.name).join('、');
    if (!window.confirm(`删除班次：${names}？\n\n删除后不再出现在可选列表里；以前排过的格子照常显示。删错了可以在页面最下面“已删除的班次”里恢复。`)) return;
    const ids = new Set(list.map((s) => s.id));
    const used = usage(ids);
    const clear =
      used > 0 &&
      window.confirm(`本轮排班表里有 ${used} 个格子排了这些班次。\n\n点“确定”：把这些格子一起删成空白格（记一条修改，可以撤销）\n点“取消”：格子保留原样，只删除班次`);
    deleteShifts(Array.from(ids), clear);
    setSelected(new Set());
  };

  const toggleLevel = (shift: ShiftType, levelId: string) => {
    const has = shift.allowedLevels.includes(levelId);
    updateShift(shift.id, {
      allowedLevels: has ? shift.allowedLevels.filter((l) => l !== levelId) : [...shift.allowedLevels, levelId],
    });
  };

  const create = () => {
    const name = newName.trim();
    const removed = deletedShifts.find((s) => s.name === name);
    if (removed) {
      restoreShift(removed.id);
      setNewName('');
      return;
    }
    if (!name || shifts.some((s) => s.name === name) || !newCategory || !newTime) return;
    addShift({
      id: newId('s'),
      name,
      category: newCategory,
      timeSlot: newTime,
      canTakeLeave: newCategory !== 'leave' && newCategory !== 'night',
      needReturn: false,
      allowedLevels: newCategory === 'leave' ? levels.map((l) => l.id) : [],
      order: Math.max(...data.shifts.map((s) => s.order)) + 1,
      builtIn: false,
    });
    setNewName('');
    setNewCategory('');
    setNewTime('');
  };

  const duplicate = shifts.some((s) => s.name === newName.trim());
  const restorable = deletedShifts.find((s) => s.name === newName.trim());

  return (
    <>
      <header className="page-header">
        <h1>班次</h1>
        <span className="muted">勾选 = 该级别可以上这个班次。改动立即生效并自动保存</span>
        <div className="spacer" />
        <SaveIndicator />
      </header>
      <div className="page-body">
        <form
          className="menu-row"
          onSubmit={(e) => {
            e.preventDefault();
            create();
          }}
        >
          <h2 style={{ margin: 0, fontSize: 16 }}>班次定义与级别权限</h2>
          <div className="spacer" />
          <input className="input" placeholder="新班次名称，如 补国庆" value={newName} onChange={(e) => setNewName(e.target.value)} aria-label="新班次名称" />
          <select
            className="input"
            value={newCategory}
            onChange={(e) => {
              const c = e.target.value as ShiftCategory;
              setNewCategory(c);
              if (c === 'leave') setNewTime('none');
              if (c === 'night') setNewTime('night');
            }}
            aria-label="新班次分类"
            style={{ color: newCategory ? undefined : 'var(--danger)' }}
          >
            <option value="">分类（必选）</option>
            {CATEGORY_OPTIONS.map((c) => (
              <option key={c} value={c}>
                {CATEGORY_NAMES[c]}
              </option>
            ))}
          </select>
          <select
            className="input"
            value={newTime}
            onChange={(e) => setNewTime(e.target.value as TimeSlot)}
            aria-label="新班次时段"
            style={{ color: newTime ? undefined : 'var(--danger)' }}
          >
            <option value="">时段（必选）</option>
            {TIME_OPTIONS.map((t) => (
              <option key={t} value={t}>
                {t === 'none' ? '——（不区分时段）' : TIME_NAMES[t]}
              </option>
            ))}
          </select>
          {restorable ? (
            <button className="btn primary" type="submit">
              恢复已删除的 {restorable.name}
            </button>
          ) : (
            <button className="btn primary" type="submit" disabled={!newName.trim() || duplicate || !newCategory || !newTime}>
              ＋ 新增班次
            </button>
          )}
          {duplicate && <span className="muted" style={{ color: 'var(--danger)' }}>已有同名班次，可以在下面表格里直接改它的分类和时段</span>}
        </form>

        <div className="menu-row" style={{ gap: 8 }}>
          <span className="muted">自定义班次和节日补休（标“自定义”的）可以删除，系统自带的班次只能改属性。</span>
          <div className="spacer" />
          <button
            className="btn"
            disabled={deletable.length === 0}
            onClick={() => setSelected(picked.length === deletable.length ? new Set() : new Set(deletable.map((s) => s.id)))}
          >
            {picked.length === deletable.length && deletable.length > 0 ? '取消全选' : `全选自定义班次（${deletable.length}）`}
          </button>
          <button className="btn" style={{ color: 'var(--danger)' }} disabled={picked.length === 0} onClick={() => remove(picked)}>
            批量删除选中的 {picked.length} 个
          </button>
        </div>

        <div className="card" style={{ overflowX: 'auto' }}>
          <div style={{ minWidth: 860 }}>
            <div className="table-row table-head" style={{ gridTemplateColumns: COLUMNS }}>
              <span />
              <span />
              <span>班次</span>
              <span>分类</span>
              <span className="center">时段</span>
              <span className="center">可调休</span>
              {levels.map((l) => (
                <span key={l.id} className="center">
                  {levelLabel(l)}
                </span>
              ))}
              <span />
            </div>
            {shifts.map((s) => (
              <div key={s.id} className="table-row" style={{ gridTemplateColumns: COLUMNS }}>
                <span className="center">
                  {!s.builtIn && (
                    <input
                      type="checkbox"
                      checked={selected.has(s.id)}
                      onChange={() => {
                        const next = new Set(selected);
                        if (next.has(s.id)) next.delete(s.id);
                        else next.add(s.id);
                        setSelected(next);
                      }}
                      aria-label={`选中 ${s.name}`}
                    />
                  )}
                </span>
                <span>
                  <span className="swatch" style={{ display: 'inline-block', background: CATEGORY_COLORS[s.category] }} />
                </span>
                <span style={{ fontWeight: 500 }}>
                  {s.name}
                  {!s.builtIn && <span className="badge blue" style={{ marginLeft: 4, fontSize: 10 }}>自定义</span>}
                </span>
                <span>
                  {s.builtIn ? (
                    <span className="badge gray">{CATEGORY_NAMES[s.category]}</span>
                  ) : (
                    <select
                      className="input"
                      style={{ height: 26, fontSize: 12, padding: '0 4px' }}
                      value={s.category}
                      onChange={(e) => updateShift(s.id, categoryDefaults(e.target.value as ShiftCategory, levels.map((l) => l.id)))}
                      aria-label={`${s.name} 分类`}
                    >
                      {CATEGORY_OPTIONS.map((c) => (
                        <option key={c} value={c}>
                          {CATEGORY_NAMES[c]}
                        </option>
                      ))}
                    </select>
                  )}
                </span>
                <span className="center">
                  {s.builtIn ? (
                    TIME_NAMES[s.timeSlot]
                  ) : (
                    <select
                      className="input"
                      style={{ height: 26, fontSize: 12, padding: '0 4px' }}
                      value={s.timeSlot}
                      onChange={(e) => updateShift(s.id, { timeSlot: e.target.value as TimeSlot })}
                      aria-label={`${s.name} 时段`}
                    >
                      {TIME_OPTIONS.map((t) => (
                        <option key={t} value={t}>
                          {TIME_NAMES[t]}
                        </option>
                      ))}
                    </select>
                  )}
                </span>
                <span className="center">
                  <input type="checkbox" checked={s.canTakeLeave} onChange={() => updateShift(s.id, { canTakeLeave: !s.canTakeLeave })} aria-label={`${s.name} 可调休`} />
                </span>
                {levels.map((l) => (
                  <span key={l.id} className="center">
                    <input type="checkbox" checked={s.allowedLevels.includes(l.id)} onChange={() => toggleLevel(s, l.id)} aria-label={`${levelLabel(l)}可上${s.name}`} />
                  </span>
                ))}
                <span className="center">
                  {!s.builtIn && (
                    <button className="menu-link danger" style={{ padding: '2px 6px' }} onClick={() => remove([s])} aria-label={`删除 ${s.name}`}>
                      删除
                    </button>
                  )}
                </span>
              </div>
            ))}
          </div>
        </div>

        {deletedShifts.length > 0 && (
          <div className="card" style={{ padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 8 }}>
            <strong style={{ fontSize: 13 }}>已删除的班次</strong>
            <span className="muted" style={{ fontSize: 12 }}>不出现在可选列表里；以前排过的格子照常显示。点“恢复”可以重新使用。</span>
            <div className="menu-row">
              {deletedShifts.map((s) => (
                <span key={s.id} className="chip" style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                  {s.name}
                  <button className="menu-link" style={{ padding: 0, color: 'var(--primary)' }} onClick={() => restoreShift(s.id)}>
                    恢复
                  </button>
                </span>
              ))}
            </div>
          </div>
        )}
      </div>
    </>
  );
}
