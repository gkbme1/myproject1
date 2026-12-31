import { useMemo, useState } from 'react';
import { shortDate, weekdayName } from '../../domain/dates';
import { describeCell } from '../../domain/schedule';
import { BATCH_KIND_LABELS as KIND_LABELS, matchesKind } from '../../domain/batchDelete';
import type { BatchKind as Kind } from '../../domain/batchDelete';
import type { CellChange, LevelId } from '../../domain/types';
import { cellKey, levelLabel } from '../../domain/types';
import { useAppStore } from '../../store/appStore';
import type { ScheduleView } from './useScheduleView';

// 批量删除：把一段日期、某个级别里的调休 / 补休、自定义内容、自定义班次（或全部班次）一键删成空白格。
// 常用于生成下一轮后清理带过来的历史班次。整次删除记成一条修改，可以撤销。

export function BatchDeleteDialog({ view, onClose }: { view: ScheduleView; onClose(): void }) {
  const commitChange = useAppStore((s) => s.commitChange);
  const [kinds, setKinds] = useState<Set<Kind>>(new Set(['leave', 'customText']));
  const [from, setFrom] = useState(view.dates[0]);
  const [to, setTo] = useState(view.dates[view.dates.length - 1]);
  const [level, setLevel] = useState<LevelId | 'all'>('all');

  const changes = useMemo(() => {
    const out: CellChange[] = [];
    for (const g of view.groups) {
      if (level !== 'all' && g.level.id !== level) continue;
      for (const p of g.people) {
        if (view.hiddenIds.has(p.id)) continue;
        for (const d of view.dates) {
          if (d < from || d > to || view.ruleCtx.onLeave.has(cellKey(p.id, d))) continue;
          const value = view.cells[cellKey(p.id, d)] ?? null;
          if (matchesKind(value, view.shiftOfCell(value), kinds)) out.push({ personId: p.id, date: d, from: value, to: null, role: 'manual' });
        }
      }
    }
    return out;
  }, [view, kinds, from, to, level]);

  // 预览：每种内容各有几个
  const summary = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of changes) {
      const t = describeCell(c.from, view.shiftsById);
      m.set(t, (m.get(t) ?? 0) + 1);
    }
    return Array.from(m.entries()).sort((a, b) => b[1] - a[1]);
  }, [changes, view.shiftsById]);

  const toggle = (k: Kind) => {
    const next = new Set(kinds);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    setKinds(next);
  };

  const confirm = () => {
    if (kinds.has('all') && !window.confirm(`确定把 ${changes.length} 个格子全部删成空白格？（可以撤销）`)) return;
    const range = from === to ? shortDate(from) : `${shortDate(from)}~${shortDate(to)}`;
    commitChange('delete', `批量删除 ${range}：${changes.length} 个格子`, changes);
    onClose();
  };

  const dateSelect = (value: string, onChange: (v: string) => void, label: string) => (
    <select className="input" value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} style={{ height: 30 }}>
      {view.dates.map((d) => (
        <option key={d} value={d}>
          {shortDate(d)} {weekdayName(d)}
        </option>
      ))}
    </select>
  );

  return (
    <div className="overlay" style={{ background: 'rgba(27, 36, 48, 0.45)' }}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="batch-delete-title" style={{ maxWidth: 600, gap: 12 }}>
        <h1 id="batch-delete-title" style={{ margin: 0, fontSize: 20 }}>
          批量删除
        </h1>
        <div className="menu-note" style={{ fontSize: 12 }}>删除后这些格子变成空白格（万能格），可以接任何班。整次删除记成一条修改，可以撤销。</div>
        <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <legend className="muted" style={{ marginBottom: 6 }}>删除哪些内容</legend>
          {(Object.keys(KIND_LABELS) as Kind[]).map((k) => (
            <label key={k} className="menu-row" style={{ fontSize: 13, color: k === 'all' && kinds.has(k) ? 'var(--danger)' : undefined }}>
              <input type="checkbox" checked={kinds.has(k)} onChange={() => toggle(k)} />
              {KIND_LABELS[k]}
            </label>
          ))}
        </fieldset>
        <div className="menu-row" style={{ fontSize: 13 }}>
          范围：{dateSelect(from, (v) => (setFrom(v), v > to && setTo(v)), '开始日期')} 到 {dateSelect(to, (v) => (setTo(v), v < from && setFrom(v)), '结束日期')}
          <select className="input" value={level} onChange={(e) => setLevel(e.target.value)} aria-label="级别" style={{ height: 30 }}>
            <option value="all">全部级别</option>
            {view.groups.map((g) => (
              <option key={g.level.id} value={g.level.id}>
                {levelLabel(g.level)}
              </option>
            ))}
          </select>
        </div>
        <div style={{ fontSize: 13 }}>
          将删除 <b>{changes.length}</b> 个格子
          {summary.length > 0 && <span className="muted">：{summary.slice(0, 12).map(([t, n]) => `${t} ${n}`).join('、')}{summary.length > 12 ? '…' : ''}</span>}
        </div>
        <div className="menu-row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" style={{ background: 'var(--danger)', borderColor: 'var(--danger)' }} disabled={changes.length === 0} onClick={confirm}>
            删除 {changes.length} 个格子
          </button>
        </div>
      </div>
    </div>
  );
}
