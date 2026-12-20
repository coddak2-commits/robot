import { TeachingPoint, PartWeldEnabled } from '..';
import { RealtimeRobotStatus, stopRobotSDK, emergencyStop, endArc, endWeave, arcOff, arcTraceControl } from '../../../lib';
import { createLogger } from '../../../lib';
import { useCallback, useRef, useState } from 'react';
import { useAlert } from '../../../contexts';
import { clearSavedTouchOffsets, saveTouchOffsets, isTouchOffsetsCompleted, markTouchOffsetsCompleted } from '../../../lib/touchOffsetStore';
import { TouchSensingOptions, TouchSensingResult, WeldingStartOptions, WeldingResult, ClosestCenterlineResult, UseWeldingOperationsReturn, findClosestCenterlinePoint as findClosestCenterlinePointFn, executeTouchSensing, TouchSensingContext, executeArcTest, ArcTestContext, executeWelding, WeldingExecutionContext } from './weldingCore';

const log_useWeldingOperations = createLogger('useWeldingOperations');
export function useWeldingOperations(): UseWeldingOperationsReturn {
  const [isArcTesting, setIsArcTesting] = useState(false);
  const [isWelding, setIsWelding] = useState(false);
  const [arcActive, setArcActive] = useState(false);
  const [isTouchSensing, setIsTouchSensing] = useState(false);
  const [currentPointIndex, setCurrentPointIndex] = useState(-1);
  // [v1.1.371] 용접 중 진행 포인트 id·실행 순서 개수 (화면 하이라이트·진행률)
  const [currentPointId, setCurrentPointId] = useState<string | null>(null);
  const [currentPointTotal, setCurrentPointTotal] = useState(0);
  const setCurrentPointInfo = useCallback((id: string | null, total: number) => {
    setCurrentPointId(id);
    setCurrentPointTotal(total);
  }, []);
  const [simulationMode, setSimulationMode] = useState(false);
  const [dryRunMode, setDryRunMode] = useState(false);
  const [lastWeldingResult, setLastWeldingResult] = useState<WeldingResult | null>(null);
  const stopRef = useRef(false);
  const { show: showAlert } = useAlert();
  const startTouchSensing = useCallback(async (
    teachingPoints: TeachingPoint[],
    robotState: RealtimeRobotStatus | null,
    options?: TouchSensingOptions
  ): Promise<TouchSensingResult[]> => {
    if (isArcTesting || isWelding || isTouchSensing) return [];
    setIsTouchSensing(true);
    stopRef.current = false;
    const context: TouchSensingContext = {
      stopRef,
      setCurrentPointIndex,
      showAlert,
    };
    // [v1.1.343] 실제 터치센싱이면 저장된 이전 보정값을 지우고, 끝나면 이번 결과를 저장한다.
    const saveOffsets = !options?.isDryRun;
    // [v1.1.347] 지우기 응답을 기다리지 않고 바로 출발한다(12-04 펜던트에서 응답 대기로 출발이 5~8초 늦음).
    // 저장 전에만 지우기가 끝났는지 확인해, 늦게 도착한 지우기가 새 값을 지우지 않게 한다.
    const clearDone = saveOffsets ? clearSavedTouchOffsets() : Promise.resolve();
    try {
      const results = await executeTouchSensing(teachingPoints, robotState, options, context);
      if (saveOffsets && results.length > 0) {
        await clearDone;
        await saveTouchOffsets(options?.jobId, options?.jobName, results);
      }
      return results;
    } finally {
      setIsTouchSensing(false);
      setCurrentPointIndex(-1);
    }
  }, [isArcTesting, isWelding, isTouchSensing, showAlert]);
  const stopTouchSensing = useCallback(async () => {
    log_useWeldingOperations.warn('touchSensing.stop', '터치 센싱 긴급 정지');
    stopRef.current = true;
    try {
      await emergencyStop().catch(() => {});
      await stopRobotSDK().catch(() => {});
    } catch {  }
    setIsTouchSensing(false);
    setCurrentPointIndex(-1);
  }, []);
  const startArcTest = useCallback(async (
    teachingPoints: TeachingPoint[],
    robotState: RealtimeRobotStatus | null,
    manualSpeed: number,
    isSimulation: boolean
  ) => {
    if (isArcTesting || isWelding) return;
    setIsArcTesting(true);
    stopRef.current = false;
    setCurrentPointIndex(0);
    const context: ArcTestContext = {
      stopRef,
      setCurrentPointIndex,
      showAlert,
    };
    try {
      await executeArcTest(teachingPoints, robotState, manualSpeed, isSimulation, context);
    } catch (error) {
      const testType = isSimulation ? '포인트 테스트' : '아크 테스트';
      log_useWeldingOperations.error('arcTest.error', `${testType} 오류`, { error: String(error) });
      showAlert(`${testType} 중 오류가 발생했습니다: ${String(error)}`, { type: 'error', title: `${testType} 오류` });
      if (!isSimulation) {
        try { await endArc(); } catch {  }
      }
    } finally {
      setIsArcTesting(false);
      setCurrentPointIndex(-1);
    }
  }, [isArcTesting, isWelding, showAlert]);
  const stopArcTest = useCallback(async () => {
    log_useWeldingOperations.warn('arcTest.stop', '아크 테스트 긴급 정지');
    stopRef.current = true;
    try {
      await emergencyStop().catch(() => {});
      await Promise.all([
        stopRobotSDK().catch(() => {}),
        endArc().catch(() => {}),
        endWeave().catch(() => {})
      ]);
    } catch {  }
    setIsArcTesting(false);
    setCurrentPointIndex(-1);
  }, []);
  const findClosestCenterlinePoint = useCallback((
    teachingPoints: TeachingPoint[],
    currentTcp: number[],
    partWeldEnabled?: PartWeldEnabled
  ): ClosestCenterlineResult | null => {
    return findClosestCenterlinePointFn(teachingPoints, currentTcp, partWeldEnabled);
  }, []);
  const startWelding = useCallback(async (
    teachingPoints: TeachingPoint[],
    robotState: RealtimeRobotStatus | null,
    simMode: boolean,
    jobId?: number,
    jobName?: string,
    options?: WeldingStartOptions
  ): Promise<WeldingResult | null> => {
    if (isArcTesting || isWelding) return null;
    // [v1.1.343] 이 터치 보정값으로 이미 셀을 끝까지 용접했으면 처음부터 다시 시작할 때 확인.
    // 블록마다 위치가 달라 매번 터치해야 함(사용자). 같은 셀을 나눠 하는 경우를 위해 막지 않고 확인창.
    // '용접 계속'·'2패스만'·드라이런·용접 테스트는 묻지 않는다.
    const isRealFreshStart =
      !simMode && !options?.isDryRun && !options?.isWeldingTest && !options?.startFromClosest
      && !(options?.twoPassHorizontal && options?.twoPassSettings?.secondPassOnly)
      && !(options?.twoPassSettings?.vertical?.enabled && options?.twoPassSettings?.vertical?.secondPassOnly);
    if (isRealFreshStart && isTouchOffsetsCompleted()) {
      const ok = window.confirm(
        '이 터치 보정값으로 이미 끝까지 용접했습니다.\n' +
          "새 블록이면 '취소'를 누르고 터치센싱부터 하세요.\n" +
          "같은 블록을 이어서 하는 경우에만 '확인'을 누르세요.",
      );
      log_useWeldingOperations.info('welding.touchOffsetUsedConfirm', `이미 쓴 터치 보정값으로 시작 확인: ${ok ? '진행' : '취소'}`);
      if (!ok) return null;
    }
    setIsWelding(true);
    stopRef.current = false;
    const context: WeldingExecutionContext = {
      stopRef,
      setCurrentPointIndex,
      showAlert,
      setLastWeldingResult,
      setArcActive,
      setCurrentPointInfo,
    };
    try {
      const result = await executeWelding(
        teachingPoints, robotState, simMode, context, jobId, jobName, options
      );
      // [v1.1.343] 실제 용접이 끝까지 끝나면 이 터치 보정값을 '사용 완료'로 표시
      if (!simMode && !options?.isDryRun && !options?.isWeldingTest
        && result?.operationType === 'welding' && result.resultStatus === 'success') {
        await markTouchOffsetsCompleted();
      }
      return result;
    } finally {
      setIsWelding(false);
      setArcActive(false);
      setCurrentPointIndex(-1);
      setCurrentPointInfo(null, 0);
    }
  }, [isArcTesting, isWelding, showAlert, setCurrentPointInfo]);
  const stopWelding = useCallback(async () => {
    log_useWeldingOperations.warn('welding.stop', '용접 긴급 정지');
    stopRef.current = true;
    try {
      await emergencyStop().catch(() => {});
      await stopRobotSDK().catch(() => {});
      await endWeave().catch(() => {});
      await arcOff(0, 0, 1000, 200).catch(() => {});
      await arcTraceControl({ flag: 0 }).catch(() => {});
    } catch {  }
    setIsWelding(false);
    setArcActive(false);
    setCurrentPointIndex(-1);
    setCurrentPointInfo(null, 0);
  }, [setCurrentPointInfo]);
  return {
    isArcTesting,
    isWelding,
    arcActive,
    isTouchSensing,
    currentPointIndex,
    currentPointId,
    currentPointTotal,
    simulationMode,
    dryRunMode,
    lastWeldingResult,
    startArcTest,
    stopArcTest,
    startTouchSensing,
    stopTouchSensing,
    startWelding,
    stopWelding,
    setSimulationMode,
    setDryRunMode,
    findClosestCenterlinePoint,
  };
}
