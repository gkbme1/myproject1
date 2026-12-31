import { ApplicationsView } from './ApplicationsView';
import { ExportDialog } from './ExportDialog';
import { RequestsView } from './RequestsView';
import { useState } from 'react';
import { sortedRounds } from '../../domain/rounds';
import { NextRoundDialog } from './NextRoundDialog';
import { parseDate, roundDates } from '../../domain/dates';
import { lastAppliedIndex, redoCandidateIndex } from '../../domain/schedule';
import type { AppData } from '../../domain/types';
import { useAppStore } from '../../store/appStore';
import type { ScheduleTab } from '../../store/appStore';
import { SaveIndicator } from '../SaveIndicator';
import { HistoryView } from './HistoryView';
import { ScheduleGrid } from './ScheduleGrid';
import { useScheduleView } from './useScheduleView';

const WEEKDAY = ['日', '一', '二', '三', '四', '五', '六'];

function dateWithWeekday(date: string) {
  return `${date}（${WEEKDAY[parseDate(date).getDay()]}）`;
}

export function SchedulePage({ data }: { data: AppData }) {
  const view = useScheduleView(data);
  const tab = useAppStore((s) => s.scheduleTab);
  const setTab = useAppStore((s) => s.setScheduleTab);
  const undo = useAppStore((s) => s.undo);
  const redo = useAppStore((s) => s.redo);
  const switchRound = useAppStore((s) => s.switchRound);
  // 排班表的筛选和工具默认收起，点“排班表 ▾”再展开
  const [showTools, setShowTools] = useState(false);
  const [showViolations, setShowViolations] = useState(false);
  const [showNext, setShowNext] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const rounds = sortedRounds(data);
  const roundPos = rounds.findIndex((r) => r.id === view.round.id);

  const dates = roundDates(view.round.startDate, view.round.days);
  const canUndo = lastAppliedIndex(view.changes) >= 0;
  const canRedo = redoCandidateIndex(view.changes) >= 0;

  const tabButton = (id: ScheduleTab, label: string, count?: number) => (
    <button className={'tab' + (tab === id ? ' on' : '')} onClick={() => setTab(id)} aria-current={tab === id ? 'page' : undefined}>
      {label}
      {count !== undefined && <span className="count">{count}</span>}
    </button>
  );

  return (
    <>
      <header className="page-header compact">
        <div className="menu-row" style={{ gap: 4, flexWrap: 'nowrap', flexShrink: 0 }}>
          <button className="btn icon" aria-label="上一轮" disabled={roundPos <= 0} title="上一轮" onClick={() => switchRound(rounds[roundPos - 1].id)}>
            ‹
          </button>
          <span style={{ fontWeight: 600 }} title={`${dateWithWeekday(dates[0])} ~ ${dateWithWeekday(dates[dates.length - 1])}`}>
            第 {view.round.index} 轮 · {dates[0]} ~ {dates[dates.length - 1].slice(5)}
          </span>
          <button
            className="btn icon"
            aria-label="下一轮"
            title={roundPos < rounds.length - 1 ? '下一轮' : '生成下一轮'}
            onClick={() => (roundPos < rounds.length - 1 ? switchRound(rounds[roundPos + 1].id) : setShowNext(true))}
          >
            ›
          </button>
          {roundPos === rounds.length - 1 && (
            <button className="btn" style={{ height: 28 }} onClick={() => setShowNext(true)}>
              生成下一轮
            </button>
          )}
          {roundPos < rounds.length - 1 && <span className="badge warn">不是最新一轮</span>}
        </div>
        <nav className="header-tabs" aria-label="排班页面">
          <button
            className={'tab' + (tab === 'grid' ? ' on' : '')}
            onClick={() => (tab === 'grid' ? setShowTools(!showTools) : setTab('grid'))}
            aria-current={tab === 'grid' ? 'page' : undefined}
            aria-expanded={tab === 'grid' && showTools}
            title={tab === 'grid' ? '点开筛选、底色、批量删除等工具' : undefined}
          >
            排班表 {tab === 'grid' && (showTools ? '▴' : '▾')}
          </button>
          <button
            className="tab"
            aria-pressed={tab === 'grid' && showViolations}
            style={{ gap: 4, ...(tab === 'grid' && showViolations ? { background: '#ffedd5', padding: '0 8px' } : {}) }}
            title="点开看具体是哪些人、哪几天，点一条可以定位到格子"
            onClick={() => {
              setShowViolations(tab === 'grid' ? !showViolations : true);
              if (tab !== 'grid') setTab('grid');
            }}
          >
            违规<b style={{ color: view.hardCount > 0 ? 'var(--danger)' : '#15803d' }}>{view.hardCount}</b>· 提示<b style={{ color: '#b45309' }}>{view.softCount}</b>
          </button>
          {tabButton('history', '修改历史', view.changes.length)}
          {tabButton('requests', '本轮调休记录')}
          {tabButton('applications', '下一轮调休申请', (data.leaveApplications ?? []).filter((a) => a.status === 'pending').length || undefined)}
        </nav>
        <div className="spacer" />
        <SaveIndicator />
        <button className="btn" onClick={undo} disabled={!canUndo}>
          撤销
        </button>
        <button className="btn" onClick={redo} disabled={!canRedo}>
          重做
        </button>
        <button className="btn" onClick={() => setShowExport(true)}>
          导出 Excel
        </button>
      </header>

      {showNext && <NextRoundDialog data={data} onClose={() => setShowNext(false)} />}
      {showExport && <ExportDialog data={data} onClose={() => setShowExport(false)} />}
      {tab === 'grid' && <ScheduleGrid key={view.round.id} data={data} view={view} showTools={showTools} showViolations={showViolations} onCloseViolations={() => setShowViolations(false)} />}
      {tab !== 'grid' && (
        <div className="page-body">
          {tab === 'history' && <HistoryView data={data} view={view} />}
          {tab === 'requests' && <RequestsView view={view} />}
          {tab === 'applications' && <ApplicationsView data={data} />}
        </div>
      )}
    </>
  );
}
