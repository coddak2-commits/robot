import { TeachingPoint, WeaveParams, PartWeldEnabled, SecondPassSettings } from '..';
import { RealtimeRobotStatus, emergencyStop } from '../../../lib';
import { createLogger } from '../../../lib';
import { autoCaptureBeforeWeld, collectPointGaps } from '../../../lib/cameraApi';
import { useCallback, useRef, useState } from 'react';
import { getBlockPointIds, getPartConditionPointIds, getPartConditionPointId, findPartsWithoutTouch, touchRequiredMessage } from '..';
import { TouchSensingOptions, TouchSensingResult, WeldingStartOptions, WeldingResult, ClosestCenterlineResult, UseWeldingOperationsReturn } from './weldingCore';

const log_useWeldingHandlers = createLogger('WeldingHandlers');
interface UseWeldingHandlersProps {
  teachingPoints: TeachingPoint[];
  teachingRobotState: RealtimeRobotStatus | null;
  simulationMode: boolean;
  dryRunMode: boolean;
  manualMoveSpeed: number;
  autoTouchSensing: boolean;
  partWeldEnabled: PartWeldEnabled;
  // [v1.1.285] 수평 2패스 체크
  twoPassHorizontal?: boolean;
  twoPassSettings?: SecondPassSettings;
  currentJobId: number | null;
  jobList: Array<{ id: number; name: string }>;
  showAlert: (
    message: string,
    options?: { type?: 'error' | 'warning' | 'info' | 'success'; title?: string },
  ) => void;
  startWelding: (
    teachingPoints: TeachingPoint[],
    robotState: RealtimeRobotStatus | null,
    simulationMode: boolean,
    jobId?: number,
    jobName?: string,
    options?: WeldingStartOptions,
  ) => Promise<WeldingResult | null>;
  stopWelding: () => Promise<void>;
  startTouchSensing: (
    teachingPoints: TeachingPoint[],
    robotState: RealtimeRobotStatus | null,
    options?: TouchSensingOptions,
  ) => Promise<TouchSensingResult[]>;
  stopTouchSensing: () => Promise<void>;
  clearAllTouchOffsets: () => void;
  updatePointTouchOffset: (
    pointId: string,
    offset: { dx: number; dy: number; dz: number } | null,
  ) => void;
  updatePointSpeed: (pointId: string, speed: number, velMode?: 0 | 1) => void;
  updatePointWeldParams: (pointId: string, voltage: number | null, current: number | null) => void;
  updatePointGap: (pointId: string, gap: number) => void;
  updatePointWeaveParams: (pointId: string, params: Partial<WeaveParams>) => void;
  updatePointWeavingType: (pointId: string, type: string | null) => void;
  startTracking: (isWelding: boolean) => void;
  stopTracking: () => void;
  clearTrackingPath: () => void;
  wsClearPathHistory: () => void;
}
export function useWeldingHandlers({
  teachingPoints,
  teachingRobotState,
  simulationMode,
  dryRunMode,
  manualMoveSpeed,
  autoTouchSensing,
  partWeldEnabled,
  twoPassHorizontal = false,
  twoPassSettings,
  currentJobId,
  jobList,
  showAlert,
  startWelding,
  stopWelding,
  startTouchSensing,
  stopTouchSensing,
  clearAllTouchOffsets,
  updatePointTouchOffset,
  updatePointSpeed,
  updatePointWeldParams,
  updatePointGap,
  updatePointWeaveParams,
  updatePointWeavingType,
  startTracking,
  stopTracking,
  clearTrackingPath,
  wsClearPathHistory,
}: UseWeldingHandlersProps) {
  // [v1.1.373] 용접 시작 버튼 두 번 눌림 막기 (펜던트 1.1.372 와 같은 방식). 카메라 촬영 동안은
  // isWelding 이 아직 false 라 버튼이 살아 있었다. 누르는 즉시 잠그고, 용접이 끝나거나 실패하면 푼다.
  const startingRef = useRef(false);
  const [isStartingWelding, setIsStartingWelding] = useState(false);
  const runStartWelding = useCallback(async () => {
    const isActualWelding = !(simulationMode || dryRunMode);
    // [v1.1.307] 자동 터치센싱을 안 쓰는 실제 용접은 터치 보정이 있어야 시작한다.
    if (isActualWelding && !autoTouchSensing) {
      const missing = findPartsWithoutTouch(teachingPoints, partWeldEnabled);
      if (missing.length > 0) {
        showAlert(touchRequiredMessage(missing), { type: 'warning', title: '터치센싱 필요' });
        return;
      }
    }
    // [v1.1.283] 실제 용접 시작 직전(로봇이 홈, 터치센싱 전) 카메라 자동 촬영.
    // 카메라가 연결돼 있을 때만, 실패해도 용접은 그대로 진행
    if (isActualWelding) {
      try {
        await autoCaptureBeforeWeld({
          job_id: currentJobId,
          job_name: jobList.find(job => job.id === currentJobId)?.name ?? null,
          part_gaps: collectPointGaps(teachingPoints),
        });
      } catch {
        // 무시
      }
    }
    if (autoTouchSensing && isActualWelding) {
      log_useWeldingHandlers.info('welding.autoTouch.start', '용접 전 자동 터치센싱 시작');
      clearAllTouchOffsets();
      clearTrackingPath();
      startTracking(false);
      try {
        const touchResult = await startTouchSensing(teachingPoints, teachingRobotState, {
          touchBottom: false,
          depthOffset: 5,
          isDryRun: false,
          manualSpeed: manualMoveSpeed,
          partWeldEnabled,
          suppressAlerts: true,
          skipHomeReturn: true,  // 자동 용접 흐름 - 용접이 끝나면 홈으로 감
          jobId: currentJobId,
          jobName: jobList.find(job => job.id === currentJobId)?.name ?? null,
          onUpdatePoint: (pointId: string, offset: { dx: number; dy: number; dz: number }) => {
            updatePointTouchOffset(pointId, offset);
          },
        });
        const savedPointsForTouch = teachingPoints.filter(pt => pt.isSaved && pt.id !== 'home');
        if (!touchResult || touchResult.length < savedPointsForTouch.length) {
          showAlert('터치센싱이 완료되지 않아 용접을 중단합니다.', { type: 'warning' });
          stopTracking();
          return;
        }
        log_useWeldingHandlers.info('welding.autoTouch.done', '자동 터치센싱 완료, 용접 진행');
      } catch (error) {
        showAlert(`터치센싱 실패: ${error instanceof Error ? error.message : '알 수 없는 오류'}`, {
          type: 'error',
        });
        stopTracking();
        return;
      }
      stopTracking();
    }
    clearTrackingPath();
    startTracking(isActualWelding);
    const currentJob = jobList.find(job => job.id === currentJobId);
    try {
      await startWelding(
        teachingPoints,
        teachingRobotState,
        simulationMode || dryRunMode,
        currentJobId ?? undefined,
        currentJob?.name,
        { isDryRun: dryRunMode, partWeldEnabled, twoPassHorizontal, twoPassSettings },
      );
    } finally {
      stopTracking();
    }
  }, [
    teachingPoints,
    teachingRobotState,
    simulationMode,
    dryRunMode,
    manualMoveSpeed,
    autoTouchSensing,
    partWeldEnabled,
    twoPassHorizontal,
    twoPassSettings,
    currentJobId,
    jobList,
    showAlert,
    startWelding,
    startTouchSensing,
    clearAllTouchOffsets,
    updatePointTouchOffset,
    startTracking,
    stopTracking,
    clearTrackingPath,
  ]);
  const handleStartWelding = useCallback(async () => {
    if (startingRef.current) return;
    startingRef.current = true;
    setIsStartingWelding(true);
    try {
      await runStartWelding();
    } finally {
      startingRef.current = false;
      setIsStartingWelding(false);
    }
  }, [runStartWelding]);
  const handleContinueWelding = useCallback(async () => {
    if (!teachingRobotState?.tcp || teachingRobotState.tcp.length < 3) {
      showAlert('로봇 TCP 위치를 가져올 수 없습니다.', { type: 'error' });
      return;
    }
    const isActualWelding = !(simulationMode || dryRunMode);
    // [v1.1.307] 용접 계속도 터치 보정이 있어야 한다 (화면을 나갔다 오면 보정값이 없다).
    if (isActualWelding) {
      const missing = findPartsWithoutTouch(teachingPoints, partWeldEnabled);
      if (missing.length > 0) {
        showAlert(touchRequiredMessage(missing), { type: 'warning', title: '터치센싱 필요' });
        return;
      }
    }
    startTracking(isActualWelding);
    const currentJob = jobList.find(job => job.id === currentJobId);
    try {
      await startWelding(
        teachingPoints,
        teachingRobotState,
        simulationMode || dryRunMode,
        currentJobId ?? undefined,
        currentJob?.name,
        {
          startFromClosest: true,
          currentTcp: teachingRobotState.tcp,
          manualMoveSpeed,
          isDryRun: dryRunMode,
          partWeldEnabled,
          twoPassHorizontal,
          twoPassSettings,
        },
      );
    } finally {
      stopTracking();
    }
  }, [
    teachingPoints,
    teachingRobotState,
    simulationMode,
    dryRunMode,
    manualMoveSpeed,
    currentJobId,
    jobList,
    partWeldEnabled,
    twoPassHorizontal,
    twoPassSettings,
    showAlert,
    startWelding,
    startTracking,
    stopTracking,
  ]);
  const handleStartTouchSensing = useCallback(async () => {
    if (!dryRunMode) clearAllTouchOffsets();
    if (dryRunMode) {
      clearTrackingPath();
      wsClearPathHistory();
    } else {
      clearTrackingPath();
      startTracking(false);
    }
    try {
      await startTouchSensing(teachingPoints, teachingRobotState, {
        touchBottom: false,
        depthOffset: 5,
        isDryRun: dryRunMode,
        manualSpeed: manualMoveSpeed,
        partWeldEnabled,
        jobId: currentJobId,
        jobName: jobList.find(job => job.id === currentJobId)?.name ?? null,
        onUpdatePoint: (pointId: string, offset: { dx: number; dy: number; dz: number }) => {
          updatePointTouchOffset(pointId, offset);
        },
      });
    } finally {
      if (!dryRunMode) {
        stopTracking();
      }
    }
  }, [
    teachingPoints,
    teachingRobotState,
    dryRunMode,
    manualMoveSpeed,
    partWeldEnabled,
    currentJobId,
    jobList,
    clearAllTouchOffsets,
    updatePointTouchOffset,
    startTouchSensing,
    startTracking,
    stopTracking,
    clearTrackingPath,
    wsClearPathHistory,
  ]);
  const handleGlobalEmergencyStop = useCallback(async () => {
    log_useWeldingHandlers.warn('emergency.globalStop', 'Global emergency stop');
    try {
      stopTracking();
      await emergencyStop().catch(() => {});
      await Promise.all([stopTouchSensing().catch(() => {}), stopWelding().catch(() => {})]);
      showAlert('비상 정지 완료', { type: 'warning' });
    } catch (error) {
      log_useWeldingHandlers.error('emergency.globalStop.error', '비상 정지 중 오류', { error });
    }
  }, [showAlert, stopTouchSensing, stopWelding, stopTracking]);
  const applyParamsToAllPoints = useCallback(
    (sourcePointId: string) => {
      const sourcePoint = teachingPoints.find(pt => pt.id === sourcePointId);
      if (!sourcePoint) return;
      teachingPoints.forEach(pt => {
        if (pt.id !== 'home' && pt.id !== sourcePointId) {
          updatePointSpeed(pt.id, sourcePoint.moveSpeed, sourcePoint.velMode);
          updatePointWeldParams(pt.id, sourcePoint.weldVoltage, sourcePoint.weldCurrent);
          updatePointWeavingType(pt.id, sourcePoint.weavingType);
          updatePointWeaveParams(pt.id, sourcePoint.weaveParams);
          updatePointGap(pt.id, sourcePoint.gap);
        }
      });
      showAlert('모든 용접 포인트에 파라미터가 적용되었습니다.', { type: 'success' });
    },
    [
      teachingPoints,
      showAlert,
      updatePointSpeed,
      updatePointWeldParams,
      updatePointWeavingType,
      updatePointWeaveParams,
      updatePointGap,
    ],
  );
  const applyParamsToBlock = useCallback(
    (sourcePointId: string) => {
      const sourcePoint = teachingPoints.find(pt => pt.id === sourcePointId);
      if (!sourcePoint) return;
      const blockPointIds = getBlockPointIds(sourcePointId);
      if (blockPointIds.length === 0) return;
      // [v1.1.228] 이어지는 자리의 포인트는 두 파트에 함께 들어간다(모서리 파트의
      // 끝점 P3/P9 가 수직 파트의 시작점이다). 파트의 용접 조건은 그 파트 첫
      // 포인트에서 읽히므로, 다른 파트의 시작점을 덮으면 그 파트 전체가 엉뚱한
      // 조건으로 돈다. 예: P4 에서 모서리 블록을 적용하면 P3 도 모서리 조건이 되어
      // 수직 파트가 모서리 조건으로 돌아버린다. 그 자리는 건너뛴다.
      // 자기 블록의 시작점은 당연히 적용 대상이다.
      // [v1.1.237] 기준을 '파트 시작점'에서 '조건 포인트'로 바꾼다. 모서리 블록이
      // [P3,P4] 가 되면서 시작점 P3 가 수직의 조건 포인트가 됐다. P4 에서 적용하면
      // P3 는 건너뛰고 P4 에만 들어간다.
      const conditionIds = getPartConditionPointIds();
      const ownConditionId = getPartConditionPointId(blockPointIds);
      const skipped: string[] = [];
      blockPointIds.forEach(pid => {
        if (pid !== sourcePointId && pid !== ownConditionId && conditionIds.has(pid)) {
          skipped.push(pid.toUpperCase());
          return;
        }
        if (pid !== sourcePointId) {
          updatePointSpeed(pid, sourcePoint.moveSpeed, sourcePoint.velMode);
          updatePointWeldParams(pid, sourcePoint.weldVoltage, sourcePoint.weldCurrent);
          updatePointWeavingType(pid, sourcePoint.weavingType);
          updatePointWeaveParams(pid, sourcePoint.weaveParams);
          updatePointGap(pid, sourcePoint.gap);
        }
      });
      // [v1.1.231] 건너뛴 포인트는 알림에 적지 않는다. 작업자에게는 "어디에
      // 들어갔는지"만 필요하고, "저 포인트는 다른 파트의 시작점이라 뺐다"는
      // 내부 사정이다. 적용된 포인트만 적는다.
      // [v1.1.234] 블록 이름도 뺀다. 모서리 블록([P3,P4] / [P9,P10])은 P3/P9 가
      // 수직 파트의 시작점이라 늘 빠지므로, 적용 결과가 포인트 하나인데 앞에
      // 블록 이름이 붙어 "모서리 좌 (P4)에 파라미터가 적용되었습니다" 가 됐다.
      // 포인트 번호만 남긴다.
      const applied = blockPointIds
        .filter(id => !skipped.includes(id.toUpperCase()))
        .map(id => id.toUpperCase())
        .join(', ');
      showAlert(`${applied} 저장되었습니다.`, { type: 'success' });
    },
    [
      teachingPoints,
      showAlert,
      updatePointSpeed,
      updatePointWeldParams,
      updatePointWeavingType,
      updatePointWeaveParams,
      updatePointGap,
    ],
  );
  const handleStartWeldingTest = useCallback(async () => {
    clearTrackingPath();
    startTracking(false);
    const currentJob = jobList.find(job => job.id === currentJobId);
    try {
      await startWelding(
        teachingPoints,
        teachingRobotState,
        false,
        currentJobId ?? undefined,
        currentJob?.name,
        { isDryRun: true, partWeldEnabled, isWeldingTest: true },
      );
    } finally {
      stopTracking();
    }
  }, [
    teachingPoints,
    teachingRobotState,
    partWeldEnabled,
    currentJobId,
    jobList,
    startWelding,
    startTracking,
    stopTracking,
    clearTrackingPath,
  ]);
  return {
    isStartingWelding,
    handleStartWelding,
    handleStartWeldingTest,
    handleContinueWelding,
    handleStartTouchSensing,
    handleGlobalEmergencyStop,
    applyParamsToAllPoints,
    applyParamsToBlock,
  };
}
export type UseWeldingHandlersReturn = ReturnType<typeof useWeldingHandlers>;
export type {
  TouchSensingResult,
  TouchSensingOptions,
  ClosestCenterlineResult,
  WeldingStartOptions,
  WeldingResult,
  UseWeldingOperationsReturn,
};
