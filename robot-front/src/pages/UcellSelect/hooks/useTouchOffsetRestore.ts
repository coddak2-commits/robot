// [v1.1.343] 화면을 새로 열었을 때(새로고침·재시작·화면 이동) 저장된 터치 보정값을 확인창으로 되살린다.
// 같은 작업일 때만. 이미 보정값이 있으면 묻지 않는다. 작업마다 한 번만 묻는다.
import { useEffect, useRef } from 'react';
import { TeachingPoint } from '..';
import { createLogger } from '../../../lib';
import { loadSavedTouchOffsets, adoptSavedTouchOffsets, markTouchOffsetsDeclined } from '../../../lib/touchOffsetStore';

const log = createLogger('useTouchOffsetRestore');

const formatTime = (iso: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

export function useTouchOffsetRestore(
  currentJobId: number | null | undefined,
  teachingPoints: TeachingPoint[],
  updatePointTouchOffset: (pointId: string, offset: { dx: number; dy: number; dz: number }) => void,
): void {
  const askedJobRef = useRef<number | null>(null);
  const pointsRef = useRef(teachingPoints);
  pointsRef.current = teachingPoints;
  const updateRef = useRef(updatePointTouchOffset);
  updateRef.current = updatePointTouchOffset;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const pointsReady = teachingPoints.some(p => p.isSaved && p.id !== 'home');
  useEffect(() => {
    if (currentJobId == null || !pointsReady || askedJobRef.current === currentJobId) return;
    askedJobRef.current = currentJobId;
    if (pointsRef.current.some(p => p.touchOffset)) return;
    (async () => {
      const saved = await loadSavedTouchOffsets();
      if (!mountedRef.current || !saved || saved.job_id !== currentJobId || saved.declined) return;
      const points = pointsRef.current;
      if (points.some(p => p.touchOffset)) return;
      const entries = Object.entries(saved.offsets).filter(([id]) => points.some(p => p.id === id && p.isSaved));
      if (entries.length === 0) return;
      const ok = window.confirm(
        `저장된 터치 보정값을 쓸까요?\n` +
          `작업: ${saved.job_name ?? currentJobId}\n` +
          `측정: ${formatTime(saved.measured_at)} (${entries.length}개 포인트)` +
          (saved.completed ? '\n이 보정값으로 이미 끝까지 용접했습니다.' : '') +
          `\n\n새 블록이면 '취소'를 누르고 터치센싱을 하세요.`,
      );
      if (!ok) {
        log.info('restore.declined', '저장된 터치 보정값 사용 안 함', { jobId: currentJobId });
        void markTouchOffsetsDeclined(saved);
        return;
      }
      entries.forEach(([id, o]) => updateRef.current(id, o));
      adoptSavedTouchOffsets(saved);
      log.info('restore.applied', `저장된 터치 보정값 사용 (${entries.length}개)`, {
        jobId: currentJobId,
        measuredAt: saved.measured_at,
        completed: saved.completed,
      });
    })();
  }, [currentJobId, pointsReady]);
}
