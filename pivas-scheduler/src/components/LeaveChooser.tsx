import { useMemo, useState } from 'react';
import { LeaveBook, plainLeaveOptions } from '../domain/leave';
import type { LeaveOption, UseExclusion } from '../domain/leave';
import type { AppData, DateStr, PersonId } from '../domain/types';

interface Props {
  data: AppData;
  personId: PersonId;
  date: DateStr;
  exclude?: UseExclusion; // 正在修改的格子 / 申请：它现在占用的假算空出来的
  selected?: LeaveOption | null;
  disabled?: boolean;
  onPick(option: LeaveOption): void;
}

// 选扣哪一种假：自己的（法定假按日期先后，再是年休假）、不扣假的（补休等）、借同事的、向系统借
export function LeaveChooser({ data, personId, date, exclude, selected, disabled, onPick }: Props) {
  const [borrowing, setBorrowing] = useState(false);
  const [lender, setLender] = useState('');
  const cell = exclude?.cell;
  const applicationId = exclude?.applicationId;
  const book = useMemo(() => new LeaveBook(data, { cell, applicationId }), [data, cell, applicationId]);
  const own = useMemo(() => book.available(personId, date), [book, personId, date]);
  const plain = useMemo(() => plainLeaveOptions(data, book.config), [data, book]);
  const lenders = useMemo(
    () => (borrowing ? data.people.filter((p) => p.id !== personId && book.available(p.id, date, personId).length > 0) : []),
    [borrowing, book, data.people, personId, date],
  );
  const lenderOptions = lender ? book.available(lender, date, personId) : [];
  const isOn = (o: LeaveOption) => !!selected && selected.text === o.text && selected.ref?.typeId === o.ref?.typeId && selected.ref?.ownerId === o.ref?.ownerId;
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

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div className="menu-row">
        {own.map((o, i) => button(o, i === 0))}
        {plain.map((o) => button(o))}
        <button type="button" className="shift-choice" disabled={disabled} aria-expanded={borrowing} onClick={() => setBorrowing(!borrowing)}>
          借休 {borrowing ? '▴' : '▾'}
        </button>
      </div>
      {own.length === 0 && !disabled && <div className="menu-note" style={{ color: 'var(--warn)' }}>到这一天为止没有剩余的法定假和年休假，可以借休</div>}
      {borrowing && !disabled && (
        <div className="menu-note" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label className="menu-row">
            向同事借（扣同事的假）
            <select className="input" style={{ height: 28 }} value={lender} onChange={(e) => setLender(e.target.value)} aria-label="借谁的假">
              <option value="">选同事…</option>
              {lenders.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          {lenderOptions.length > 0 && <div className="menu-row">{lenderOptions.map((o) => button(o))}</div>}
          <div>向系统借（自己和同事都没有假时再用，剩余假期会变成负数）</div>
          <div className="menu-row">{book.system(personId, date).map((o) => button(o))}</div>
        </div>
      )}
    </div>
  );
}
