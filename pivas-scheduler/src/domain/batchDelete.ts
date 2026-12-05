import type { CellValue, ShiftType } from './types';

// 批量删除：哪些格子算要删的
export type BatchKind = 'leave' | 'customText' | 'customShift' | 'all';

export const BATCH_KIND_LABELS: Record<BatchKind, string> = {
  leave: '调休、补休、补国庆等调休类',
  customText: '手填的自定义内容（如 机动、跟T、外出培训）',
  customShift: '自定义班次（班次页标“自定义”的，如 Z破、QA）',
  all: '所选范围内的所有班次（整片清空，休也会删掉）',
};

export function matchesKind(value: CellValue, shift: ShiftType | null, kinds: Set<BatchKind>): boolean {
  if (value === null) return false;
  if (kinds.has('all')) return true;
  if ('custom' in value) return kinds.has('customText');
  if (!shift) return false;
  if (shift.category === 'leave') return kinds.has('leave');
  return kinds.has('customShift') && !shift.builtIn;
}

