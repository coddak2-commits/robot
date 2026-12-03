// [v1.1.343] 터치 보정값 장비별 저장 (사용자 요청 2026-12-03)
// - 터치센싱이 끝나면 '마지막 터치 보정값' 한 칸을 코어 DB(app_state, key=touch_offset_last)에 저장한다.
// - 새 터치센싱을 시작하면 지운다.
// - 화면을 새로 열었을 때 같은 작업이면 확인창으로 되살린다(useTouchOffsetRestore).
// - 그 보정값으로 셀을 끝까지 용접하면 completed 로 표시한다. 이후 처음부터 '용접 시작'은 확인창(useWeldingOperations).
import { Axios as api } from './http';
import { createLogger } from './index';

const log = createLogger('touchOffsetStore');
const STATE_URL = '/teaching/app-state/touch_offset_last';

export interface SavedTouchOffsets {
  job_id: number | null;
  job_name: string | null;
  measured_at: string;
  offsets: Record<string, { dx: number; dy: number; dz: number }>;
  completed: boolean;
}

let cache: SavedTouchOffsets | null = null;
let completedFlag = false;

export const isTouchOffsetsCompleted = (): boolean => completedFlag;

// 되살리기 후 화면 메모리 상태를 저장값과 맞춘다.
export const adoptSavedTouchOffsets = (saved: SavedTouchOffsets): void => {
  cache = saved;
  completedFlag = !!saved.completed;
};

export async function loadSavedTouchOffsets(): Promise<SavedTouchOffsets | null> {
  try {
    const res = await api.get(STATE_URL);
    const v = res.data?.data?.value;
    if (v && typeof v === 'object' && v.offsets && typeof v.offsets === 'object') {
      return v as SavedTouchOffsets;
    }
  } catch (e) {
    log.warn('load.failed', '저장된 터치 보정값 읽기 실패', { error: String(e) });
  }
  return null;
}

export async function clearSavedTouchOffsets(): Promise<void> {
  cache = null;
  completedFlag = false;
  try {
    await api.delete(STATE_URL);
    log.info('clear', '저장된 터치 보정값 지움 (새 터치센싱 시작)');
  } catch (e) {
    log.warn('clear.failed', '저장된 터치 보정값 지우기 실패', { error: String(e) });
  }
}

export async function saveTouchOffsets(
  jobId: number | null | undefined,
  jobName: string | null | undefined,
  results: { pointId: string; dx: number; dy: number; dz: number }[],
): Promise<void> {
  const offsets: SavedTouchOffsets['offsets'] = {};
  results.forEach(r => {
    offsets[r.pointId] = { dx: r.dx, dy: r.dy, dz: r.dz };
  });
  const value: SavedTouchOffsets = {
    job_id: jobId ?? null,
    job_name: jobName ?? null,
    measured_at: new Date().toISOString(),
    offsets,
    completed: false,
  };
  cache = value;
  completedFlag = false;
  try {
    await api.put(STATE_URL, value);
    log.info('save', `터치 보정값 저장 (${results.length}개, 작업 ${jobName ?? jobId ?? '-'})`);
  } catch (e) {
    log.warn('save.failed', '터치 보정값 저장 실패', { error: String(e) });
  }
}

export async function markTouchOffsetsCompleted(): Promise<void> {
  completedFlag = true;
  if (!cache) return;
  cache = { ...cache, completed: true };
  try {
    await api.put(STATE_URL, cache);
    log.info('completed', '터치 보정값 사용 완료 표시 (셀 끝까지 용접)');
  } catch (e) {
    log.warn('completed.failed', '사용 완료 표시 저장 실패', { error: String(e) });
  }
}
