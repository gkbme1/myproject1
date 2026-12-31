import { useMemo, useState } from 'react';
import { compOption, LeaveBook, plainLeaveOptions, yearIdOf } from '../domain/leave';
import type { LeaveOption, UseExclusion } from '../domain/leave';
import type { AppData, DateStr, PersonId } from '../domain/types';
import { levelLabel } from '../domain/types';

interface Props {
  data: AppData;
  personId: PersonId;
  date: DateStr;
  exclude?: UseExclusion; // 正在修改的格子 / 申请：它现在占用的假算空出来的
  selected?: LeaveOption | null;
  disabled?: boolean;
  onPick(option: LeaveOption): void;
}

const DETAILS = ['婚假', '丧假'];

// 选扣哪一种假：自己的（法定假按日期先后，再是年休假）、不扣假的（补休等，可以选用谁的、登记事由）、借同事的、向系统借
export function LeaveChooser({ data, personId, date, exclude, selected, disabled, onPick }: Props) {
  const [open, setOpen] = useState<'' | 'borrow' | 'comp'>('');
  const [lender, setLender] = useState('');
  const [compOwner, setCompOwner] = useState(selected?.comp?.ownerId ?? '');
  const [detail, setDetail] = useState(selected?.comp?.detail ?? '');
  const [otherDetail, setOtherDetail] = useState(!!detail && !DETAILS.includes(detail));
  const cell = exclude?.cell;
  const applicationId = exclude?.applicationId;
  const book = useMemo(() => new LeaveBook(data, { cell, applicationId }), [data, cell, applicationId]);
  const own = useMemo(() => book.available(personId, date), [book, personId, date]);
  const plain = useMemo(() => plainLeaveOptions(data, book.config), [data, book]);
  const lenders = useMemo(
    () => (open === 'borrow' ? data.people.filter((p) => p.id !== personId && book.available(p.id, date, personId).length > 0) : []),
    [open, book, data.people, personId, date],
  );
  const lenderOptions = lender ? book.available(lender, date, personId) : [];
  const system = open === 'borrow' ? book.system(personId, date) : [];
  const future = system.slice(0, -1);
  const debt = system[system.length - 1];
  const comp = compOption(data, compOwner, detail);
  const isOn = (o: LeaveOption) =>
    !!selected &&
    selected.text === o.text &&
    selected.ref?.typeId === o.ref?.typeId &&
    selected.ref?.ownerId === o.ref?.ownerId &&
    selected.comp?.ownerId === o.comp?.ownerId &&
    selected.comp?.detail === o.comp?.detail;
  const button = (o: LeaveOption, first = false) => (
    <button
      key={`${o.ref?.ownerId}|${o.ref?.typeId}|${o.text}`}
      type="button"
      className={'shift-choice' + (isOn(o) ? ' current' : first && !selected ? ' suggest' : '')}
      disabled={disabled}
      title={`格子里显示“${o.text}”${first ? '；按扣减顺序应先用这个' : ''}`}
      onClick={() => onPick(o)}
    >
      {o.label}
    </button>
  );
  const toggle = (id: 'borrow' | 'comp', label: string) => (
    <button type="button" className="shift-choice" disabled={disabled} aria-expanded={open === id} onClick={() => setOpen(open === id ? '' : id)}>
      {label} {open === id ? '▴' : '▾'}
    </button>
  );
  const levels = [...data.levels].sort((a, b) => a.order - b.order);
  const personOptions = (people: AppData['people']) =>
    levels.map((l) => {
      const list = people.filter((p) => p.levelId === l.id).sort((a, b) => a.order - b.order);
      return list.length === 0 ? null : (
        <optgroup key={l.id} label={levelLabel(l)}>
          {list.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </optgroup>
      );
    });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div className="menu-row">
        {own.map((o, i) => button(o, i === 0))}
        {plain.map((o) => button(o))}
        {toggle('comp', '补休明细')}
        {toggle('borrow', '借休')}
      </div>
      {own.length === 0 && !disabled && <div className="menu-note" style={{ color: 'var(--warn)' }}>到这一天为止没有剩余的法定假和年休假，可以借休</div>}
      {open === 'comp' && !disabled && (
        <div className="menu-note" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div>补休只登记，不扣法定假和年假</div>
          <label className="menu-row">
            用谁的补休
            <select className="input" style={{ height: 28 }} value={compOwner} onChange={(e) => setCompOwner(e.target.value)} aria-label="用谁的补休">
              <option value="">自己的</option>
              {personOptions(data.people.filter((p) => p.id !== personId))}
            </select>
          </label>
          <div className="menu-row">
            事由
            <select
              className="input"
              style={{ height: 28 }}
              aria-label="补休事由"
              value={otherDetail ? '*' : detail}
              onChange={(e) => {
                const other = e.target.value === '*';
                setOtherDetail(other);
                setDetail(other ? '' : e.target.value);
              }}
            >
              <option value="">不填</option>
              {DETAILS.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
              <option value="*">自己填…</option>
            </select>
            {otherDetail && <input className="input" style={{ width: 110, height: 28 }} placeholder="如：产检" aria-label="自己填的事由" value={detail} onChange={(e) => setDetail(e.target.value)} />}
          </div>
          <button type="button" className="btn primary" style={{ height: 28, alignSelf: 'flex-start' }} onClick={() => onPick(comp)}>
            选“{comp.text}”{detail.trim() && `（${detail.trim()}）`}
          </button>
        </div>
      )}
      {open === 'borrow' && !disabled && (
        <div className="menu-note" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label className="menu-row">
            向同事借（扣同事的假）
            <select className="input" style={{ height: 28 }} value={lender} onChange={(e) => setLender(e.target.value)} aria-label="借谁的假">
              <option value="">选同事…</option>
              {personOptions(lenders)}
            </select>
          </label>
          {lenderOptions.length > 0 && <div className="menu-row">{lenderOptions.map((o) => button(o))}</div>}
          <div>向系统借（自己和同事都没有假时再用，剩余假期会变成负数）</div>
          <div className="menu-row">
            <select
              className="input"
              style={{ height: 28, maxWidth: 210 }}
              aria-label="预支以后的法定假"
              value={selected?.ref?.mode === 'system' && future.some(isOn) ? selected.ref.typeId : ''}
              onChange={(e) => {
                const o = future.find((x) => x.ref!.typeId === e.target.value);
                if (o) onPick(o);
              }}
            >
              <option value="">预支以后的法定假（{future.length} 个）…</option>
              {Array.from(new Set(future.map((o) => yearIdOf(o.ref!.typeId)))).map((y) => (
                <optgroup key={y} label={`${y} 年`}>
                  {future
                    .filter((o) => yearIdOf(o.ref!.typeId) === y)
                    .map((o) => (
                      <option key={o.ref!.typeId} value={o.ref!.typeId}>
                        {o.label.replace('预支 ', '')}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
            {debt && button(debt)}
          </div>
        </div>
      )}
    </div>
  );
}
