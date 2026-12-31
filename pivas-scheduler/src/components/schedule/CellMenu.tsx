import { useLayoutEffect, useRef, useState } from 'react';
import { shortDate, weekdayName } from '../../domain/dates';
import { checkLeaveRequest, isFixedCell, isRequesterCell } from '../../domain/cellLock';
import { describeComp, describeLeaveRef, leaveOf } from '../../domain/leave';
import type { LeaveOption } from '../../domain/leave';
import { LeaveChooser } from '../LeaveChooser';
import { longLeaveOn } from '../../domain/longLeaveDates';
import { canPersonWork } from '../../domain/rules';
import { checkChanges, isWork, violationText } from '../../domain/rulesEngine';
import { cellHistory, describeCell } from '../../domain/schedule';
import type { AppData, Person, ShiftType } from '../../domain/types';
import { dailyMax, holdersOn, sameDayChange } from '../../domain/sameDaySwap';
import type { SameDaySwap } from '../../domain/sameDaySwap';
import { cellKey } from '../../domain/types';
import type { ScheduleView } from './useScheduleView';

// 被点的格子在窗口里的位置；菜单贴着它弹出，并保证整个菜单都在窗口里
export interface MenuPlacement {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

const MENU_WIDTH = 320;
const MARGIN = 8;

interface Props {
  data: AppData;
  view: ScheduleView;
  person: Person;
  dayIndex: number;
  placement: MenuPlacement;
  onStartLeave(option: LeaveOption): void; // 当天有班：找人顶班
  onSetLeave(option: LeaveOption): void; // 空白格、已经在休的格子：直接填
  // violations：选了违反拦截规则的班次（用户打开了“仍要排”）时，违反了哪些规则
  // swap：这个班当天已排满，和当天上这个班的人互换
  onPickShift(shift: ShiftType, warnings: string[], violations: string[], swap?: SameDaySwap): void;
  onSetCustom(text: string): void;
  onDelete(): void;
  onOpenHistory(): void;
  onClearLongLeave(): void; // 长假里没分出去的班已经另外安排好了，改成长假
}

export function CellMenu({ data, view, person, dayIndex, placement, onStartLeave, onSetLeave, onPickShift, onSetCustom, onDelete, onOpenHistory, onClearLongLeave }: Props) {
  const [customText, setCustomText] = useState('');
  const [editingCustom, setEditingCustom] = useState(false);
  const [force, setForce] = useState(false); // 仍要排：允许选违反拦截规则的班次
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ top: placement.bottom + 4, left: placement.left, visible: false });

  // 先渲染出来量高度，再决定往下还是往上弹，避免菜单被窗口边缘截掉
  useLayoutEffect(() => {
    const h = ref.current?.offsetHeight ?? 0;
    let top = placement.bottom + 4;
    if (top + h > window.innerHeight - MARGIN) top = Math.max(MARGIN, Math.min(placement.top - h - 4, window.innerHeight - MARGIN - h));
    let left = placement.left;
    if (left + MENU_WIDTH > window.innerWidth - MARGIN) left = Math.max(MARGIN, placement.right - MENU_WIDTH);
    setPos({ top, left, visible: true });
  }, [placement, editingCustom, force]);

  const date = view.dates[dayIndex];
  const value = view.cells[cellKey(person.id, date)] ?? null;
  const current = view.shiftOfCell(value);

  const history = cellHistory(data, view.round.id, person.id, date);
  const changedTimes = history.length - 1;

  const working = isWork(current);
  const onLeave = current?.category === 'leave';
  // 主动申请过调休的：不能再申请、不能再选休，只能更正扣哪天的假
  const requested = isRequesterCell(view.ruleCtx, person.id, date);
  // 禁调班次（3-4~3-7、夜班等）：除了删除班次，什么都不能选
  const fixed = isFixedCell(view.ruleCtx, person.id, date);
  // 空白格、自定义内容、已经在休的格子不用找人顶班，休假直接填；当天有班的要按规则判断能不能调休
  const direct = !working && current?.category !== 'off';
  const leaveRules = direct ? { hard: [], soft: [] } : checkLeaveRequest(view.ruleCtx, person.id, date);
  const leaveWhy = leaveRules.hard.join('；');
  const leaveRef = leaveOf(value);
  const comp = value && 'shiftId' in value ? value.comp : undefined;
  const longLeave = longLeaveOn(data, person.id, date);

  // 当前是每天只有 1 个的班（如 3-7），直接换成别的班后当天这个班就没人上了，提醒一下
  const leftEmpty =
    current && isWork(current) && dailyMax(view.ruleCtx, current, date) <= 1 && holdersOn(view.ruleCtx, date, current, person.id).length === 0
      ? [`换了以后当天 ${current.name} 没人上`]
      : [];

  // 只列出这个人按级别能上的班次；违反拦截规则的置灰并说明原因，违反提示规则的可以选但标出来
  const choices = data.shifts
    .filter((s) => s.category !== 'leave' && !s.deleted && s.allowedLevels.includes(person.levelId))
    .sort((a, b) => a.order - b.order)
    .map((s) => {
      if (s.id === current?.id) return { shift: s, why: '', warns: [] as string[], forcible: false, hard: [] as string[] };
      if (fixed) return { shift: s, why: `${current!.name} 是禁调班次，要改先删除班次`, warns: [] as string[], forcible: false, hard: [] as string[] };
      const special = canPersonWork(person, s);
      if (special) return { shift: s, why: special, warns: [] as string[], forcible: false, hard: [] as string[] };
      // 休和申请休息同一级别：不能申请休息的，也不能选休
      const offWhy = s.category === 'off' ? (requested ? '当天已经申请过调休，不能再选休' : leaveWhy) : '';
      if (offWhy) return { shift: s, why: offWhy, warns: [] as string[], forcible: false, hard: [] as string[] };
      // 当天这个班已排满：和上这个班的人互换（空白格就是把班接过来）；换不了就不能选
      const same = sameDayChange(view.ruleCtx, person, date, s);
      if (same.kind === 'swap') return { shift: s, why: '', warns: same.swap.warnings, forcible: false, hard: [] as string[], swap: same.swap };
      if (same.kind === 'blocked') return { shift: s, why: same.reason, warns: [] as string[], forcible: true, hard: [same.reason] };
      const result = checkChanges(view.ruleCtx, [{ personId: person.id, date, from: value, to: { shiftId: s.id }, role: 'manual' }]);
      return {
        shift: s,
        why: result.hard[0]?.message ?? '',
        warns: [...leftEmpty, ...result.soft.map((v) => violationText(v, view.peopleById))],
        forcible: result.hard.length > 0, // 规则拦截的可以“仍要排”；级别、人员特例不行
        hard: result.hard.map((v) => violationText(v, view.peopleById)),
      };
    });
  const existing = view.cellViolations.get(cellKey(person.id, date)) ?? [];
  const blockedReasons = Array.from(new Set(choices.map((c) => c.why).filter(Boolean)));

  // 长假期间不排班：要排先改长假日期；还没分出去的班可以改成长假
  if (longLeave) {
    return (
      <div ref={ref} className="cell-menu" role="dialog" aria-label="格子操作" style={{ top: pos.top, left: pos.left, visibility: pos.visible ? 'visible' : 'hidden' }}>
        <div className="menu-title">
          {person.name} · {shortDate(date)} {weekdayName(date)} · {longLeave.type}
        </div>
        <div className="menu-note">
          {longLeave.startDate} ~ {longLeave.endDate} 在休{longLeave.type}，不参与排班和联动。要在这一天排班，先到“人员”页修改长假日期。
        </div>
        {working && (
          <>
            <div className="menu-note" style={{ color: 'var(--warn)', background: '#fff7ed' }}>
              这一天原来的 {current!.name} 还没分出去。可以用表格上方的“分配”；如果已经手工安排给别人了，点下面把这一格改成长假。
            </div>
            <button className="btn" onClick={onClearLongLeave}>
              已另外安排，改成长假
            </button>
          </>
        )}
      </div>
    );
  }

  return (
    <div ref={ref} className="cell-menu" role="dialog" aria-label="格子操作" style={{ top: pos.top, left: pos.left, visibility: pos.visible ? 'visible' : 'hidden' }}>
      <div className="menu-title">
        {person.name} · {shortDate(date)} {weekdayName(date)} · 当前：{describeCell(value, view.shiftsById) || '空白'}
      </div>

      {changedTimes > 0 ? (
        <div className="menu-history">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#9a3412', fontWeight: 700 }}>
            <span className="mark-triangle" />
            本轮改过 {changedTimes} 次
          </div>
          <div className="menu-row">
            {history.map((h, i) => (
              <span key={i} style={{ display: 'contents' }}>
                <span className={'history-value' + (i === history.length - 1 ? ' last' : '')}>{describeCell(h.value, view.shiftsById) || '空白'}</span>
                {i < history.length - 1 && <span style={{ color: '#475467', fontSize: 12 }}>→</span>}
              </span>
            ))}
          </div>
          <div className="muted" style={{ fontSize: 11 }}>
            最近一次：{history[history.length - 1].label}
          </div>
          <button className="menu-link" style={{ padding: 0, color: 'var(--primary)', fontSize: 12 }} onClick={onOpenHistory}>
            查看完整修改记录 →
          </button>
        </div>
      ) : (
        <div className="muted">原始排班，本轮没有改过</div>
      )}

      {existing.length > 0 && (
        <div className="menu-note" style={{ color: existing.some((v) => v.severity === 'hard') ? 'var(--danger)' : 'var(--warn)', background: '#fff7ed' }}>
          这个格子目前的问题：{existing.map((v) => v.message).join('；')}
        </div>
      )}

      {fixed && (
        <div className="menu-note" style={{ color: 'var(--warn)', background: '#fff7ed' }}>
          {current!.name} 排好后不能调休、不能换班。确实要改，先点最下面的“删除班次”解锁。
        </div>
      )}
      <div className="menu-section">
        {requested ? '已申请过调休，不能再次申请；扣错了假可以在这里更正' : onLeave ? '更改假期（直接生效）' : direct ? '休假（空白格直接填，不用找人顶班）' : '申请休息（会找人顶班）'}
      </div>
      <LeaveChooser
        data={data}
        personId={person.id}
        date={date}
        exclude={{ cell: cellKey(person.id, date) }}
        selected={onLeave ? { ref: leaveRef, text: describeCell(value, view.shiftsById), label: '', comp } : null}
        disabled={fixed || !!leaveWhy}
        onPick={(o) => (direct ? onSetLeave(o) : onStartLeave(o))}
      />
      {onLeave && <div className="menu-note">{leaveRef ? describeLeaveRef(data, leaveRef) : comp ? describeComp(data, comp) : '这一格还没有对应到哪天的假，没有扣减'}；改成上班或删除后假期自动退回</div>}
      {leaveWhy && !fixed && <div className="menu-note">{leaveWhy}</div>}
      {!leaveWhy && leaveRules.soft.length > 0 && <div className="menu-note" style={{ color: 'var(--warn)' }}>提示：{leaveRules.soft.join('；')}</div>}

      <div className="menu-section">换成其他班次（只列出这个级别能上的）</div>
      <div className="menu-row">
        {choices.map((c) => {
          const { shift, why, warns, forcible, hard } = c;
          const swap = 'swap' in c ? c.swap : undefined;
          const swapText = swap
            ? swap.mode === 'swap'
              ? `当天 ${shift.name} 已排满，和 ${swap.partner.name} 互换（${swap.partner.name} 改为 ${current?.name}）`
              : `把 ${swap.partner.name} 的 ${shift.name} 接过来（${swap.partner.name} 变成空白格）`
            : '';
          return (
            <button
              key={shift.id}
              className={
                'shift-choice' + (shift.id === current?.id ? ' current' : '') + (warns.length > 0 ? ' warn' : '') + (force && forcible ? ' forced' : '')
              }
              disabled={!!why && !(force && forcible)}
              title={
                swap
                  ? swapText + (warns.length > 0 ? `；提示：${warns.join('；')}` : '')
                  : why
                    ? force && forcible
                      ? `会违反：${hard.join('；')}`
                      : why
                    : warns.length > 0
                      ? `可以换，但有提示：${warns.join('；')}`
                      : `换成 ${shift.name}`
              }
              onClick={() => shift.id !== current?.id && onPickShift(shift, warns, force && forcible ? hard : [], swap)}
            >
              {shift.name}
              {swap && <span style={{ fontSize: 10, marginLeft: 2 }}>⇄</span>}
            </button>
          );
        })}
      </div>
      {blockedReasons.length > 0 && !force && <div className="menu-note">划线的班次不能选：{blockedReasons.join('；')}</div>}
      {choices.some((c) => c.forcible) && (
        <label style={{ display: 'flex', alignItems: 'flex-start', gap: 6, fontSize: 12, lineHeight: 1.5, color: force ? 'var(--danger)' : 'var(--ink-2)', cursor: 'pointer' }}>
          <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} style={{ marginTop: 2, flexShrink: 0 }} />
          仍要排（违反规则的班次也能选，选的时候会再确认一次，并记入修改记录）
        </label>
      )}
      {choices.some((c) => c.warns.length > 0) && <div className="menu-note">带橙点的班次可以选，但会有规则提示（鼠标停在上面能看到）</div>}
      {choices.some((c) => 'swap' in c && c.swap) && (
        <div className="menu-note">
          带 ⇄ 的班次当天已经排满，选了会和当天上这个班的人{value === null ? '换：把他的班接过来，他变成空白格' : '互换'}（鼠标停在上面能看到是谁）
        </div>
      )}

      <div style={{ borderTop: '1px solid var(--line-soft)', paddingTop: 6, display: 'flex', flexDirection: 'column' }}>
        {editingCustom ? (
          <form
            className="menu-row"
            style={{ padding: '4px 0' }}
            onSubmit={(e) => {
              e.preventDefault();
              if (customText.trim()) onSetCustom(customText.trim());
            }}
          >
            <input className="input" style={{ flex: 1, height: 30 }} autoFocus placeholder="如：外出培训" value={customText} onChange={(e) => setCustomText(e.target.value)} aria-label="自定义内容" />
            <button className="btn primary" type="submit" disabled={!customText.trim()}>
              确定
            </button>
          </form>
        ) : (
          <button className="menu-link" disabled={fixed} onClick={() => setEditingCustom(true)}>
            ✎　填写自定义内容（如 外出培训）
          </button>
        )}
        <button className="menu-link danger" onClick={onDelete} disabled={value === null}>
          ✕　删除班次（变成空白格，可以接任何班）
        </button>
      </div>
    </div>
  );
}
