import { Fragment, useMemo, useState } from 'react';
import { SaveIndicator } from '../components/SaveIndicator';
import { addDays, formatDate, roundDates, shortDate, weekdayName } from '../domain/dates';
import { annualTypeId, compUses, computeBalances, annualEnd, describeLeaveRef, getLeaveConfig, statutoryEnd, leaveYearOn, quotaOf } from '../domain/leave';
import { leaveDays } from '../components/LongLeaveForm';
import type { LeaveUse } from '../domain/leave';
import { getRound } from '../domain/schedule';
import type { AppData, LongLeave, LeaveType, LeaveYear, LevelId } from '../domain/types';
import { levelLabel } from '../domain/types';
import { useAppStore } from '../store/appStore';

const COLUMNS = '44px 80px 140px repeat(6, 70px) 64px 50px 50px 56px 70px 56px 110px minmax(90px, 1fr)';

// 剩余 n 天法定假：先用日期早的，所以剩下的是日期靠后的 n 天
function keepLatest(year: LeaveYear, n: number): Record<string, number> {
  let rest = Math.max(0, n);
  const out: Record<string, number> = {};
  for (const t of [...year.types].reverse()) {
    out[t.id] = Math.min(t.days, rest);
    rest -= out[t.id];
  }
  return out;
}

// 假期统计：法定假、年休假分列；用掉的由排班表和待处理的申请现算
export function LeavePage({ data }: { data: AppData }) {
  const setLeaveQuota = useAppStore((s) => s.setLeaveQuota);
  const config = useMemo(() => getLeaveConfig(data), [data]);
  const round = getRound(data);
  const roundEnd = roundDates(round.startDate, round.days)[round.days - 1];
  const [asOf, setAsOf] = useState(() => {
    const today = formatDate(new Date());
    return today >= config.years[0].startDate && today < config.years[config.years.length - 1].resetDate ? today : roundEnd;
  });
  const [yearPick, setYearPick] = useState<string | null>(null);
  const year = config.years.find((y) => y.id === yearPick) ?? leaveYearOn(config, asOf);
  const annualExpired = asOf >= annualEnd(year);
  const statutoryExpired = asOf >= statutoryEnd(year);
  const balances = useMemo(() => computeBalances(data, asOf, year.id), [data, asOf, year.id]);
  // 补休明细、长假按所选年度的公历年统计
  const inYear = (date: string) => date.startsWith(year.id);
  const comps = useMemo(() => compUses(data), [data]).filter((c) => inYear(c.date));
  const longLeaves = (data.longLeaves ?? []).filter((l) => l.startDate <= `${year.id}-12-31` && l.endDate >= `${year.id}-01-01`);
  const daysInYear = (l: LongLeave) =>
    leaveDays({ startDate: l.startDate < `${year.id}-01-01` ? `${year.id}-01-01` : l.startDate, endDate: l.endDate > `${year.id}-12-31` ? `${year.id}-12-31` : l.endDate });
  const [levelFilter, setLevelFilter] = useState<LevelId | 'all'>('all');
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [showConfig, setShowConfig] = useState(false);

  const levels = [...data.levels].sort((a, b) => a.order - b.order);
  const roundOrder = round.personIds ?? data.people.map((p) => p.id);
  const ordered = [...roundOrder.map((id) => data.people.find((p) => p.id === id)!).filter(Boolean), ...data.people.filter((p) => !roundOrder.includes(p.id))];
  const people = ordered.filter((p) => (levelFilter === 'all' || p.levelId === levelFilter) && (!search.trim() || p.name.includes(search.trim())));
  const maxStatutory = year.types.reduce((n, t) => n + t.days, 0);
  const annual = annualTypeId(year.id);

  const nameOf = (id: string) => data.people.find((p) => p.id === id)?.name ?? '?';
  const longText = (list: LongLeave[]) => {
    const byType = new Map<string, number>();
    for (const l of list) byType.set(l.type, (byType.get(l.type) ?? 0) + daysInYear(l));
    return Array.from(byType, ([t, n]) => `${t} ${n} 天`).join('、');
  };
  const useText = (u: LeaveUse) =>
    `${u.date.slice(0, 4)}/${shortDate(u.date)} ${weekdayName(u.date)} · ${data.people.find((p) => p.id === u.userId)?.name ?? '?'} 休 ${u.text} · ${describeLeaveRef(data, u.ref, config)} · ${
      u.longLeaveId ? '长假抵用' : u.roundIndex === null ? '下一轮申请占用中' : `第 ${u.roundIndex} 轮`
    }`;

  return (
    <>
      <header className="page-header compact">
        <h1>假期</h1>
        <span className="muted">先扣日期早的法定假，再扣年休假；改班、撤销、申请被拒时自动退回</span>
        <div className="spacer" />
        <SaveIndicator />
      </header>
      <div className="page-body">
        <div className="grid-toolbar">
          <label className="menu-row">
            假期年度
            <select className="input" style={{ height: 28 }} value={year.id} onChange={(e) => setYearPick(e.target.value)}>
              {config.years.map((y) => (
                <option key={y.id} value={y.id}>
                  {y.id} 年
                </option>
              ))}
            </select>
          </label>
          <label className="menu-row">
            统计到
            <input
              className="input"
              type="date"
              style={{ height: 28 }}
              value={asOf}
              onChange={(e) => {
                if (!e.target.value) return;
                setAsOf(e.target.value);
                setYearPick(null);
              }}
            />
          </label>
          <span className="toolbar-sep" />
          <button className={'chip' + (levelFilter === 'all' ? ' on' : '')} onClick={() => setLevelFilter('all')}>
            全部
          </button>
          {levels.map((l) => (
            <button key={l.id} className={'chip' + (levelFilter === l.id ? ' on' : '')} onClick={() => setLevelFilter(l.id)}>
              {levelLabel(l)}
            </button>
          ))}
          <input className="input" type="search" placeholder="搜索姓名" aria-label="搜索姓名" value={search} onChange={(e) => setSearch(e.target.value)} style={{ width: 110, height: 28 }} />
          <div className="spacer" />
          <BatchForm
            count={people.length}
            maxStatutory={maxStatutory}
            onApply={(s, a) =>
              setLeaveQuota(Object.fromEntries(people.map((p) => [p.id, { ...(s === null ? {} : keepLatest(year, s)), ...(a === null ? {} : { [annual]: a }) }])))
            }
          />
          <button className="btn" style={{ height: 28 }} aria-expanded={showConfig} onClick={() => setShowConfig(!showConfig)}>
            假期名称与规则 {showConfig ? '▴' : '▾'}
          </button>
        </div>

        {showConfig && <ConfigEditor data={data} year={year} />}

        <div className="menu-note" style={{ fontSize: 12 }}>
          {year.id} 年：年休假{year.annualReset === false ? '不重置，没休完的一直能用' : ` ${annualEnd(year)} 重置，没休的折算工资、不能再用`}；法定假
          {year.statutoryReset ? ` ${statutoryEnd(year)} 重置` : '不重置，没休完的一直能用，新年度里算在“往年结转”'}。
          {(annualExpired || statutoryExpired) && (
            <b style={{ color: 'var(--danger)' }}>
              　统计日期已过{[annualExpired ? '年休假' : '', statutoryExpired ? '法定假' : ''].filter(Boolean).join('、')}的重置日，下面显示的是重置时剩下的天数。
            </b>
          )}
          　年中开始用时，“初始”填现在实际还没休的天数；法定假填 3，表示只剩日期最靠后的 3 天，要指定是哪几天请展开这个人修改。
        </div>

        <div className="card" style={{ overflowX: 'auto', flexShrink: 0 }}>
          <div style={{ minWidth: 1290 }}>
            <div className="table-row table-head" style={{ gridTemplateColumns: COLUMNS }}>
              <span>序号</span>
              <span>姓名</span>
              <span>级别</span>
              <span className="center">法定假<br />初始</span>
              <span className="center">法定假<br />已扣</span>
              <span className="center">法定假<br />剩余</span>
              <span className="center">年休假<br />初始</span>
              <span className="center">年休假<br />已扣</span>
              <span className="center">年休假<br />剩余</span>
              <span className="center" title="以前年度没休完、现在还能用的">往年<br />结转</span>
              <span className="center" title="借给同事的，已算在“已扣”里">借出</span>
              <span className="center" title="向同事借的，扣在同事名下">借入</span>
              <span className="center" title="向系统（医院）借、还没还上的">欠系统</span>
              <span className="center" title="法定剩余 + 年假剩余 + 往年结转 − 欠系统">合计剩余</span>
              <span className="center" title="补休天数（不扣法定假和年假），展开看明细">补休</span>
              <span title="本年度内的长假天数">长假</span>
              <span>明细</span>
            </div>
            {people.map((p, i) => {
              const b = balances.get(p.id)!;
              const level = data.levels.find((l) => l.id === p.levelId);
              const open = expanded === p.id;
              const color = (n: number) => ({ fontWeight: 700, color: n < 0 ? 'var(--danger)' : n === 0 ? 'var(--warn)' : '#15803d' });
              const old = data.leaveInitial?.[p.id];
              const myLong = longLeaves.filter((l) => l.personId === p.id);
              const myComps = comps.filter((c) => c.userId === p.id || c.ownerId === p.id);
              const records = b.uses.length + b.borrowedUses.length + myComps.length + myLong.length;
              return (
                <Fragment key={p.id}>
                  <div className="table-row" style={{ gridTemplateColumns: COLUMNS, fontSize: 13, minHeight: 34 }}>
                    <span className="muted">{i + 1}</span>
                    <span style={{ fontWeight: 500, color: level?.nameColor }}>{p.name}</span>
                    <span className="muted">{level ? levelLabel(level) : ''}</span>
                    <span className="center">
                      <NumberInput value={b.statutoryTotal} max={maxStatutory} onCommit={(n) => setLeaveQuota({ [p.id]: keepLatest(year, n) })} label={`${p.name} 法定假初始天数`} />
                    </span>
                    <span className="center">{b.statutoryUsed || ''}</span>
                    <span className="center" style={color(b.statutoryLeft)} title={b.statutoryFuture > 0 ? `另有 ${b.statutoryFuture} 天还没到日子` : undefined}>
                      {b.statutoryLeft}
                    </span>
                    <span className="center">
                      <NumberInput value={b.annualTotal} onCommit={(n) => setLeaveQuota({ [p.id]: { [annual]: n } })} label={`${p.name} 年休假初始天数`} />
                    </span>
                    <span className="center">{b.annualUsed || ''}</span>
                    <span className="center" style={color(b.annualLeft)}>{b.annualLeft}</span>
                    <span className="center">{b.carried || ''}</span>
                    <span className="center">{b.lent || ''}</span>
                    <span className="center">{b.borrowed || ''}</span>
                    <span className="center" style={b.owed > 0 ? { color: 'var(--danger)', fontWeight: 700 } : undefined}>{b.owed || ''}</span>
                    <span className="center" style={color(b.total)}>{b.total}</span>
                    <span className="center">{comps.filter((c) => c.userId === p.id).length || ''}</span>
                    <span>{longText(myLong)}</span>
                    <span>
                      <button className="menu-link" style={{ padding: 0, color: 'var(--primary)', fontSize: 12 }} onClick={() => setExpanded(open ? null : p.id)}>
                        {open ? '收起' : records > 0 ? `查看 ${records} 条` : '每种假'}
                      </button>
                    </span>
                  </div>
                  {open && (
                    <div style={{ background: '#f7f9fb', borderBottom: '1px solid var(--line-soft)', padding: '8px 16px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div className="menu-row" style={{ gap: 10 }}>
                        {year.types.map((t) => {
                          const used = b.uses.filter((u) => u.ref.typeId === t.id).length;
                          return (
                            <label key={t.id} className="history-value" title={`${t.date}${t.date >= asOf ? '，还没到日子' : ''}`} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                              {t.name}
                              <NumberInput small value={quotaOf(data, year, p.id, t.id)} onCommit={(n) => setLeaveQuota({ [p.id]: { [t.id]: n } })} label={`${p.name} ${t.name} 天数`} />
                              {used > 0 && <span style={{ color: 'var(--danger)' }}>已用{used}</span>}
                            </label>
                          );
                        })}
                      </div>
                      <div style={{ fontSize: 12, lineHeight: 1.9, color: 'var(--ink-2)' }}>
                        {[...b.uses, ...b.borrowedUses].map((u, k) => (
                          <div key={k}>{useText(u)}</div>
                        ))}
                        {b.uses.length + b.borrowedUses.length === 0 && <span className="muted">{year.id} 年度还没有扣减</span>}
                        {myComps.map((c, k) => (
                          <div key={'c' + k}>
                            补休：{c.date.slice(0, 4)}/{shortDate(c.date)} {weekdayName(c.date)} · {nameOf(c.userId)} 休 {c.text}
                            {c.ownerId && ` · 用 ${nameOf(c.ownerId)} 的补休`}
                            {c.detail && ` · ${c.detail}`} · 第 {c.roundIndex} 轮
                          </div>
                        ))}
                        {myLong.map((l) => (
                          <div key={l.id}>
                            长假：{l.type} {l.startDate} ~ {l.endDate}，共 {leaveDays(l)} 天
                            {l.offsets.length > 0 ? `，抵用 ${l.offsets.length} 天（见上面的扣减）` : '，没有抵用法定假和年假'}
                            {l.note && ` · ${l.note}`}
                          </div>
                        ))}
                        {old !== undefined && <div className="muted">旧版填的初始假期：{old} 天（不分法定假和年休假，已不参与计算）</div>}
                      </div>
                    </div>
                  )}
                </Fragment>
              );
            })}
          </div>
        </div>
      </div>
    </>
  );
}

function BatchForm({ count, maxStatutory, onApply }: { count: number; maxStatutory: number; onApply(statutory: number | null, annual: number | null): void }) {
  const [s, setS] = useState('');
  const [a, setA] = useState('');
  const [hint, setHint] = useState(false);
  const parse = (t: string) => (t.trim() === '' ? null : Math.max(0, Math.floor(Number(t))));
  const input = (value: string, set: (v: string) => void, label: string, max?: number) => (
    <input className="input" type="number" min={0} max={max} placeholder={label} aria-label={`批量设置${label}`} value={value} style={{ width: 84, height: 28 }} onChange={(e) => (set(e.target.value), setHint(false))} />
  );
  return (
    <form
      className="menu-row"
      onSubmit={(e) => {
        e.preventDefault();
        const sn = parse(s);
        const an = parse(a);
        if (sn === null && an === null) {
          setHint(true);
          return;
        }
        const text = [sn !== null ? `法定假 ${Math.min(sn, maxStatutory)} 天` : '', an !== null ? `年休假 ${an} 天` : ''].filter(Boolean).join('、');
        if (!window.confirm(`把下面列出的 ${count} 人的初始假期设为：${text}？\n没填的那一种不变。`)) return;
        onApply(sn, an);
        setS('');
        setA('');
      }}
    >
      {hint && <span style={{ color: 'var(--danger)', fontSize: 12 }}>先填天数</span>}
      {input(s, setS, '法定假', maxStatutory)}
      {input(a, setA, '年休假')}
      <button className="btn primary" type="submit" style={{ height: 28 }} title="按当前筛选的人设置，留空的那种不变">
        批量设置初始
      </button>
    </form>
  );
}

// 假期名称、日期、写进排班表的文字，都可以改；也可以增加、删除一种法定假
function ConfigEditor({ data, year }: { data: AppData; year: LeaveYear }) {
  const setLeaveConfig = useAppStore((s) => s.setLeaveConfig);
  const config = getLeaveConfig(data);
  const saveYear = (patch: Partial<LeaveYear>) =>
    setLeaveConfig({
      ...config,
      years: config.years.map((y) => (y.id === year.id ? { ...y, ...patch, types: [...(patch.types ?? y.types)].sort((a, b) => a.date.localeCompare(b.date)) } : y)),
    });
  const saveType = (id: string, patch: Partial<LeaveType>) => saveYear({ types: year.types.map((t) => (t.id === id ? { ...t, ...patch } : t)) });
  const cols = '110px 150px 70px 130px 130px 1fr 60px';
  const usedIds = new Set(Array.from(computeBalances(data, year.resetDate, year.id).values()).flatMap((b) => b.uses.map((u) => u.ref.typeId)));
  return (
    <div className="card" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10, flexShrink: 0 }}>
      <div className="menu-row" style={{ gap: 14, fontSize: 13 }}>
        <ResetEditor
          label={`${year.id} 年法定假重置`}
          on={!!year.statutoryReset}
          date={year.statutoryResetDate ?? year.resetDate}
          min={year.startDate}
          onChange={(on, date) => saveYear({ statutoryReset: on, statutoryResetDate: date })}
        />
        <ResetEditor
          label={`${year.id} 年年休假重置`}
          on={year.annualReset !== false}
          date={year.resetDate}
          min={year.startDate}
          onChange={(on, date) => saveYear({ annualReset: on, resetDate: date })}
        />
        <label className="menu-row">
          年休假默认天数
          <NumberInput value={year.annualDays} onCommit={(n) => saveYear({ annualDays: n })} label="年休假默认天数" />
        </label>
        <label className="menu-row">
          休年假时写
          <TextInput value={config.annualText} onCommit={(v) => setLeaveConfig({ ...config, annualText: v })} label="休年假时写" />
        </label>
        <label className="menu-row">
          借同事年假时写
          <TextInput value={config.annualBorrowText} onCommit={(v) => setLeaveConfig({ ...config, annualBorrowText: v })} label="借同事年假时写" />
          <span className="muted">＋名字最后一个字</span>
        </label>
        <label className="menu-row">
          向系统借休的前缀
          <TextInput value={config.systemPrefix} onCommit={(v) => setLeaveConfig({ ...config, systemPrefix: v })} label="向系统借休的前缀" />
        </label>
      </div>
      <div>
        <div className="table-row table-head" style={{ gridTemplateColumns: cols, minHeight: 30 }}>
          <span>法定假名称</span>
          <span>日期（决定先后）</span>
          <span>天数</span>
          <span>自己休时写</span>
          <span>借给同事时写</span>
          <span />
          <span />
        </div>
        {year.types.map((t) => (
          <div key={t.id} className="table-row" style={{ gridTemplateColumns: cols, minHeight: 32 }}>
            <span><TextInput value={t.name} onCommit={(v) => saveType(t.id, { name: v })} label="名称" /></span>
            <span>
              <input className="input" type="date" style={{ height: 26 }} value={t.date} aria-label={`${t.name} 日期`} onChange={(e) => e.target.value && saveType(t.id, { date: e.target.value })} />
            </span>
            <span><NumberInput small value={t.days} onCommit={(n) => saveType(t.id, { days: n })} label={`${t.name} 天数`} /></span>
            <span><TextInput value={t.text} onCommit={(v) => saveType(t.id, { text: v })} label={`${t.name} 自己休时写`} /></span>
            <span><TextInput value={t.borrowText} onCommit={(v) => saveType(t.id, { borrowText: v })} label={`${t.name} 借给同事时写`} /></span>
            <span className="muted">借给同事如：{t.borrowText}{data.people[0]?.name.slice(-1)}</span>
            <span>
              <button
                className="menu-link danger"
                style={{ padding: 0 }}
                disabled={usedIds.has(t.id)}
                title={usedIds.has(t.id) ? '已经有人用过，不能删除' : undefined}
                onClick={() => window.confirm(`删除 ${year.id} 年的 ${t.name}？每个人的这一天假都会去掉。`) && saveYear({ types: year.types.filter((x) => x.id !== t.id) })}
              >
                删除
              </button>
            </span>
          </div>
        ))}
        <button
          className="btn"
          style={{ marginTop: 8, height: 28 }}
          onClick={() => {
            const last = year.types[year.types.length - 1]?.date ?? year.startDate;
            saveYear({ types: [...year.types, { id: `${year.id}:x${Date.now().toString(36)}`, name: '新假期', date: addDays(last, 1), days: 1, text: '补新假期', borrowText: '补新' }] });
          }}
        >
          ＋ 增加一种法定假
        </button>
      </div>
    </div>
  );
}

// 是否重置：选“是”才需要填日期
function ResetEditor({ label, on, date, min, onChange }: { label: string; on: boolean; date: string; min: string; onChange(on: boolean, date: string): void }) {
  return (
    <span className="menu-row" role="radiogroup" aria-label={label}>
      <b>{label}</b>
      <label className="menu-row" style={{ gap: 2 }}>
        <input type="radio" name={label} checked={on} onChange={() => onChange(true, date)} />是
      </label>
      <label className="menu-row" style={{ gap: 2 }}>
        <input type="radio" name={label} checked={!on} onChange={() => onChange(false, date)} />否
      </label>
      {on && <input className="input" type="date" aria-label={`${label}日期`} style={{ height: 28 }} value={date} onChange={(e) => e.target.value > min && onChange(true, e.target.value)} />}
    </span>
  );
}

// 数字输入：改完离开输入框或按回车才保存，只收整数天
function NumberInput({ value, onCommit, label, max, small }: { value: number; onCommit(n: number): void; label: string; max?: number; small?: boolean }) {
  const [text, setText] = useState<string | null>(null);
  const commit = () => {
    const n = Math.min(max ?? Infinity, Math.max(0, Math.floor(Number(text))));
    if (text !== null && text.trim() !== '' && !Number.isNaN(n) && n !== value) onCommit(n);
    setText(null);
  };
  return (
    <input
      className="input"
      type="number"
      min={0}
      max={max}
      aria-label={label}
      value={text ?? String(value)}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && commit()}
      style={{ width: small ? 44 : 60, height: small ? 24 : 28, textAlign: 'center', padding: '0 4px' }}
    />
  );
}

function TextInput({ value, onCommit, label }: { value: string; onCommit(v: string): void; label: string }) {
  const [text, setText] = useState<string | null>(null);
  const commit = () => {
    if (text !== null && text.trim() && text.trim() !== value) onCommit(text.trim());
    setText(null);
  };
  return (
    <input
      className="input"
      aria-label={label}
      value={text ?? value}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && commit()}
      style={{ width: 90, height: 26, padding: '0 6px' }}
    />
  );
}
