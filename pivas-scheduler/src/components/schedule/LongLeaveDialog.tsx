import { useMemo, useState } from 'react';
import { shortDate, weekdayName } from '../../domain/dates';
import { planLongLeave } from '../../domain/longLeave';
import type { LongLeaveCache, RestPicks } from '../../domain/longLeave';
import { longLeaveOn } from '../../domain/longLeaveDates';
import { describeCell } from '../../domain/schedule';
import type { LeavePlan } from '../../domain/plans';
import type { AppData, Person } from '../../domain/types';
import { useAppStore } from '../../store/appStore';
import type { ScheduleView } from './useScheduleView';

// 长假分配：冻结人员本轮剩下的班，逐天分给当天调休 / 补休 / 空白格的人；
// 没人能接的天，可以选择动“休”（标出来提醒人工确认），还是不行的列出来人工调整
export function LongLeaveDialog({ data, view, person, onClose }: { data: AppData; view: ScheduleView; person: Person; onClose(): void }) {
  const commitChange = useAppStore((s) => s.commitChange);
  const [fromDate, setFromDate] = useState(view.dates[0]);
  const [allowRest, setAllowRest] = useState(false);
  const [picks, setPicks] = useState<Record<string, number>>({}); // 人工换过分法的日期
  const cache = useMemo<LongLeaveCache>(() => new Map(), [data, person.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [restPicks, setRestPicks] = useState<RestPicks>({}); // 动了休的天，把休挪到哪天
  const result = useMemo(() => planLongLeave(data, person.id, fromDate, allowRest, picks, restPicks, cache), [data, person.id, fromDate, allowRest, picks, restPicks, cache]);
  const records = (data.longLeaves ?? []).filter((l) => l.personId === person.id && l.startDate <= view.dates[view.dates.length - 1] && l.endDate >= view.dates[0]);
  const reset = () => (setPicks({}), setRestPicks({}));

  const nameOf = (id: string) => view.peopleById.get(id)?.name ?? '?';
  const shiftName = (id: string) => view.shiftsById.get(id)?.name ?? '?';
  const done = result.days.filter((d) => d.status !== 'none');
  const rest = result.days.filter((d) => d.status === 'rest');
  const none = result.days.filter((d) => d.status === 'none');

  const planText = (plan: LeavePlan) =>
    plan.steps.map((s) => `${nameOf(s.personId)}（${s.fromLabel}）接 ${shiftName(s.takesShiftId)}`).join('，') +
    (plan.swaps.length ? `；跨天换班 ${plan.swaps.map((w) => shortDate(w.date)).join('、')}` : '');

  const confirm = () => {
    const title = `${person.name} 长假：${done.length} 个班分给别人${rest.length ? `（${rest.length} 天动了休）` : ''}${none.length ? `，${none.length} 天待人工调整` : ''}`;
    const warnings = [
      ...rest.map((d) => `${shortDate(d.date)} 动了 ${nameOf(d.restPersonId!)} 的“休”，${d.restTo ? `挪到 ${shortDate(d.restTo)}` : '没有补，本轮少休 1 天，请人工确认'}`),
      ...none.map((d) => `${shortDate(d.date)} ${shiftName(d.shiftId)} 没人能接，需人工调整`),
    ];
    commitChange('longLeave', title, result.changes, { warnings, longLeaveId: records[0]?.id });
    onClose();
  };

  return (
    <div className="overlay" style={{ background: 'rgba(27, 36, 48, 0.45)' }}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="long-leave-title" style={{ maxWidth: 820, gap: 12 }}>
        <h1 id="long-leave-title" style={{ margin: 0, fontSize: 20 }}>
          {person.name} 请长假：分配本轮的班
        </h1>
        <div className="menu-note" style={{ fontSize: 12, lineHeight: 1.8 }}>
          {records.length > 0 && <>{records.map((l) => `${l.type} ${l.startDate} ~ ${l.endDate}`).join('；')}。</>}
          下面把 {person.name} 本轮剩下的班逐天分给别人：优先给当天调休、补休、补五一这类的人（或空白格），需要时会多人联动顶班，分给谁可以在下拉框里换。
          勾选“允许动休”后，也会列出当天“休”的人，本轮调休、法定假、空白格多的排前面；动了谁的休，就把这个休挪到他的一个调休 / 法定假 / 空白格上，本轮休的天数不变，换掉的假自动退回。
        </div>
        <div className="menu-row" style={{ gap: 16 }}>
          <label className="menu-row" style={{ fontSize: 13 }}>
            从
            <select className="input" value={fromDate} onChange={(e) => (setFromDate(e.target.value), reset())} style={{ height: 30 }}>
              {view.dates.map((d) => (
                <option key={d} value={d}>
                  {shortDate(d)} {weekdayName(d)}
                </option>
              ))}
            </select>
            开始分配
          </label>
          <label className="menu-row" style={{ fontSize: 13 }}>
            <input type="checkbox" checked={allowRest} onChange={(e) => (setAllowRest(e.target.checked), reset())} />
            允许动当天“休”的人（排在后面，没有别的分法时才默认选）
          </label>
        </div>

        <div className="card" style={{ maxHeight: 380, overflowY: 'auto' }}>
          {result.days.length === 0 && <div className="muted" style={{ padding: 16 }}>这段时间 {person.name} 没有要分出去的班。</div>}
          {result.days.map((d) => (
            <div key={d.date} className="table-row" style={{ gridTemplateColumns: '92px 56px 80px 1fr', minHeight: 36, padding: '4px 10px', fontSize: 13 }}>
              <span>
                {shortDate(d.date)} {weekdayName(d.date)}
              </span>
              <b title={longLeaveOn(data, person.id, d.date) ? undefined : '回来以后的班，分出去后变成空白格'}>{shiftName(d.shiftId)}</b>
              <span>
                {d.status === 'auto' && <span className="badge ok">已安排</span>}
                {d.status === 'rest' && <span className="badge warn">动了休</span>}
                {d.status === 'none' && <span className="badge red">需人工</span>}
              </span>
              <span style={{ lineHeight: 1.6 }}>
                {d.plan ? (
                  <select
                    className="input"
                    style={{ height: 28, width: '100%' }}
                    aria-label={`${shortDate(d.date)} 分给谁`}
                    value={Math.max(0, d.options.indexOf(d.plan))}
                    onChange={(e) => {
                      // 前面的天换了人，后面的天要重新找，之前选的作废
                      const kept = Object.fromEntries(Object.entries(picks).filter(([k]) => k < d.date));
                      setPicks({ ...kept, [d.date]: Number(e.target.value) });
                      setRestPicks(Object.fromEntries(Object.entries(restPicks).filter(([k]) => k < d.date)));
                    }}
                  >
                    {d.options.map((o, i) => (
                      <option key={i} value={i}>
                        {planText(o)}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span style={{ color: 'var(--danger)' }}>{d.reason}</span>
                )}
                {d.status === 'rest' && (
                  <label className="menu-row" style={{ gap: 6, marginTop: 4, fontSize: 12 }}>
                    {nameOf(d.restPersonId!)} 的休挪到
                    <select
                      className="input"
                      style={{ height: 26, fontSize: 12 }}
                      aria-label={`${shortDate(d.date)} 休挪到哪天`}
                      value={d.restTo ?? 'none'}
                      onChange={(e) => {
                        const kept = Object.fromEntries(Object.entries(restPicks).filter(([k]) => k < d.date));
                        setPicks(Object.fromEntries(Object.entries(picks).filter(([k]) => k <= d.date)));
                        setRestPicks({ ...kept, [d.date]: e.target.value });
                      }}
                    >
                      {d.restMoves.map((m) => (
                        <option key={m.date} value={m.date}>
                          {shortDate(m.date)} {weekdayName(m.date)}（{describeCell(m.value, view.shiftsById) || '空白格'}
                          {m.value && 'shiftId' in m.value && m.value.leave ? '，假退回' : ''}）
                        </option>
                      ))}
                      <option value="none">{d.restMoves.length === 0 ? '本轮没有调休或空白格可以换，少休 1 天' : '不挪，少休 1 天'}</option>
                    </select>
                  </label>
                )}
              </span>
            </div>
          ))}
        </div>

        <div style={{ fontSize: 13 }}>
          可安排 {done.length} 天{rest.length > 0 && <>，其中 <b style={{ color: 'var(--warn)' }}>{rest.length} 天动了休</b></>}
          {none.length > 0 && (
            <>
              ，<b style={{ color: 'var(--danger)' }}>{none.length} 天没人能接</b>：确认后这些天的班先留在 {person.name} 名下，排班表上方会继续提醒；
              可以把别人的班删成空白格后再来分配，或者手工安排给别人后，点他那一格选“改成长假”
            </>
          )}
        </div>
        <div className="menu-row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" disabled={done.length === 0} onClick={confirm}>
            确认分配 {done.length} 个班
          </button>
        </div>
      </div>
    </div>
  );
}
