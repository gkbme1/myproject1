import { Fragment, useMemo, useRef, useState } from 'react';
import { nextRoundDates } from '../../domain/applications';
import { formatDateTime, shortDate, weekdayName } from '../../domain/dates';
import type { AppData, LeaveApplication, Person } from '../../domain/types';
import { cellKey, levelLabel } from '../../domain/types';
import { describeLeaveRef, LeaveBook } from '../../domain/leave';
import type { LeaveOption } from '../../domain/leave';
import { LeaveChooser } from '../LeaveChooser';
import { useAppStore } from '../../store/appStore';

const STATUS_TEXT = { pending: '待处理', approved: '已安排', rejected: '已拒绝' } as const;

// 下一轮调休申请表：按日期登记，生成下一轮时按登记先后自动安排
export function ApplicationsView({ data }: { data: AppData }) {
  const addApplication = useAppStore((s) => s.addApplication);
  const removeApplication = useAppStore((s) => s.removeApplication);
  const clearApplications = useAppStore((s) => s.clearApplications);
  const setApplicationLeave = useAppStore((s) => s.setApplicationLeave);

  const apps = useMemo(() => [...(data.leaveApplications ?? [])].sort((a, b) => a.registeredAt.localeCompare(b.registeredAt)), [data.leaveApplications]);
  const nextDates = nextRoundDates(data);
  const [name, setName] = useState('');
  const [date, setDate] = useState(nextDates[0]);
  const [picked, setPicked] = useState<LeaveOption | null>(null); // 手动选的假；没选时按扣减顺序自动填
  const [noteEdit, setNoteEdit] = useState<string | null>(null); // 手动改过的备注文字
  const [editing, setEditing] = useState<string | null>(null);

  const peopleById = new Map(data.people.map((p) => [p.id, p]));
  const order = new Map(apps.map((a, i) => [a.id, i + 1]));
  const person = data.people.find((p) => p.name === name.trim());
  const duplicate = !!person && apps.some((a) => a.personId === person.id && a.date === date && a.status === 'pending');

  const auto = useMemo(() => (person ? new LeaveBook(data).next(person.id, date) : null), [data, person, date]);
  const chosen = picked ?? auto;
  const note = noteEdit ?? chosen?.text ?? '';
  // 换了人或日期，重新自动填
  const resetChoice = () => {
    setPicked(null);
    setNoteEdit(null);
  };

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
    if (!person || duplicate || !chosen) return;
    addApplication(person.id, date, note.trim() || chosen.text, chosen.ref ?? undefined, chosen.comp);
    setName('');
    resetChoice();
  };

  const counts = { pending: 0, approved: 0, rejected: 0 };
  apps.forEach((a) => counts[a.status]++);

  return (
    <>
      <section className="card" style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="menu-row" style={{ gap: 14 }}>
          <h2 style={{ margin: 0, fontSize: 16 }}>下一轮调休申请表</h2>
          <span className="muted" style={{ fontSize: 13 }}>
            下一轮 {shortDate(nextDates[0])} ~ {shortDate(nextDates[nextDates.length - 1])}。点“生成下一轮”时按登记先后自动安排：能安排的蓝底，安排不了的红底并写明原因。登记后先占用假期，被拒绝自动退回。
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
          <PersonPicker data={data} value={name} onChange={(v) => (setName(v), resetChoice())} />
          <select className="input" value={date} onChange={(e) => (setDate(e.target.value), resetChoice())} aria-label="调休日期">
            {nextDates.map((d) => (
              <option key={d} value={d}>
                {shortDate(d)} {weekdayName(d)}
              </option>
            ))}
          </select>
          <input className="input" placeholder="备注，自动填（会写进排班表）" aria-label="备注" value={note} onChange={(e) => setNoteEdit(e.target.value)} style={{ width: 230 }} />
          <button className="btn primary" type="submit" disabled={!person || duplicate || !chosen}>
            登记
          </button>
          {name.trim() && !person && <span className="muted" style={{ color: 'var(--danger)' }}>没有这个人</span>}
          {duplicate && <span className="muted" style={{ color: 'var(--danger)' }}>这个人这一天已经登记过</span>}
          {chosen?.ref && <span className="muted">{describeLeaveRef(data, chosen.ref)}{picked ? '' : '（自动）'}</span>}
        </form>
        {person && (
          <LeaveChooser
            key={person.id + date}
            data={data}
            personId={person.id}
            date={date}
            selected={chosen}
            onPick={(o) => {
              setPicked(o);
              setNoteEdit(null);
            }}
          />
        )}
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
            <div className="table-row table-head" style={{ gridTemplateColumns: '48px 80px 100px 80px 140px 1fr 110px 84px' }}>
              <span>序号</span>
              <span>申请人</span>
              <span>日期</span>
              <span>状态</span>
              <span>扣的假期</span>
              <span>安排结果 / 拒绝原因</span>
              <span>登记时间</span>
              <span />
            </div>
            {apps.map((a) => (
              <Fragment key={a.id}>
              <div
                className="table-row"
                style={{
                  gridTemplateColumns: '48px 80px 100px 80px 140px 1fr 110px 84px',
                  fontSize: 13,
                  minHeight: 44,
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
                <span title={a.leave ? describeLeaveRef(data, a.leave) : undefined}>
                  <b>{a.note || a.cellText || '—'}</b>
                  {a.status === 'rejected' && a.leave && <span className="muted">（已退回）</span>}
                  {(a.status === 'pending' || (a.status === 'approved' && !undone(a))) && (
                    <button className="menu-link" style={{ padding: 0, color: 'var(--primary)', fontSize: 12 }} onClick={() => setEditing(editing === a.id ? null : a.id)}>
                      {editing === a.id ? '收起' : '改假期 / 借休'}
                    </button>
                  )}
                </span>
                <span style={{ fontSize: 12, lineHeight: 1.6, padding: '4px 8px' }}>
                  {a.status === 'approved' ? a.summary : a.status === 'rejected' ? a.reason : a.note || <span className="muted">生成下一轮时处理</span>}
                </span>
                <span className="muted">{formatDateTime(a.registeredAt)}</span>
                <span>
                  {a.status === 'pending' && (
                    <button className="btn" style={{ height: 26, padding: '0 10px', whiteSpace: 'nowrap' }} onClick={() => removeApplication(a.id)}>
                      删除
                    </button>
                  )}
                </span>
              </div>
              {editing === a.id && (
                <div style={{ padding: '8px 16px', background: '#f7f9fb', borderBottom: '1px solid var(--line-soft)' }}>
                  <LeaveChooser
                    data={data}
                    personId={a.personId}
                    date={a.date}
                    exclude={a.status === 'pending' ? { applicationId: a.id } : { cell: cellKey(a.personId, a.date) }}
                    selected={{ ref: a.leave ?? null, text: a.note, label: '', comp: a.comp }}
                    onPick={(o) => {
                      setApplicationLeave(a.id, o);
                      setEditing(null);
                    }}
                  />
                </div>
              )}
              </Fragment>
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
