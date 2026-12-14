import { useMemo, useRef, useState } from 'react';
import { nextRoundDates } from '../../domain/applications';
import { formatDateTime, shortDate, weekdayName } from '../../domain/dates';
import type { AppData, LeaveApplication, Person } from '../../domain/types';
import { levelLabel } from '../../domain/types';
import { useAppStore } from '../../store/appStore';

const NOTE_TYPE = '__note';

const STATUS_TEXT = { pending: '待处理', approved: '已安排', rejected: '已拒绝' } as const;

// 下一轮调休申请表：按日期登记，生成下一轮时按登记先后自动安排
export function ApplicationsView({ data }: { data: AppData }) {
  const addApplication = useAppStore((s) => s.addApplication);
  const removeApplication = useAppStore((s) => s.removeApplication);
  const clearApplications = useAppStore((s) => s.clearApplications);
  const setApplicationType = useAppStore((s) => s.setApplicationType);

  const apps = useMemo(() => [...(data.leaveApplications ?? [])].sort((a, b) => a.registeredAt.localeCompare(b.registeredAt)), [data.leaveApplications]);
  const nextDates = nextRoundDates(data);
  const [name, setName] = useState('');
  const [date, setDate] = useState(nextDates[0]);
  const [note, setNote] = useState('');

  const peopleById = new Map(data.people.map((p) => [p.id, p]));
  const shiftsById = new Map(data.shifts.map((s) => [s.id, s]));
  const leaveShifts = data.shifts.filter((s) => s.category === 'leave' && !s.deleted).sort((a, b) => a.order - b.order);
  const order = new Map(apps.map((a, i) => [a.id, i + 1]));
  const person = data.people.find((p) => p.name === name.trim());
  const duplicate = !!person && apps.some((a) => a.personId === person.id && a.date === date && a.status === 'pending');

  // 表格的行：下一轮的 14 天，加上以前登记过、还没清除的日期
  const rows = Array.from(new Set([...nextDates, ...apps.map((a) => a.date)])).sort();
  const changeById = new Map(data.changes.map((c) => [c.id, c]));
  const undone = (a: LeaveApplication) => a.status === 'approved' && !!a.changeSetId && !!changeById.get(a.changeSetId)?.undone;

  const chipStyle = (a: LeaveApplication) => {
    if (undone(a)) return { background: '#f2f4f7', borderColor: '#d0d5dd', color: 'var(--muted)', textDecoration: 'line-through' };
    if (a.status === 'approved') return { background: '#2f6feb', borderColor: '#2f6feb', color: '#fff' };
    if (a.status === 'rejected') return { background: '#e5484d', borderColor: '#e5484d', color: '#fff' };
    return { background: '#fff', borderColor: '#98a2b3', color: 'var(--ink)' };
  };

  const register = () => {
    if (!person || duplicate) return;
    addApplication(person.id, date, note.trim());
    setName('');
    setNote('');
  };

  const counts = { pending: 0, approved: 0, rejected: 0 };
  apps.forEach((a) => counts[a.status]++);

  return (
    <>
      <section className="card" style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="menu-row" style={{ gap: 14 }}>
          <h2 style={{ margin: 0, fontSize: 16 }}>下一轮调休申请表</h2>
          <span className="muted" style={{ fontSize: 13 }}>
            下一轮 {shortDate(nextDates[0])} ~ {shortDate(nextDates[nextDates.length - 1])}。点“生成下一轮”时按登记先后自动安排：能安排的蓝底，安排不了的红底并写明原因。
          </span>
          <div className="spacer" />
          <span style={{ fontSize: 13 }}>
            待处理 <b>{counts.pending}</b>　已安排 <b style={{ color: '#2f6feb' }}>{counts.approved}</b>　已拒绝 <b style={{ color: '#e5484d' }}>{counts.rejected}</b>
          </span>
          <button
            className="btn"
            disabled={apps.length === 0}
            onClick={() => window.confirm('清除全部申请记录（包括已安排和已拒绝的）？\n已经安排进排班表的调休不受影响。请先确认剩余假期已统计完。') && clearApplications()}
          >
            清除全部记录
          </button>
        </div>
        <form
          className="menu-row"
          onSubmit={(e) => {
            e.preventDefault();
            register();
          }}
        >
          <PersonPicker data={data} value={name} onChange={setName} />
          <select className="input" value={date} onChange={(e) => setDate(e.target.value)} aria-label="调休日期">
            {nextDates.map((d) => (
              <option key={d} value={d}>
                {shortDate(d)} {weekdayName(d)}
              </option>
            ))}
          </select>
          <input className="input" placeholder="备注，如 补国庆（会写进排班表）" aria-label="备注" value={note} onChange={(e) => setNote(e.target.value)} style={{ width: 230 }} />
          <button className="btn primary" type="submit" disabled={!person || duplicate}>
            登记
          </button>
          {name.trim() && !person && <span className="muted" style={{ color: 'var(--danger)' }}>没有这个人</span>}
          {duplicate && <span className="muted" style={{ color: 'var(--danger)' }}>这个人这一天已经登记过</span>}
        </form>
      </section>

      <section className="card" style={{ overflowX: 'auto' }}>
        <div style={{ minWidth: 700 }}>
          <div className="table-row table-head" style={{ gridTemplateColumns: '110px 1fr' }}>
            <span>日期</span>
            <span>申请人（按登记先后，数字是登记序号）</span>
          </div>
          {rows.map((d) => {
            const list = apps.filter((a) => a.date === d);
            return (
              <div key={d} className="table-row" style={{ gridTemplateColumns: '110px 1fr', minHeight: 36, background: nextDates.includes(d) ? '#fff' : '#f7f9fb' }}>
                <span style={{ fontWeight: 500 }}>
                  {shortDate(d)} {weekdayName(d)}
                </span>
                <span className="menu-row" style={{ gap: 6, padding: '4px 8px' }}>
                  {list.length === 0 && <span className="muted">—</span>}
                  {list.map((a) => (
                    <span
                      key={a.id}
                      className="chip"
                      style={{ ...chipStyle(a), cursor: 'default' }}
                      title={a.status === 'approved' ? a.summary : a.status === 'rejected' ? a.reason : '待生成下一轮时处理'}
                    >
                      <b style={{ fontSize: 11, opacity: 0.85 }}>{order.get(a.id)}</b>
                      {peopleById.get(a.personId)?.name}
                    </span>
                  ))}
                </span>
              </div>
            );
          })}
        </div>
      </section>

      {apps.length > 0 && (
        <section className="card" style={{ overflowX: 'auto' }}>
          <div style={{ minWidth: 1000 }}>
            <div className="table-row table-head" style={{ gridTemplateColumns: '48px 80px 100px 80px 110px 1fr 110px 60px' }}>
              <span>序号</span>
              <span>申请人</span>
              <span>日期</span>
              <span>状态</span>
              <span>调休类型</span>
              <span>安排结果 / 拒绝原因</span>
              <span>登记时间</span>
              <span />
            </div>
            {apps.map((a) => (
              <div
                key={a.id}
                className="table-row"
                style={{
                  gridTemplateColumns: '48px 80px 100px 80px 110px 1fr 110px 60px',
                  fontSize: 13,
                  background: undone(a) ? '#f7f9fb' : a.status === 'approved' ? '#e8f0fe' : a.status === 'rejected' ? '#fdecec' : '#fff',
                }}
              >
                <span>{order.get(a.id)}</span>
                <span style={{ fontWeight: 500 }}>{peopleById.get(a.personId)?.name}</span>
                <span>
                  {shortDate(a.date)} {weekdayName(a.date)}
                </span>
                <span style={{ fontWeight: 700, color: a.status === 'approved' ? '#1d4ed8' : a.status === 'rejected' ? '#b42318' : 'var(--ink-2)' }}>
                  {undone(a) ? '已撤销' : STATUS_TEXT[a.status]}
                </span>
                <span>
                  {a.status === 'approved' && !undone(a) ? (
                    <select
                      className="input"
                      style={{ height: 28, maxWidth: 104 }}
                      value={a.cellText ? NOTE_TYPE : a.leaveShiftId}
                      onChange={(e) => e.target.value !== NOTE_TYPE && setApplicationType(a.id, e.target.value)}
                      aria-label="调休类型"
                      title={a.cellText ? '排班表里显示备注原文，按调休算' : undefined}
                    >
                      {a.cellText && <option value={NOTE_TYPE}>{a.cellText}</option>}
                      {leaveShifts.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className="muted">{a.cellText || (a.leaveShiftId ? shiftsById.get(a.leaveShiftId)?.name : a.note ? `按备注：${a.note}` : '—')}</span>
                  )}
                </span>
                <span style={{ fontSize: 12, lineHeight: 1.6, padding: '4px 8px' }}>
                  {a.status === 'approved' ? a.summary : a.status === 'rejected' ? a.reason : a.note || <span className="muted">生成下一轮时处理</span>}
                </span>
                <span className="muted">{formatDateTime(a.registeredAt)}</span>
                <span>
                  {a.status === 'pending' && (
                    <button className="btn" style={{ height: 26 }} onClick={() => removeApplication(a.id)}>
                      删除
                    </button>
                  )}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

// 申请人选择：输入姓名筛选，下拉按级别分组列出全部人员，可滚动（系统自带的 datalist 在 Electron 里显示不全）
function PersonPicker({ data, value, onChange }: { data: AppData; value: string; onChange(v: string): void }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const levels = [...data.levels].sort((a, b) => a.order - b.order);
  const q = value.trim();
  const groups = levels
    .map((l) => ({
      level: l,
      people: data.people
        .filter((p) => p.levelId === l.id && p.status !== 'frozen' && (!q || p.name.includes(q)))
        .sort((a, b) => a.order - b.order),
    }))
    .filter((g) => g.people.length > 0);
  const flat: Person[] = groups.flatMap((g) => g.people);

  const pick = (p: Person) => {
    onChange(p.name);
    setOpen(false);
  };
  const move = (delta: number) => {
    if (flat.length === 0) return;
    const next = (active + delta + flat.length) % flat.length;
    setActive(next);
    listRef.current?.querySelector(`[data-index="${next}"]`)?.scrollIntoView({ block: 'nearest' });
  };

  return (
    <div style={{ position: 'relative' }}>
      <input
        className="input"
        placeholder="申请人姓名"
        aria-label="申请人"
        role="combobox"
        aria-expanded={open}
        value={value}
        style={{ width: 130 }}
        onChange={(e) => {
          onChange(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (!open) setOpen(true);
            else move(1);
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            move(-1);
          } else if (e.key === 'Escape') {
            setOpen(false);
          } else if (e.key === 'Enter' && open && flat[active] && flat[active].name !== q) {
            e.preventDefault();
            pick(flat[active]);
          }
        }}
      />
      {open && (
        <div
          ref={listRef}
          role="listbox"
          className="card"
          style={{ position: 'absolute', top: '100%', left: 0, marginTop: 2, zIndex: 50, width: 220, maxHeight: 360, overflowY: 'auto', boxShadow: '0 8px 24px rgba(16,24,40,.16)', padding: '4px 0' }}
          // 点列表时不让输入框失焦，否则还没选上列表就关了
          onMouseDown={(e) => e.preventDefault()}
        >
          {flat.length === 0 && <div className="muted" style={{ padding: '8px 12px' }}>没有匹配的人</div>}
          {groups.map((g) => (
            <div key={g.level.id}>
              <div className="muted" style={{ padding: '6px 12px 2px', fontSize: 11, fontWeight: 600 }}>
                {levelLabel(g.level)} · {g.people.length} 人
              </div>
              {g.people.map((p) => {
                const i = flat.indexOf(p);
                return (
                  <div
                    key={p.id}
                    role="option"
                    aria-selected={i === active}
                    data-index={i}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => pick(p)}
                    style={{ padding: '5px 12px', fontSize: 13, cursor: 'pointer', background: i === active ? '#e8f0fe' : undefined, color: g.level.nameColor }}
                  >
                    {p.name}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
