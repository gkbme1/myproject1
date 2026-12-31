import ExcelJS from 'exceljs';
import { formatDateTime, parseDate, roundDates, shortDate } from '../domain/dates';
import { headerCount } from '../domain/dayStats';
import { isHiddenIn } from '../domain/longLeaveDates';
import { computeBalances } from '../domain/leave';
import { buildRuleContext } from '../domain/rulesEngine';
import { cellLastRole, currentCells, describeCell, getRound, roundChanges } from '../domain/schedule';
import type { AppData, Person } from '../domain/types';
import { cellKey } from '../domain/types';

// 导出成和导入模板一样的格式（标题行、日期行、星期行、每人一行、姓名颜色区分级别），
// 导出的文件可以直接再导入。另附一张“修改记录”表。

// 和导入时的颜色对应一致：黑色技术员、红色高级技术员、紫色第三方、药师黑色
const NAME_COLORS: Record<string, string> = { L1: 'FF000000', L2: 'FFFF0000', L3: 'FFA0327A', L4: 'FF000000' };

// 改过的格子底色（比界面上浅一些，打印出来字也看得清）
const FILLS = { manual: 'FFFFD8A8', requester: 'FFBFD7FF', cover: 'FFFFC9C9' };

const WEEKDAY = ['日', '一', '二', '三', '四', '五', '六'];

const thin: Partial<ExcelJS.Borders> = {
  top: { style: 'thin' },
  left: { style: 'thin' },
  bottom: { style: 'thin' },
  right: { style: 'thin' },
};

// 客户模板的样式：宋体，行高 15.75、列宽 5.5，重点班次有固定底色，调休类和字母班红字
const FONT = '宋体';
const ROW_HEIGHT = 15.75;
const COL_WIDTH = 5.5;
const RED = 'FFFF0000';
const SHIFT_FILLS: Record<string, string> = {
  '3-8': 'FF9BBB59',
  '3-4': 'FF92CDDC',
  '3-5': 'FF92CDDC',
  '3-6': 'FFFFFF00',
  '3-7': 'FFBFBFBF',
};
const solid = (argb: string): ExcelJS.FillPattern => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });

// Excel 的列宽是按默认字体的字符宽算的，存进文件要加上固定的 0.71 边距，打开时才正好显示 5.5
const width = (chars: number) => chars + 0.71;

export interface ExportOptions {
  markChanges: boolean; // 给本轮改过的格子上底色
  shiftColors?: boolean; // 按模板给 3-4~3-8 上底色，默认上
  leaveColumns?: boolean; // 右侧附“姓名 + 剩余假期”，打印考勤用
}

export function exportFileName(data: AppData): string {
  const round = getRound(data);
  const start = parseDate(round.startDate);
  return `排班表_第${round.index}轮_${start.getFullYear()}-${start.getMonth() + 1}-${start.getDate()}.xlsx`;
}

export async function buildScheduleWorkbook(data: AppData, options: ExportOptions): Promise<ArrayBuffer> {
  const round = getRound(data);
  const dates = roundDates(round.startDate, round.days);
  const cells = currentCells(data, round.id);
  const roles = cellLastRole(data, round.id);
  const shiftsById = new Map(data.shifts.map((s) => [s.id, s]));
  const peopleById = new Map(data.people.map((p) => [p.id, p]));
  const people: Person[] = (round.personIds ?? [...data.people].sort((a, b) => a.order - b.order).map((p) => p.id))
    .map((id) => peopleById.get(id))
    .filter((p): p is Person => !!p && !isHiddenIn(data, p, dates)); // 整轮都在休长假的人不出现在排班表里

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('排班表', {
    views: [{ state: 'frozen', xSplit: 1, ySplit: 3 }],
    pageSetup: { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 1, horizontalCentered: true, margins: { left: 0.3, right: 0.3, top: 0.3, bottom: 0.3, header: 0, footer: 0 } },
    properties: { defaultRowHeight: ROW_HEIGHT },
  });
  const lastCol = dates.length + 1;
  const first = parseDate(dates[0]);
  const pad = (n: number) => String(n).padStart(2, '0');
  const monthDay = (d: Date) => `${d.getMonth() + 1}.${pad(d.getDate())}`;
  const ctx = buildRuleContext(data, cells, round.id);
  const extra = options.leaveColumns ? computeBalances(data, dates[dates.length - 1]) : null;
  const totalCols = lastCol + (extra ? 3 : 0);

  ws.addRow([`PIVAS技术员排班表(编号:${first.getFullYear()}.${monthDay(first)})`]);
  ws.mergeCells(1, 1, 1, totalCols);
  ws.getCell(1, 1).font = { name: FONT, bold: true, size: 16 };

  ws.addRow(['姓名日期', ...dates.map((d) => monthDay(parseDate(d))), ...(extra ? ['姓名', '法定', '年假'] : [])]);
  ws.addRow(['', ...dates.map((d) => `${WEEKDAY[parseDate(d).getDay()]}${headerCount(ctx, d)}`)]);
  ws.mergeCells(2, 1, 3, 1);
  if (extra) for (let c = lastCol + 1; c <= totalCols; c++) ws.mergeCells(2, c, 3, c);

  for (const person of people) {
    const b = extra?.get(person.id);
    ws.addRow([
      person.name,
      ...dates.map((d) => describeCell(cells[cellKey(person.id, d)] ?? null, shiftsById)),
      ...(b ? [person.name, b.statutoryLeft + b.carriedStatutory - b.owed, b.annualLeft + b.carried - b.carriedStatutory] : []),
    ]);
  }

  ws.eachRow((row, r) => {
    row.height = r === 1 ? 24 : ROW_HEIGHT;
    if (r === 1) return;
    for (let c = 1; c <= totalCols; c++) {
      const cell = row.getCell(c);
      cell.border = thin;
      cell.font = { name: FONT, size: r <= 3 ? 9 : 10, bold: r <= 3 };
      cell.alignment = { horizontal: 'left', vertical: 'middle', shrinkToFit: true };
    }
  });
  ws.getCell(1, 1).alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getCell(2, 1).alignment = { horizontal: 'center', vertical: 'middle', shrinkToFit: true };
  ws.getCell(2, 1).border = { ...thin, diagonal: { up: false, down: true, style: 'thin' } };

  people.forEach((person, i) => {
    const row = ws.getRow(i + 4);
    const nameFont = { name: FONT, size: 11, color: { argb: NAME_COLORS[person.levelId] ?? 'FF000000' } };
    row.getCell(1).font = nameFont;
    if (extra) row.getCell(lastCol + 1).font = nameFont;
    dates.forEach((d, k) => {
      const key = cellKey(person.id, d);
      const v = cells[key] ?? null;
      const shift = v && 'shiftId' in v ? shiftsById.get(v.shiftId) : undefined;
      const name = (shift?.name ?? '').replace(/\s+/g, '');
      const cell = row.getCell(k + 2);
      // 模板里调休类、别的级别上的字母班（B、C、D）、3-6 是红字
      const red = shift?.category === 'leave' || name === '3-6' || (shift?.category === 'pharmacist' && person.levelId !== 'L4');
      if (red) cell.font = { name: FONT, size: 10, color: { argb: RED } };
      const role = options.markChanges ? roles[key] : undefined;
      if (role) cell.fill = solid(FILLS[role]);
      else if (options.shiftColors !== false && SHIFT_FILLS[name]) cell.fill = solid(SHIFT_FILLS[name]);
    });
  });

  ws.getColumn(1).width = width(7.5);
  for (let c = 2; c <= totalCols; c++) ws.getColumn(c).width = width(c === lastCol + 1 ? 7.5 : COL_WIDTH);
  ws.pageSetup.printArea = `A1:${ws.getColumn(totalCols).letter}${people.length + 3}`;

  // 第二张表：本轮修改记录
  const log = wb.addWorksheet('修改记录');
  log.addRow(['时间', '类型', '内容', '具体变动', '备注', '操作人', '状态']);
  log.getRow(1).font = { bold: true };
  const kindName: Record<string, string> = { leave: '调休联动', manual: '手工改班', return: '还班', delete: '删除班次', custom: '自定义内容', longLeave: '长假分配', fillLeave: '填入假期', import: '导入' };
  for (const cs of roundChanges(data, round.id)) {
    const detail = cs.changes
      .map((ch) => `${peopleById.get(ch.personId)?.name} ${shortDate(ch.date)}：${describeCell(ch.from, shiftsById) || '空白'}→${describeCell(ch.to, shiftsById) || '空白'}`)
      .join('；');
    log.addRow([formatDateTime(cs.at), kindName[cs.kind] ?? cs.kind, cs.title, detail, cs.note, cs.operator, cs.undone ? '已撤销' : '']);
  }
  [16, 10, 36, 70, 20, 10, 8].forEach((w, i) => (log.getColumn(i + 1).width = w));

  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}

// Electron 里弹出“另存为”；浏览器里直接下载
export async function saveWorkbook(buffer: ArrayBuffer, fileName: string): Promise<string | null> {
  if (window.pivasApi?.saveFile) {
    return window.pivasApi.saveFile(fileName, new Uint8Array(buffer));
  }
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
  return fileName;
}
