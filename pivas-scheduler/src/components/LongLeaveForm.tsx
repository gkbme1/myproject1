import { useMemo, useState } from 'react';
import { addDays, parseDate, shortDate, weekdayName } from '../domain/dates';
import { LeaveBook } from '../domain/leave';
import { getRound, newId } from '../domain/schedule';
import type { AppData, LeaveRef, LongLeave, Person } from '../domain/types';
import { useAppStore } from '../store/appStore';

const TYPES = ['产假', '病假'];

export function leaveDays(l: Pick<LongLeave, 'startDate' | 'endDate'>): number {
  return Math.round((parseDate(l.endDate).getTime() - parseDate(l.startDate).getTime()) / 86400000) + 1;
}

// 登记 / 修改长假：类型、起止日期、回来那一轮怎么排、要不要用法定假和年假抵
export function LongLeaveForm({ data, person, record, onSaved, onClose }: { data: AppData; person: Person; record: LongLeave | null; onSaved(l: LongLeave): void; onClose(): void }) {
  const saveLongLeave = useAppStore((s) => s.saveLongLeave);
  const [type, setType] = useState(record?.type ?? '产假');
  const [custom, setCustom] = useState(record ? !TYPES.includes(record.type) : false);
  const [startDate, setStart] = useState(record?.startDate ?? getRound(data).startDate);
  const [endDate, setEnd] = useState(record?.endDate ?? '');
  const [releaseRest, setRelease] = useState(record?.releaseRest ?? true);
  const [useOffset, setUseOffset] = useState((record?.offsets.length ?? 0) > 0);
  const [note, setNote] = useState(record?.note ?? '');
  const [counts, setCounts] = useState<Record<string, number>>(() => {
    const out: Record<string, number> = {};
    for (const o of record?.offsets ?? []) out[o.typeId] = (out[o.typeId] ?? 0) + 1;
    return out;
  });

  const book = useMemo(() => new LeaveBook(data, { longLeaveId: record?.id }), [data, record?.id]);
  const valid = !!startDate && !!endDate && endDate >= startDate;
  const days = valid ? leaveDays({ startDate, endDate }) : 0;
  const options = valid ? book.available(person.id, endDate) : [];
  const leftOf = (typeId: string) => book.left(book.config.years.find((y) => typeId.startsWith(y.id + ':'))!, person.id, typeId);
  const offsets: LeaveRef[] = useOffset
    ? options.flatMap((o) => Array.from({ length: Math.min(counts[o.ref!.typeId] ?? 0, leftOf(o.ref!.typeId)) }, () => o.ref!))
    : [];
  const clash = valid ? (data.longLeaves ?? []).find((l) => l.personId === person.id && l.id !== record?.id && l.startDate <= endDate && l.endDate >= startDate) : undefined;
  const problem = !type.trim()
    ? '请填写长假类型'
    : !endDate
      ? '请选择结束日期'
      : !valid
        ? '结束日期要在开始日期当天或之后'
        : clash
          ? `和已登记的${clash.type}（${clash.startDate} ~ ${clash.endDate}）日期重叠`
          : offsets.length > days
            ? `抵用 ${offsets.length} 天，超过了长假的 ${days} 天`
            : '';

  const save = () => {
    const l: LongLeave = {
      id: record?.id ?? newId('l'),
      personId: person.id,
      type: type.trim(),
      startDate,
      endDate,
      releaseRest,
      offsets,
      note: note.trim(),
      createdAt: record?.createdAt ?? new Date().toISOString(),
    };
    saveLongLeave(l);
    onSaved(l);
  };

  return (
    <div className="overlay" style={{ background: 'rgba(27, 36, 48, 0.45)' }}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="ll-form-title" style={{ maxWidth: 560, gap: 14, fontSize: 13 }}>
        <h1 id="ll-form-title" style={{ margin: 0, fontSize: 20 }}>
          {person.name} · {record ? '修改长假' : '登记长假'}
        </h1>
        <div className="menu-row" style={{ gap: 12 }}>
          <label className="menu-row">
            类型
            <select
              className="input"
              value={custom ? '' : type}
              onChange={(e) => {
                setCustom(!e.target.value);
                setType(e.target.value);
              }}
            >
              {TYPES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
              <option value="">其他…</option>
            </select>
          </label>
          {custom && <input className="input" style={{ width: 120 }} placeholder="如：事假" aria-label="长假类型" value={type} onChange={(e) => setType(e.target.value)} />}
        </div>
        <div className="menu-row" style={{ gap: 12 }}>
          <label className="menu-row">
            开始
            <input className="input" type="date" value={startDate} onChange={(e) => setStart(e.target.value)} />
          </label>
          <label className="menu-row">
            结束
            <input className="input" type="date" value={endDate} min={startDate} onChange={(e) => setEnd(e.target.value)} />
          </label>
          {valid && (
            <span className="muted">
              共 {days} 天，{shortDate(addDays(endDate, 1))} {weekdayName(addDays(endDate, 1))}回来
            </span>
          )}
        </div>
        <label className="check-line">
          <input type="checkbox" checked={releaseRest} onChange={(e) => setRelease(e.target.checked)} />
          回来的那一轮只留长假和空白格：剩下的班也分给别人，休、调休变成空白格，再由你安排
        </label>
        <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <legend className="muted" style={{ marginBottom: 4 }}>用法定假 / 年假抵扣</legend>
          <div className="menu-row" style={{ gap: 14 }}>
            <label className="menu-row">
              <input type="radio" name="offset" checked={!useOffset} onChange={() => setUseOffset(false)} />否
            </label>
            <label className="menu-row">
              <input type="radio" name="offset" checked={useOffset} onChange={() => setUseOffset(true)} />是，选抵哪几天
            </label>
            {useOffset && valid && <b>已选 {offsets.length} 天</b>}
          </div>
          {useOffset && !valid && <span className="muted">先填好起止日期</span>}
          {useOffset && valid && options.length === 0 && <span className="muted">到 {endDate} 为止没有剩余的法定假和年假</span>}
          {useOffset && valid && options.length > 0 && (
            <div className="menu-row" style={{ gap: 8, maxHeight: 130, overflowY: 'auto' }}>
              {options.map((o) => {
                const id = o.ref!.typeId;
                const max = leftOf(id);
                return max === 1 ? (
                  <label key={id} className="history-value" style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                    <input type="checkbox" checked={(counts[id] ?? 0) > 0} onChange={(e) => setCounts({ ...counts, [id]: e.target.checked ? 1 : 0 })} />
                    {o.label}
                  </label>
                ) : (
                  <label key={id} className="history-value" style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                    {o.label}
                    <select className="input" style={{ height: 24, padding: '0 4px' }} value={Math.min(counts[id] ?? 0, max)} onChange={(e) => setCounts({ ...counts, [id]: Number(e.target.value) })}>
                      {Array.from({ length: max + 1 }, (_, i) => (
                        <option key={i} value={i}>
                          {i} 天
                        </option>
                      ))}
                    </select>
                  </label>
                );
              })}
            </div>
          )}
        </fieldset>
        <label className="menu-row">
          备注
          <input className="input" style={{ flex: 1 }} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <div className="menu-note" style={{ lineHeight: 1.7 }}>
          这段时间的休、调休、空白格都显示“长假”，占用的假自动退回，不参与联动；整轮 14 天都是长假时，排班表里默认不显示这个人。
          这段时间原来排的班，到排班页上方点“分配”分给别人。
        </div>
        <div className="menu-row" style={{ justifyContent: 'flex-end' }}>
          {problem && <span style={{ color: 'var(--danger)', marginRight: 'auto' }}>{problem}</span>}
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" disabled={!!problem} onClick={save}>
            保存
          </button>
        </div>
      </div>
    </div>
  );
}
