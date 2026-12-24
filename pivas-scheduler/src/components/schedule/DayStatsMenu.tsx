import type { DayStats } from '../../domain/dayStats';
import { shortDate, weekdayName } from '../../domain/dates';
import type { MenuPlacement } from './CellMenu';

const WIDTH = 380;

// 日期下拉：当天上班总人数，2 / 3 / 4 / 字母班各有哪些班次、几个人，哪些班漏了
export function DayStatsMenu({ date, stats, placement }: { date: string; stats: DayStats; placement: MenuPlacement }) {
  const left = Math.max(8, Math.min(placement.left, window.innerWidth - WIDTH - 8));
  const top = placement.bottom + 4;
  return (
    <section className="cell-menu" role="dialog" aria-label={`${shortDate(date)} 班次统计`} style={{ top, left, width: WIDTH, maxHeight: `calc(100vh - ${top + 8}px)` }}>
      <div className="menu-title">
        {shortDate(date)} {weekdayName(date)} · 上班 {stats.total} 人
      </div>
      {stats.missing.length > 0 ? (
        <div className="menu-note" style={{ color: 'var(--danger)', background: '#fdecec', fontSize: 12 }}>
          漏排 {stats.missing.length} 个班：{stats.missing.join('、')}
        </div>
      ) : (
        <div className="menu-note" style={{ color: 'var(--ok)', background: 'var(--ok-bg)', fontSize: 12 }}>没有漏排的班次</div>
      )}
      {stats.wrongCount.length > 0 && (
        <div className="menu-note" style={{ color: 'var(--warn)', background: '#fff7ed', fontSize: 12 }}>人数不对：{stats.wrongCount.join('；')}</div>
      )}
      {stats.groups
        .filter((g) => g.shifts.length + g.missing.length > 0)
        .map((g) => (
          <div key={g.key}>
            <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 4 }}>
              {g.label}：{g.count} 人，{g.shifts.length} 种班次
            </div>
            <div className="menu-row">
              {g.shifts.map((s) => (
                <span key={s.name} className="history-value" title={s.people.join('、')}>
                  <b>{s.name}</b> {s.people.length > 1 ? `×${s.people.length} ` : ''}
                  {s.people.length <= 2 ? s.people.join('、') : ''}
                </span>
              ))}
              {g.missing.map((name) => (
                <span key={name} className="history-value" style={{ borderStyle: 'dashed', borderColor: 'var(--danger)', color: 'var(--danger)' }}>
                  {name} 没人
                </span>
              ))}
            </div>
          </div>
        ))}
      {stats.custom.length > 0 && <div className="menu-note">手填内容（不计入上班人数）：{stats.custom.map((c) => `${c.name}（${c.people.join('、')}）`).join('；')}</div>}
      {stats.blank.length > 0 && <div className="menu-note">空白格：{stats.blank.join('、')}</div>}
    </section>
  );
}
