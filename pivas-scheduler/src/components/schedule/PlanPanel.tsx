import { useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { shortDate, weekdayName } from '../../domain/dates';
import type { PlanSearchResult, ReturnOption } from '../../domain/plans';
import type { LeaveOption } from '../../domain/leave';
import type { AppData, Person, ShiftType } from '../../domain/types';
import { LeaveChooser } from '../LeaveChooser';
import type { ScheduleView } from './useScheduleView';

interface Props {
  view: ScheduleView;
  requester: Person;
  dayIndex: number;
  target: ShiftType;
  data: AppData;
  option: LeaveOption;
  result: PlanSearchResult;
  picked: number;
  note: string;
  needReturn: boolean;
  returnOptions: ReturnOption[];
  returnChoice: number | 'pending';
  onPickReturn(choice: number | 'pending'): void;
  onPick(index: number): void;
  onChangeLeave(option: LeaveOption): void;
  onChangeNote(note: string): void;
  onConfirm(): void;
  onClose(): void;
}

// 调休方案浮窗：不遮暗背景，可以拖动，选中方案时表格里会用虚线框预览变动
export function PlanPanel(props: Props) {
  const { view, requester, dayIndex, target, option, result, picked, note } = props;
  // 浮窗默认放在远离被调休那一列的一侧，避免一打开就挡住要看的格子
  const [pos, setPos] = useState(() => {
    const onRightHalf = dayIndex >= view.dates.length / 2;
    return { x: onRightHalf ? 96 : Math.max(96, window.innerWidth - 480), y: 120 };
  });
  const [onlyId, setOnlyId] = useState(''); // 只看动到某个人的方案
  const drag = useRef<{ dx: number; dy: number } | null>(null);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    drag.current = { dx: e.clientX - pos.x, dy: e.clientY - pos.y };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const x = Math.min(Math.max(0, e.clientX - drag.current.dx), window.innerWidth - 200);
    const y = Math.min(Math.max(0, e.clientY - drag.current.dy), window.innerHeight - 80);
    setPos({ x, y });
  };
  const onPointerUp = () => {
    drag.current = null;
  };

  const date = view.dates[dayIndex];
  const involves = (i: number, id: string) => result.plans[i].changes.some((c) => c.personId === id && c.personId !== requester.id);
  const planPeople = Array.from(new Set(result.plans.flatMap((p) => p.steps.map((s) => s.personId))));
  const shownPlans = result.plans.map((plan, i) => ({ plan, i })).filter(({ i }) => !onlyId || !planPeople.includes(onlyId) || involves(i, onlyId));
  const nameOf = (id: string) => view.peopleById.get(id)?.name ?? '?';
  const levelOf = (id: string) => {
    const p = view.peopleById.get(id);
    return p ? view.levelsById.get(p.levelId)?.shortName ?? '' : '';
  };

  return (
    <section className="plan-panel" style={{ left: pos.x, top: pos.y }} role="dialog" aria-label="调休方案">
      <div className="plan-panel-head" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}>
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <strong style={{ fontSize: 14 }}>
            {option.text}方案 · {requester.name} {shortDate(date)} {weekdayName(date)} · {target.name}
          </strong>
          <span className="muted" style={{ fontSize: 11 }}>
            按住标题栏可拖动，不挡住要看的格子
          </span>
        </div>
        <div className="spacer" />
        <button className="btn icon" aria-label="关闭" onClick={props.onClose}>
          ✕
        </button>
      </div>

      <div className="plan-panel-body">
        <LeaveChooser data={props.data} personId={requester.id} date={date} selected={option} onPick={props.onChangeLeave} />
        <div className="menu-row">
          <input
            className="input"
            style={{ flex: 1, minWidth: 100, height: 28, fontSize: 12 }}
            placeholder="备注（可选，会记入修改历史）"
            aria-label="备注"
            value={note}
            onChange={(e) => props.onChangeNote(e.target.value)}
          />
        </div>

        {result.plans.length > 0 ? (
          <div className="muted">找到 {result.plans.length} 个可行方案（步数少的在前）· 单击预览（表格里虚线框），<b>双击直接执行</b></div>
        ) : (
          <div className="menu-note" style={{ fontSize: 13, color: 'var(--danger)', background: '#fdecec' }}>
            没有找到可行方案：当天没有能顶这个班的人。可以先把别人的班删成空白格，再回来调休。
          </div>
        )}

        {result.plans.length > 5 && (
          <label className="menu-row" style={{ fontSize: 12 }}>
            只看动到
            <select className="input" style={{ height: 26, fontSize: 12 }} value={onlyId} onChange={(e) => setOnlyId(e.target.value)} aria-label="只看动到某个人的方案">
              <option value="">所有人</option>
              {planPeople.map((id) => (
                <option key={id} value={id}>
                  {nameOf(id)}
                </option>
              ))}
            </select>
            的方案{onlyId && `（${shownPlans.length} 个）`}
          </label>
        )}

        {shownPlans.map(({ plan, i }) => (
          <button
            key={i}
            className={'plan-card' + (i === picked ? ' on' : '')}
            onClick={() => props.onPick(i)}
            onDoubleClick={() => {
              // 第一下单击已经选中了这个方案，双击直接执行，不用再去底下点确认
              if (i === picked) props.onConfirm();
              else props.onPick(i);
            }}
            title="双击直接执行这个方案"
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <strong style={{ fontSize: 14 }}>方案 {i + 1}</strong>
              <span className="badge gray">{plan.steps.length} 步</span>
              {plan.warnings.length > 0 ? <span className="badge warn">{plan.warnings.length} 条提示</span> : <span className="badge ok">规则检查通过</span>}
              {i === 0 && <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--primary)', fontWeight: 500 }}>推荐</span>}
            </span>
            {plan.steps.map((step, k) => (
              <span key={k} className="plan-step">
                <span>{nameOf(step.personId)}</span>
                <span className="badge gray">
                  {levelOf(step.personId)} · {step.fromLabel}
                </span>
                <span style={{ color: '#475467' }}>→</span>
                <span>
                  接{nameOf(step.takesFromPersonId)}的 <b>{view.shiftsById.get(step.takesShiftId)?.name}</b>
                </span>
              </span>
            ))}
            {plan.swaps.map((w, k) => (
              <span key={'w' + k} className="plan-step" style={{ color: '#7a3e00' }}>
                <span className="badge warn">跨天换班</span>
                <span>
                  {shortDate(w.date)} {weekdayName(w.date)}：{nameOf(w.personId)} <b>{view.shiftsById.get(w.shiftId)?.name}</b>→{view.shiftsById.get(w.otherShiftId)?.name}，
                  {nameOf(w.partnerId)} {view.shiftsById.get(w.otherShiftId)?.name}→<b>{view.shiftsById.get(w.shiftId)?.name}</b>（一进一出）
                </span>
              </span>
            ))}
            {plan.usesRest && <span style={{ fontSize: 12, color: 'var(--warn)' }}>这个方案动了当天“休”的人</span>}
            {plan.warnings.length > 0 && <span style={{ fontSize: 12, color: 'var(--warn)' }}>提示（不拦截）：{plan.warnings.join('；')}</span>}
          </button>
        ))}


        {result.excluded.length > 0 && (
          <details className="muted">
            <summary style={{ cursor: 'pointer' }}>有 {result.excluded.length} 个人因为规则限制不能顶班，点开看原因</summary>
            <ul style={{ margin: '6px 0 0', paddingLeft: 18, lineHeight: 1.8 }}>
              {result.excluded.map((e) => (
                <li key={e.personId}>{e.reason}</li>
              ))}
            </ul>
          </details>
        )}
      </div>

      {props.needReturn && result.plans.length > 0 && (
        <div className="card" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8, borderColor: '#f7c9a6', background: '#fff7f0', margin: '0 14px', maxHeight: 170, overflowY: 'auto', flexShrink: 0 }}>
          <div style={{ fontWeight: 700, fontSize: 13 }}>
            {target.name} 调休后需要还班：{requester.name} 在另一天替 {nameOf(result.plans[picked]?.steps[0].personId ?? '')} 上一个班
          </div>
          {props.returnOptions.length === 0 && <div className="muted">本轮里没有合适的还班日期，可以先记为“待还班”，以后再安排。</div>}
          <div className="menu-row">
            {props.returnOptions.map((o, i) => (
              <button key={o.date} className={'chip' + (props.returnChoice === i ? ' on' : '')} onClick={() => props.onPickReturn(i)} title={o.warnings.join('；') || undefined}>
                {shortDate(o.date)} {weekdayName(o.date)} 上 {view.shiftsById.get(o.shiftId)?.name}
                {o.warnings.length > 0 ? ' ·有提示' : ''}
              </button>
            ))}
            <button className={'chip' + (props.returnChoice === 'pending' || props.returnOptions.length === 0 ? ' on' : '')} onClick={() => props.onPickReturn('pending')}>
              先记为待还班
            </button>
          </div>
        </div>
      )}
      <div className="plan-panel-foot">
        <button className="btn" onClick={props.onClose}>
          取消
        </button>
        <button className="btn primary" disabled={result.plans.length === 0} onClick={props.onConfirm}>
          确认执行方案 {result.plans.length > 0 ? picked + 1 : ''}
        </button>
      </div>
    </section>
  );
}
