import { useEffect, useMemo, useState } from 'react';
import type { CSSProperties, MouseEvent } from 'react';
import { isWeekend, shortDate, weekdayName } from '../../domain/dates';
import { findLeavePlans, findReturnOptions } from '../../domain/plans';
import { checkLeaveRequest } from '../../domain/cellLock';
import { dayStats } from '../../domain/dayStats';
import { computeBalances, describeComp, leaveCell, planFillBlanks, planLinkLeaves, unlinkedLeaves } from '../../domain/leave';
import type { LeaveOption } from '../../domain/leave';
import { violationText } from '../../domain/rulesEngine';
import { describeCell, lastAppliedIndex } from '../../domain/schedule';
import type { AppData, CellValue, LevelId, Person } from '../../domain/types';
import { cellKey, levelLabel } from '../../domain/types';
import { useAppStore } from '../../store/appStore';
import { CellMenu } from './CellMenu';
import type { MenuPlacement } from './CellMenu';
import { DayStatsMenu } from './DayStatsMenu';
import { PlanPanel } from './PlanPanel';
import { LongLeaveDialog } from './LongLeaveDialog';
import { BatchDeleteDialog } from './BatchDeleteDialog';
import { planReturnLetters } from '../../domain/returnLetters';
import { longLeavePending } from '../../domain/longLeave';
import { longLeaveCell, longLeaveOn } from '../../domain/longLeaveDates';
import type { ScheduleView } from './useScheduleView';

interface OpenCell {
  personId: string;
  dayIndex: number;
  placement: MenuPlacement;
  openedAt: number;
}

interface LeaveSession {
  personId: string;
  dayIndex: number;
  option: LeaveOption; // 扣哪一种假
  picked: number;
  note: string;
  returnChoice: number | 'pending'; // 需还班时：选第几个还班日期，或者先记为待还班
}

interface GridProps {
  data: AppData;
  view: ScheduleView;
  showTools: boolean;
  showViolations: boolean;
  onCloseViolations(): void;
}

export function ScheduleGrid({ data, view, showTools, showViolations, onCloseViolations }: GridProps) {
  const commitChange = useAppStore((s) => s.commitChange);
  const undo = useAppStore((s) => s.undo);
  const setLinkChecked = useAppStore((s) => s.setLinkChecked);
  const openCellHistory = useAppStore((s) => s.openCellHistory);

  const [levelFilter, setLevelFilter] = useState<LevelId | 'all'>('all');
  const [onlyModified, setOnlyModified] = useState(false);
  const [onlyModifiedPeople, setOnlyModifiedPeople] = useState(false);
  const [openCell, setOpenCell] = useState<OpenCell | null>(null);
  const [leave, setLeave] = useState<LeaveSession | null>(null);
  const [toast, setToast] = useState('');
  const [focusKey, setFocusKey] = useState('');
  const [showFrozen, setShowFrozen] = useState(false);
  const [openDay, setOpenDay] = useState<{ date: string; placement: MenuPlacement } | null>(null);
  const [longLeaveFor, setLongLeaveFor] = useState<string | null>(null);
  const [showBatchDelete, setShowBatchDelete] = useState(false);
  // 默认只给最近一次操作动到的格子上底色；以前的改动恢复成普通颜色，免得一屏都是颜色分不清
  const [showAllMarks, setShowAllMarksState] = useState(() => {
    try {
      return localStorage.getItem('grid.showAllMarks') === '1';
    } catch {
      return false;
    }
  });
  const setShowAllMarks = (v: boolean) => {
    setShowAllMarksState(v);
    try {
      localStorage.setItem('grid.showAllMarks', v ? '1' : '0');
    } catch {
      // 存不了就只在这次打开时有效
    }
  };

  // 提示条几秒后自动消失，不一直占着地方
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), toast.length > 60 ? 20000 : 6000); // 内容长的多留一会儿
    return () => clearTimeout(timer);
  }, [toast]);

  const stats = useMemo(() => new Map(view.dates.map((d) => [d, dayStats(view.ruleCtx, d)])), [view]);
  // 点过“补记扣假”以后，没对上的格子一直标红，直到改好或手动关掉
  const linkChecked = (data.linkCheckedRounds ?? []).includes(view.round.id);
  const unlinked = useMemo(() => (linkChecked ? unlinkedLeaves(data, view.cells) : new Set<string>()), [linkChecked, data, view.cells]);
  // 剩余假期按本轮最后一天算
  const balances = useMemo(() => computeBalances(data, view.dates[view.dates.length - 1]), [data, view.dates]);

  const planResult = useMemo(() => {
    if (!leave) return null;
    return findLeavePlans({ ctx: view.ruleCtx, requesterId: leave.personId, dayIndex: leave.dayIndex, leaveShiftId: '', requesterTo: leaveCell(data, leave.option) });
    // 换方案、改备注不需要重新查找
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, leave?.personId, leave?.dayIndex, leave?.option]);

  const pickedPlan = planResult?.plans[leave?.picked ?? 0] ?? null;
  const leaveTargetShift = leave ? view.shiftOfCell(view.cells[cellKey(leave.personId, view.dates[leave.dayIndex])]) : null;
  // 3-4 / 3-5 / 3-7 这类需还班的班次：申请人在另一天替接班人上一个班
  const returnOptions = useMemo(() => {
    if (!leave || !pickedPlan || !leaveTargetShift?.needReturn) return [];
    return findReturnOptions(view.ruleCtx, pickedPlan.changes, leave.personId, pickedPlan.steps[0].personId, view.dates[leave.dayIndex]);
  }, [view, leave, pickedPlan, leaveTargetShift]);
  const pickedReturn = leave && typeof leave.returnChoice === 'number' ? returnOptions[leave.returnChoice] ?? null : null;

  // 方案预览：选中方案会变动的格子，key -> "原→新"
  const preview = useMemo(() => {
    const map = new Map<string, string>();
    if (!pickedPlan) return map;
    for (const ch of [...pickedPlan.changes, ...(pickedReturn?.changes ?? [])]) {
      map.set(cellKey(ch.personId, ch.date), `${describeCell(ch.from, view.shiftsById) || '空'}→${describeCell(ch.to, view.shiftsById)}`);
    }
    return map;
  }, [pickedPlan, pickedReturn, view.shiftsById]);

  const label = (person: Person, dayIndex: number) => `${person.name} ${shortDate(view.dates[dayIndex])}`;

  const commitCell = (kind: 'manual' | 'delete' | 'custom', person: Person, dayIndex: number, to: CellValue, title: string, warnings: string[] = []) => {
    const date = view.dates[dayIndex];
    commitChange(kind, title, [{ personId: person.id, date, from: view.cells[cellKey(person.id, date)] ?? null, to, role: 'manual' }], { warnings });
    setOpenCell(null);
    setToast(warnings.length > 0 ? `已保存：${title}。提示：${warnings.join('；')}` : `已保存：${title}`);
  };

  const locate = (key: string) => {
    setFocusKey(key);
    document.querySelector(`[data-cell="${key}"]`)?.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
  };

  const onCellClick = (e: MouseEvent<HTMLButtonElement>, personId: string, dayIndex: number) => {
    const rect = e.currentTarget.getBoundingClientRect();
    setLeave(null);
    setOpenCell({ personId, dayIndex, placement: { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right }, openedAt: Date.now() });
  };

  const startLeave = (person: Person, dayIndex: number, option: LeaveOption) => {
    setOpenCell(null);
    setLeave({ personId: person.id, dayIndex, option, picked: 0, note: '', returnChoice: 0 });
  };

  const confirmLeave = () => {
    if (!leave || !pickedPlan || !leaveTargetShift) return;
    const person = view.peopleById.get(leave.personId)!;
    const needReturn = leaveTargetShift.needReturn;
    const coverId = pickedPlan.steps[0].personId;
    let title = `${label(person, leave.dayIndex)} ${leave.option.text}（方案 ${leave.picked + 1}，${pickedPlan.steps.length} 步）`;
    if (needReturn) title += pickedReturn ? `，${shortDate(pickedReturn.date)} 还班` : '，待还班';
    if (pickedPlan.swaps.length > 0) title += `，跨天换班 ${pickedPlan.swaps.map((w) => shortDate(w.date)).join('、')}`;
    const leaveRuleWarns = checkLeaveRequest(view.ruleCtx, leave.personId, view.dates[leave.dayIndex]).soft;
    commitChange('leave', title, [...pickedPlan.changes, ...(pickedReturn?.changes ?? [])], {
      note: leave.note,
      warnings: [...leaveRuleWarns, ...pickedPlan.warnings, ...(pickedReturn?.warnings ?? [])],
      leave: {
        personId: leave.personId,
        date: view.dates[leave.dayIndex],
        leaveShiftId: leaveCell(data, leave.option).shiftId,
        fromShiftId: leaveTargetShift.id,
        coverPersonId: coverId,
        returnStatus: !needReturn ? 'none' : pickedReturn ? 'done' : 'pending',
        ...(pickedReturn ? { returnDate: pickedReturn.date } : {}),
      },
    });
    setLeave(null);
    setToast(`已执行：${title}，记为 1 条修改`);
  };

  // 空白格填假期、给没对应的调休补记扣假：都记成一条修改，可以撤销
  const runBatch = (what: '空白格自动填入假期' | '调休格子补记扣假', result: ReturnType<typeof planFillBlanks>) => {
    if (what === '调休格子补记扣假') setLinkChecked(view.round.id, true);
    const left = result.left.map((x) => `${view.peopleById.get(x.personId)?.name} ${shortDate(x.date)}`);
    const leftText = left.length > 0 ? `${left.length} 格没有可以扣的假，要人工借休或排班：${left.slice(0, 8).join('、')}${left.length > 8 ? '…' : ''}` : '';
    if (result.changes.length === 0) {
      setToast(leftText || '没有需要处理的格子');
      return;
    }
    if (!window.confirm(`${what}：${result.changes.length} 格，从每人剩余假期里扣（先法定假、后年休假）。\n${leftText}\n\n确定吗？（可以撤销）`)) return;
    commitChange('fillLeave', `${what}：${result.changes.length} 格`, result.changes);
    setToast(`已执行：${what} ${result.changes.length} 格。${leftText}`);
  };

  // 整轮都在休长假的人默认不显示在排班表里
  const frozenPeople = view.roundPeople.filter((p) => view.hiddenIds.has(p.id));
  const frozenPending = longLeavePending(data, view.round.id).map((x) => ({ person: view.peopleById.get(x.personId)!, count: x.count }));
  const awayIds = new Set((data.longLeaves ?? []).filter((l) => l.startDate <= view.dates[view.dates.length - 1] && l.endDate >= view.dates[0]).map((l) => l.personId));
  const shownGroups = view.groups
    .map((g) => ({ ...g, people: showFrozen ? g.people : g.people.filter((p) => !view.hiddenIds.has(p.id)) }))
    .filter((g) => g.people.length > 0);
  const rowNo = new Map(shownGroups.flatMap((g) => g.people).map((p, i) => [p.id, i + 1]));
  const groups = shownGroups.filter((g) => levelFilter === 'all' || g.level.id === levelFilter);
  const longLeavePerson = longLeaveFor ? view.peopleById.get(longLeaveFor) ?? null : null;
  const gridStyle = { '--days': view.dates.length } as CSSProperties;
  const leavePerson = leave ? view.peopleById.get(leave.personId) : null;
  // 撤销等操作可能让申请人当天已经没有班了，这时就不再显示方案浮窗
  const leaveTarget = leaveTargetShift;

  // 有改动的人（整行标出来）和最近一次操作动到的格子（闪几下并加深色框）
  const modifiedPeople = new Set(Array.from(view.modified).map((k) => k.split('|')[0]));
  const lastIdx = lastAppliedIndex(view.changes);
  const latestKeys = new Set(lastIdx >= 0 ? view.changes[lastIdx].changes.map((c) => cellKey(c.personId, c.date)) : []);
  const latestPeople = new Set(Array.from(latestKeys).map((k) => k.split('|')[0]));
  const visibleGroups = groups
    .map((g) => ({ ...g, people: onlyModifiedPeople ? g.people.filter((p) => modifiedPeople.has(p.id)) : g.people }))
    .filter((g) => g.people.length > 0);

  return (
    <div className="grid-page">
      {openCell && <button className="scrim" aria-label="关闭菜单" onClick={() => setOpenCell(null)} />}

      {openDay && <button className="scrim" aria-label="关闭统计" onClick={() => setOpenDay(null)} />}
      {openDay && <DayStatsMenu date={openDay.date} stats={stats.get(openDay.date)!} placement={openDay.placement} />}

      {showTools && <div className="grid-toolbar">
        <button className={'chip' + (levelFilter === 'all' ? ' on' : '')} onClick={() => setLevelFilter('all')}>
          全部
        </button>
        {view.groups.map((g) => (
          <button key={g.level.id} className={'chip' + (levelFilter === g.level.id ? ' on' : '')} onClick={() => setLevelFilter(g.level.id)}>
            {levelLabel(g.level)}
          </button>
        ))}
        <span className="toolbar-sep" />
        <button className={'chip mark' + (onlyModifiedPeople ? ' on' : '')} onClick={() => setOnlyModifiedPeople(!onlyModifiedPeople)} aria-pressed={onlyModifiedPeople}>
          只看改过的人（{modifiedPeople.size}）
        </button>
        <button className={'chip mark' + (onlyModified ? ' on' : '')} onClick={() => setOnlyModified(!onlyModified)} aria-pressed={onlyModified}>
          淡化没改的格子
        </button>
        <button
          className={'chip mark' + (showAllMarks ? ' on' : '')}
          onClick={() => setShowAllMarks(!showAllMarks)}
          aria-pressed={showAllMarks}
          title="默认只有最近一次操作的格子有底色；打开后本轮所有改动都上底色"
        >
          全部改动底色
        </button>
        {frozenPeople.length > 0 && (
          <button className={'chip' + (showFrozen ? ' on' : '')} onClick={() => setShowFrozen(!showFrozen)} aria-pressed={showFrozen}>
            显示整轮长假的人（{frozenPeople.length}）
          </button>
        )}
        <button className="chip" onClick={() => setShowBatchDelete(true)} title="一键删除调休、补休、自定义内容等，可撤销">
          批量删除…
        </button>
        <button
          className="chip"
          title="药师当天是空白格、而字母班被别的级别上着时，把字母班还给药师，原来的人变成空白格"
          onClick={() => {
            const { moves, changes } = planReturnLetters(data);
            if (moves.length === 0) {
              setToast('没有可以还给药师的字母班（药师当天没有空白格，或字母班都是药师在上）');
              return;
            }
            const list = moves
              .slice(0, 12)
              .map((m) => `${shortDate(m.date)} ${view.peopleById.get(m.fromPersonId)?.name} 的 ${view.shiftsById.get(m.shiftId)?.name} → ${view.peopleById.get(m.toPersonId)?.name}`)
              .join('\n');
            if (!window.confirm(`把 ${moves.length} 个字母班还给药师：\n\n${list}${moves.length > 12 ? '\n…' : ''}\n\n原来上班的人变成空白格。确定吗？（可以撤销）`)) return;
            const title = `字母班还给药师：${moves.length} 个班`;
            commitChange('manual', title, changes);
            setToast(`已执行：${title}`);
          }}
        >
          字母班还给药师
        </button>
        <button className="chip" title="本轮剩下的空白格，按“先法定假、后年休假”填入每人可以用的假期并扣减" onClick={() => runBatch('空白格自动填入假期', planFillBlanks(data))}>
          空白格填入假期
        </button>
        <button className="chip" title="导入的表里已有的 补国庆、调休、补国斓 等，按文字对上是谁的哪天假，并从剩余假期里扣掉" onClick={() => runBatch('调休格子补记扣假', planLinkLeaves(data))}>
          导入的调休补记扣假
        </button>
        <div className="spacer" />
        <span className="legend-item"><span className="swatch s-mod-manual" />手工改过</span>
        <span className="legend-item"><span className="swatch s-requester" />调休</span>
        <span className="legend-item"><span className="swatch s-cover" />被联动改班</span>
        <span className="legend-item"><span className="swatch" style={{ outline: '2px solid #1b2430', outlineOffset: -2 }} />最近一次</span>
        <span className="legend-item"><span className="swatch k-empty" />空白格</span>
      </div>}

      {frozenPending.length > 0 && (
        <div className="menu-note" style={{ margin: '0 0 6px', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', color: '#7a3e00', background: '#fff7ed' }}>
          <span>休长假的人本轮还有班没分出去：</span>
          {frozenPending.map(({ person, count }) => (
            <button key={person.id} className="btn" style={{ height: 26 }} onClick={() => setLongLeaveFor(person.id)}>
              {person.name} {count} 个班 · 分配给调休的人…
            </button>
          ))}
        </div>
      )}

      {linkChecked && (
        <div className="menu-note" style={{ margin: '0 0 6px', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', color: unlinked.size > 0 ? '#991b1b' : '#15803d', background: unlinked.size > 0 ? '#fdecec' : '#ecfdf3' }}>
          {unlinked.size > 0 ? (
            <span>
              <b>{unlinked.size} 格</b>调休没对上是哪天的假，已标红底。点开格子重新选（自己的假、借同事的、补休明细都可以），选好后红底自动消失。
            </span>
          ) : (
            <span>本轮的调休都对上假期了。</span>
          )}
          {unlinked.size > 0 && (
            <button className="btn" style={{ height: 26 }} onClick={() => locate(Array.from(unlinked)[(Array.from(unlinked).indexOf(focusKey) + 1) % unlinked.size])}>
              定位下一格
            </button>
          )}
          <button className="btn" style={{ height: 26 }} onClick={() => setLinkChecked(view.round.id, false)}>
            {unlinked.size > 0 ? '取消标红' : '知道了'}
          </button>
        </div>
      )}

      <div
        className="grid"
        style={gridStyle}
        onScroll={() => {
          // 表格滚动后菜单就对不上格子了，关掉；刚点开时浏览器把格子滚进视野的那一下不算
          if (openCell && Date.now() - openCell.openedAt > 300) setOpenCell(null);
          setOpenDay(null);
        }}
      >
        <div className="grid-inner">
          <div className="grid-row grid-head">
            <div className="hc">序号</div>
            <div className="hc">姓名</div>
            {view.dates.map((d) => {
              const s = stats.get(d)!;
              return (
                <button
                  key={d}
                  className={'hc day' + (isWeekend(d) ? ' weekend' : '')}
                  title="点开看当天各班次人数和漏排的班次"
                  aria-expanded={openDay?.date === d}
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    setOpenCell(null);
                    setOpenDay({ date: d, placement: { top: r.top, bottom: r.bottom, left: r.left, right: r.right } });
                  }}
                >
                  <b>
                    {shortDate(d)} {weekdayName(d).slice(1)}
                  </b>
                  <span>
                    {s.total} 人{s.missing.length > 0 && <i>漏{s.missing.length}</i>} ▾
                  </span>
                </button>
              );
            })}
            <div className="hc" title={`到 ${shortDate(view.dates[view.dates.length - 1])} 为止：剩余法定假 / 剩余年休假`}>
              法定/年假
            </div>
          </div>

          {visibleGroups.map((g) => (
            <div key={g.level.id}>
              <div className="group-row">
                {levelLabel(g.level)} · {g.people.length} 人
              </div>
              {g.people.map((person) => (
                <div key={person.id} className={'grid-row' + ((showAllMarks ? modifiedPeople : latestPeople).has(person.id) ? ' row-modified' : '')}>
                  <div className="fx">{rowNo.get(person.id)}</div>
                  <div className="fx name" style={g.level.nameColor ? { color: g.level.nameColor } : undefined} title={levelLabel(g.level)}>
                    {person.name}
                    {(person.status === 'frozen' || awayIds.has(person.id)) && <span className="person-tag">长假</span>}
                    {person.status === 'noRotate' && <span className="person-tag">锁行</span>}
                  </div>
                  {view.dates.map((date, dayIndex) => {
                    const key = cellKey(person.id, date);
                    const value = view.cells[key] ?? null;
                    const shift = view.shiftOfCell(value);
                    const text = describeCell(value, view.shiftsById);
                    const isModified = view.modified.has(key);
                    // 底色只标最近一次操作（打开“显示全部改动底色”时标出本轮所有改动）
                    const marked = isModified && (showAllMarks || latestKeys.has(key));
                    const role = marked ? view.roles[key] : undefined;
                    const previewText = preview.get(key);
                    const isOpen = openCell?.personId === person.id && openCell.dayIndex === dayIndex;
                    const isLeaveSource = leave?.personId === person.id && leave.dayIndex === dayIndex;

                    let cls = 'cell ';
                    if (previewText) {
                      cls += 's-preview';
                    } else if (unlinked.has(key)) {
                      cls += 's-unlinked';
                    } else if (marked) {
                      // 改过的格子整格上色，一眼能看出谁被调整了
                      cls += role === 'requester' ? 's-requester' : role === 'cover' ? 's-cover' : 's-mod-manual';
                    } else {
                      cls += value === null ? 'k-empty' : shift ? 'k-' + shift.category : 'k-custom';
                      if (onlyModified && !isModified) cls += ' s-dim';
                    }
                    const comp = value && 'shiftId' in value ? value.comp : undefined;
                    const cellVs = view.cellViolations.get(key);
                    if (cellVs && !previewText) cls += cellVs.some((v) => v.severity === 'hard') ? ' v-hard' : ' v-soft';
                    if ((latestKeys.has(key) || focusKey === key) && !previewText) cls += ' s-latest';
                    if (isOpen || (isLeaveSource && !previewText)) cls += ' s-selected';

                    return (
                      <div key={date} className="cell-wrap">
                        <button
                          className={cls}
                          data-cell={key}
                          title={[isModified ? `${text} · 本轮改过，点开看记录` : text || '空白格', ...(comp ? [describeComp(data, comp)] : []), ...(unlinked.has(key) ? ['没对上是哪天的假，点开重新选'] : []), ...(cellVs ?? []).map((v) => v.message)].join('\n')}
                          aria-label={`${person.name} ${shortDate(date)} ${text || '空白'}${isModified ? '，有修改记录' : ''}`}
                          onClick={(e) => onCellClick(e, person.id, dayIndex)}
                        >
                          {previewText ?? text}
                        </button>
                        {isOpen && (
                          <CellMenu
                            data={data}
                            view={view}
                            person={person}
                            dayIndex={dayIndex}
                            placement={openCell.placement}
                            onStartLeave={(o) => startLeave(person, dayIndex, o)}
                            onSetLeave={(o) => {
                              // 更正主动申请的调休时保留“已申请”的身份，免得又被拉去顶班
                              const role = view.roles[key] === 'requester' && shift?.category === 'leave' ? 'requester' : 'manual';
                              const title = `${label(person, dayIndex)} 填入 ${o.text}`;
                              commitChange('manual', title, [{ personId: person.id, date, from: value, to: leaveCell(data, o), role }]);
                              setOpenCell(null);
                              setToast(`已保存：${title}`);
                            }}
                            onPickShift={(s, warns, violations, swap) => {
                              const title = `${label(person, dayIndex)} 改为 ${s.name}`;
                              if (swap) {
                                const back = describeCell(swap.changes[1].to, view.shiftsById) || '空白格';
                                const swapTitle = `${title}，${swap.partner.name} 改为 ${back}（${swap.mode === 'swap' ? '同日互换' : '接过来'}）`;
                                commitChange('manual', swapTitle, swap.changes, { warnings: warns });
                                setOpenCell(null);
                                setToast(warns.length > 0 ? `已保存：${swapTitle}。提示：${warns.join('；')}` : `已保存：${swapTitle}`);
                                return;
                              }
                              if (violations.length > 0) {
                                const ok = window.confirm(`${title} 会违反下面的规则：\n\n${violations.map((v) => '· ' + v).join('\n')}\n\n确定仍要这样排吗？这次改动会在修改记录里标成“违规放行”。`);
                                if (!ok) return;
                                commitCell('manual', person, dayIndex, { shiftId: s.id }, title + '（违规放行）', [...violations.map((v) => '违规放行：' + v), ...warns]);
                                return;
                              }
                              commitCell('manual', person, dayIndex, { shiftId: s.id }, title, warns);
                            }}
                            onSetCustom={(t) => commitCell('custom', person, dayIndex, { custom: t }, `${label(person, dayIndex)} 填写“${t}”`)}
                            onDelete={() => commitCell('delete', person, dayIndex, null, `${label(person, dayIndex)} 删除班次`)}
                            onOpenHistory={() => {
                              setOpenCell(null);
                              openCellHistory(person.id, date);
                            }}
                            onClearLongLeave={() => {
                              const l = longLeaveOn(data, person.id, date);
                              if (l) commitCell('manual', person, dayIndex, longLeaveCell(l), `${label(person, dayIndex)} 的 ${text} 已另外安排，改成长假`);
                            }}
                          />
                        )}
                      </div>
                    );
                  })}
                  <div className="fx" style={(balances.get(person.id)?.total ?? 0) < 0 ? { color: 'var(--danger)', fontWeight: 700 } : undefined}>
                    {(balances.get(person.id)?.statutoryLeft ?? 0) + (balances.get(person.id)?.carriedStatutory ?? 0)} /{' '}
                    {(balances.get(person.id)?.annualLeft ?? 0) + (balances.get(person.id)?.carried ?? 0) - (balances.get(person.id)?.carriedStatutory ?? 0)}
                    {(balances.get(person.id)?.owed ?? 0) > 0 && ` 欠${balances.get(person.id)!.owed}`}
                  </div>
                </div>
              ))}
            </div>
          ))}
          {visibleGroups.length === 0 && <div className="muted" style={{ padding: 24, textAlign: 'center' }}>本轮还没有改过的人</div>}
        </div>
      </div>

      {showViolations && (
        <section className="violation-panel" aria-label="规则检查结果">
          <div className="plan-panel-head" style={{ cursor: 'default' }}>
            <strong style={{ fontSize: 14 }}>规则检查：违规 {view.hardCount}，提示 {view.softCount}</strong>
            <div className="spacer" />
            <button className="btn icon" aria-label="关闭" onClick={onCloseViolations}>
              ✕
            </button>
          </div>
          <div style={{ overflowY: 'auto', flex: 1 }}>
            {view.violations.length === 0 && <div className="muted" style={{ padding: 16 }}>没有发现问题</div>}
            {[...view.violations]
              .sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'hard' ? -1 : 1))
              .map((v, i) => (
                <button
                  key={i}
                  className="violation-item"
                  onClick={() => v.personId && v.dates[0] && locate(cellKey(v.personId, v.dates[0]))}
                  title={v.personId ? '点击定位到表格里的格子' : undefined}
                >
                  <span className={'badge ' + (v.severity === 'hard' ? 'red' : 'warn')} style={{ marginRight: 6 }}>
                    {v.severity === 'hard' ? '违规' : '提示'}
                  </span>
                  {violationText(v, view.peopleById)}
                  {v.dates.length > 0 && <span className="muted"> · {v.dates.slice(0, 4).map(shortDate).join('、')}{v.dates.length > 4 ? '…' : ''}</span>}
                </button>
              ))}
          </div>
          <div className="muted" style={{ padding: '8px 12px', borderTop: '1px solid var(--line-soft)' }}>
            “违规”的规则在改班时会拦截；“提示”只提醒。可以在左侧“规则”里调整。
          </div>
        </section>
      )}

      {toast && (
        <div className="toast">
          <span style={{ width: 8, height: 8, borderRadius: 4, background: '#34d399' }} />
          <span>{toast}</span>
          <button
            className="btn"
            style={{ height: 26, background: 'transparent', color: '#fff', borderColor: '#475467' }}
            onClick={() => {
              undo();
              setToast('已撤销上一步');
            }}
          >
            撤销
          </button>
          <button className="btn icon" style={{ height: 26, width: 26, background: 'transparent', color: '#fff', borderColor: '#475467' }} aria-label="关闭提示" onClick={() => setToast('')}>
            ✕
          </button>
        </div>
      )}

      {showBatchDelete && <BatchDeleteDialog view={view} onClose={() => setShowBatchDelete(false)} />}
      {longLeavePerson && <LongLeaveDialog data={data} view={view} person={longLeavePerson} onClose={() => setLongLeaveFor(null)} />}

      {leave && leavePerson && leaveTarget && planResult && (
        <PlanPanel
          view={view}
          requester={leavePerson}
          dayIndex={leave.dayIndex}
          target={leaveTarget}
          data={data}
          option={leave.option}
          result={planResult}
          picked={leave.picked}
          note={leave.note}
          returnOptions={returnOptions}
          needReturn={!!leaveTarget.needReturn}
          returnChoice={leave.returnChoice}
          onPickReturn={(c) => setLeave({ ...leave, returnChoice: c })}
          onPick={(i) => setLeave({ ...leave, picked: i, returnChoice: 0 })}
          onChangeLeave={(option) => setLeave({ ...leave, option })}
          onChangeNote={(note) => setLeave({ ...leave, note })}
          onConfirm={confirmLeave}
          onClose={() => setLeave(null)}
        />
      )}
    </div>
  );
}
