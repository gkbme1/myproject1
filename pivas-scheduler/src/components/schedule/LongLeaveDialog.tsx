import { useMemo, useState } from 'react';
import { shortDate, weekdayName } from '../../domain/dates';
import { planLongLeave } from '../../domain/longLeave';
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
  const result = useMemo(() => planLongLeave(data, person.id, fromDate, allowRest, picks), [data, person.id, fromDate, allowRest, picks]);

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
      ...rest.map((d) => `${shortDate(d.date)} 动了“休”：${d.plan!.steps.map((s) => nameOf(s.personId)).join('、')}，请人工确认`),
      ...none.map((d) => `${shortDate(d.date)} ${shiftName(d.shiftId)} 没人能接，需人工调整`),
    ];
    commitChange('longLeave', title, result.changes, { warnings });
    onClose();
  };

  return (
    <div className="overlay" style={{ background: 'rgba(27, 36, 48, 0.45)' }}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="long-leave-title" style={{ maxWidth: 680, gap: 12 }}>
        <h1 id="long-leave-title" style={{ margin: 0, fontSize: 20 }}>
          {person.name} 请长假：分配本轮的班
        </h1>
        <div className="menu-note" style={{ fontSize: 12, lineHeight: 1.8 }}>
          {person.name} 已冻结，排班表里不显示。下面把他本轮剩下的班逐天分给别人：优先给当天调休、补休、补五一这类的人（或空白格），
          需要时会多人联动顶班，分给谁可以在每一天的下拉框里换；当天没有这样的人时，可以勾选“允许动休”，动了休的天会标出来，请人工确认。
        </div>
        <div className="menu-row" style={{ gap: 16 }}>
          <label className="menu-row" style={{ fontSize: 13 }}>
            从
            <select className="input" value={fromDate} onChange={(e) => (setFromDate(e.target.value), setPicks({}))} style={{ height: 30 }}>
              {view.dates.map((d) => (
                <option key={d} value={d}>
                  {shortDate(d)} {weekdayName(d)}
                </option>
              ))}
            </select>
            开始休长假
          </label>
          <label className="menu-row" style={{ fontSize: 13 }}>
            <input type="checkbox" checked={allowRest} onChange={(e) => (setAllowRest(e.target.checked), setPicks({}))} />
            没有调休的人能接时，允许动当天“休”的人
          </label>
        </div>

        <div className="card" style={{ maxHeight: 340, overflowY: 'auto' }}>
          {result.days.length === 0 && <div className="muted" style={{ padding: 16 }}>这段时间 {person.name} 没有要分出去的班。</div>}
          {result.days.map((d) => (
            <div key={d.date} className="table-row" style={{ gridTemplateColumns: '92px 56px 80px 1fr', minHeight: 36, padding: '4px 10px', fontSize: 13 }}>
              <span>
                {shortDate(d.date)} {weekdayName(d.date)}
              </span>
              <b>{shiftName(d.shiftId)}</b>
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
              </span>
            </div>
          ))}
        </div>

        <div style={{ fontSize: 13 }}>
          可安排 {done.length} 天{rest.length > 0 && <>，其中 <b style={{ color: 'var(--warn)' }}>{rest.length} 天动了休</b></>}
          {none.length > 0 && (
            <>
              ，<b style={{ color: 'var(--danger)' }}>{none.length} 天没人能接</b>：确认后这些天的班先留在 {person.name} 名下，排班表上方会继续提醒；
              可以把别人的班删成空白格后再来分配，或打开“显示冻结人员”手工调整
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
