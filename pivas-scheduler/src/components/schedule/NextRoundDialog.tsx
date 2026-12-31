import { useMemo, useState } from 'react';
import { addDays, shortDate, weekdayName } from '../../domain/dates';
import { generateNextRound, rotationOwners } from '../../domain/rounds';
import { getRound } from '../../domain/schedule';
import type { AppData } from '../../domain/types';
import { useAppStore } from '../../store/appStore';

// 生成下一轮：说明滚动规则，选模板，预览谁接谁的行，确认后切到新一轮
export function NextRoundDialog({ data, onClose }: { data: AppData; onClose(): void }) {
  const addRound = useAppStore((s) => s.addRound);
  const [useModified, setUseModified] = useState(true);
  const startDate = addDays(getRound(data).startDate, getRound(data).days);
  const endDate = addDays(startDate, getRound(data).days - 1);
  const pendingApps = (data.leaveApplications ?? []).filter((a) => a.status === 'pending' && a.date >= startDate && a.date <= endDate);
  const [processApps, setProcessApps] = useState(true);
  const [returnLetters, setReturnLetters] = useState(true);
  const [fillBlanks, setFillBlanks] = useState(true);
  const current = getRound(data);
  const result = useMemo(() => generateNextRound(data, { useModified }), [data, useModified]);
  const peopleById = new Map(data.people.map((p) => [p.id, p]));
  const start = addDays(current.startDate, current.days);
  const end = addDays(start, current.days - 1);
  const moved = new Set(result.moves.map((m) => m.personId));
  const onLeave = new Set((data.longLeaves ?? []).filter((l) => l.startDate <= start && l.endDate >= current.startDate).map((l) => l.personId));
  const locked = rotationOwners(data, current).order.filter((p) => !moved.has(p.id) && (p.status !== 'active' || onLeave.has(p.id)));

  return (
    <div className="overlay" style={{ background: 'rgba(27, 36, 48, 0.45)' }}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="next-round-title" style={{ maxWidth: 640, gap: 14 }}>
        <h1 id="next-round-title" style={{ margin: 0, fontSize: 20 }}>
          生成第 {current.index + 1} 轮排班
        </h1>
        <div style={{ fontSize: 13 }}>
          {shortDate(start)} {weekdayName(start)} ~ {shortDate(end)} {weekdayName(end)}，共 {current.days} 天
        </div>
        <div className="menu-note" style={{ fontSize: 12, lineHeight: 1.8 }}>
          按“班不动、人滚动”生成：每个级别里，排班表每一行的班次规律不变，人往下挪一行，最后一个人挪到第一行。
          {locked.length > 0 && <>锁行 / 长假的人留在原来那一行：{locked.map((p) => p.name).join('、')}。</>}
          调休、补休这些个人的休假不跟着行走，新一轮里会变成空白格，按下面勾选的顺序再安排。
        </div>

        <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <legend className="muted" style={{ marginBottom: 6 }}>用哪张表当模板</legend>
          <label className="menu-row" style={{ fontSize: 13 }}>
            <input type="radio" name="tpl" checked={useModified} onChange={() => setUseModified(true)} />
            本轮修改后的排班（调整过的班次会带到下一轮）
          </label>
          <label className="menu-row" style={{ fontSize: 13 }}>
            <input type="radio" name="tpl" checked={!useModified} onChange={() => setUseModified(false)} />
            本轮导入时的原始排班（本轮的修改不带过去）
          </label>
        </fieldset>

        <div style={{ fontSize: 13 }}>
          {result.moves.length} 人换了行，{result.clearedLeaveCells} 个调休 / 补休 / 自定义格子会变成空白格。
        </div>
        <div style={{ maxHeight: 160, overflowY: 'auto', fontSize: 12, color: 'var(--ink-2)', lineHeight: 1.8 }} className="card">
          <div style={{ padding: '6px 10px' }}>
            {result.moves.map((m) => (
              <span key={m.personId} style={{ display: 'inline-block', marginRight: 14 }}>
                {peopleById.get(m.personId)?.name} ← {peopleById.get(m.fromRowOf)?.name}的行
              </span>
            ))}
          </div>
        </div>

        <label className="check-line">
          <input type="checkbox" checked={returnLetters} onChange={(e) => setReturnLetters(e.target.checked)} />
          先把别的级别（如级别2）上的 B、C、D 等字母班还给药师的空白格，让出空白格接其他人的调休（记成一条修改，可撤销）
        </label>
        {pendingApps.length > 0 && (
          <label className="check-line">
            <input type="checkbox" checked={processApps} onChange={(e) => setProcessApps(e.target.checked)} />
            按登记先后自动安排“下一轮调休申请表”里的 {pendingApps.length} 条申请
          </label>
        )}
        <label className="check-line">
          <input type="checkbox" checked={fillBlanks} onChange={(e) => setFillBlanks(e.target.checked)} />
          最后剩下的空白格自动填入每人可以用的假期（先法定假、后年休假），并扣减剩余假期；没有假的仍留空白
        </label>
        {fillBlanks && !data.leaveQuota && (
          <div className="menu-note" style={{ color: 'var(--warn)', background: '#fff7ed' }}>
            还没有维护过每人的初始假期，会按每人 13 天法定假、5 天年休假计算。建议先到左侧“假期”页核对。
          </div>
        )}
        <div className="menu-row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button
            className="btn primary"
            onClick={() => {
              addRound(result.round, processApps && pendingApps.length > 0, returnLetters, fillBlanks);
              onClose();
            }}
          >
            生成并切换到第 {current.index + 1} 轮
          </button>
        </div>
      </div>
    </div>
  );
}
