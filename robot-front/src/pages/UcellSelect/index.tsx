import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { MapPin } from 'lucide-react';
import { useTeachingPoints, useRobotControl, useJobManagement, useWeldingOperations, usePathTracking, useSchematicCalculations, usePathVisualization, useCenterlineNavigation, useWeldingHandlers, useWireControl, useCellSelectionHandlers, useAutoSavePoints, useTouchOffsetRestore } from './hooks';
import { UnifiedWorkspaceCanvas, UCellConfig, TeachingTabContent, JobListModal, LeftSidebar, SecondarySidebar, ToolbarControls } from './components/index';
import { CameraCaptureButton } from './components/CameraCaptureButton';
import { FourPointControl } from './components/FourPointControl';
import { useRobotWebSocket } from '../../hooks';
import { createLogger } from '../../lib';
import { getTeachingJobs, getRealtimeRobotStatus, getWeldingPartOrder } from '../../lib';
import { getRobotError, resetRobotError } from '../../lib/robotApi/index';
import { readLastJobId, writeLastJobId } from '../../lib/lastJob';
import { setOperationBusy, isOperationBusy, OPERATION_BUSY_MESSAGE } from '../../lib/operationBusy';
import { useAlert } from '../../contexts';
const log = createLogger('CellSelectionCore');
interface CellSelectionCoreProps {
  onNavigate?: (screen: string, data?: unknown) => void;
  selectedHeight?: number;
  selectedType?: 'normal' | 'collar_plate';
  selectedWidth?: number;
  selectedCell?: UCellData | null;
  onStateChange: (data: {
    height?: number;
    type?: 'normal' | 'collar_plate';
    width?: number;
    selectedCell?: UCellData | null;
  }) => void;
}
export function CellSelectionCore({
  selectedHeight: propSelectedHeight,
  selectedType: propSelectedType,
  selectedWidth: propSelectedWidth,
  selectedCell: propSelectedCell,
  onStateChange,
}: CellSelectionCoreProps) {
  const navigate = useNavigate();
  const { show: showAlert } = useAlert();
  const [activeTab, setActiveTab] = useState<'history' | 'teaching'>('teaching');
  const [manualMoveSpeed, setManualMoveSpeed] = useState(40);
  const [autoTouchSensing, setAutoTouchSensing] = useState(false);
  // [v1.1.285] 수평 2패스 체크
  const [twoPassHorizontal, setTwoPassHorizontal] = useState(false);
  // [v1.1.286] 2패스 수동 조건 (DB 없음)
  // [v1.1.380] 저장된 수평 1패스 위치·뒤로를 불러온다
  const [twoPassSettings, setTwoPassSettings] = useState<SecondPassSettings>(loadSecondPassSettingsInitial);
  // 갭 시스템 파라미터 조회용 작업 레벨 판두께 (18/20/22/23mm)
  const [hasRobotError, setHasRobotError] = useState(false);
  useEffect(() => {
    let alive = true;
    const check = async () => {
      try {
        const err = await getRobotError();
        if (alive) setHasRobotError(!!err?.has_error);
      } catch { if (alive) setHasRobotError(false); }
    };
    check();
    const i = setInterval(check, 5000);
    return () => { alive = false; clearInterval(i); };
  }, []);
  const [thicknessMm, setThicknessMm] = useState<number>(() => {
    const v = typeof localStorage !== 'undefined' ? localStorage.getItem('gap_thickness_mm') : null;
    return v ? Number(v) : 20;
  });
  const handleThicknessChange = (v: number) => {
    setThicknessMm(v);
    if (typeof localStorage !== 'undefined') localStorage.setItem('gap_thickness_mm', String(v));
  };
  const {
    teachingPoints,
    selectedPointId,
    setSelectedPointId,
    saveCurrentPositionToPoint,
    clearPoint,
    clearAllPoints,
    loadPointsFromJob,
    updatePointSpeed,
    updatePointWeldParams,
    updatePointGap,
    updatePointWeaveParams,
    updatePointWeavingType,
    updatePointTouchOffset,
    clearAllTouchOffsets,
    reorderPoints,
  } = useTeachingPoints();
  const {
    isRobotMoving,
    teachingRobotState,
    isTeachingPolling,
    moveToPoint,
    startTeachingPolling,
    stopTeachingPolling,
    isAtPosition,
  } = useRobotControl();
  const {
    jobList,
    currentJobId,
    isSavingJob,
    isJobListModalOpen,
    jobListPage,
    editingJobId,
    editingJobName,
    setIsJobListModalOpen,
    setJobListPage,
    setEditingJobId,
    setEditingJobName,
    fetchJobList,
    saveJob,
    savePoint,
    loadJob,
    pendingDeleteJobIds,
    requestDeleteJob,
    undoDeleteJob,
    updateJobName,
    JOBS_PER_PAGE,
  } = useJobManagement();
  // [v1.1.343] 화면을 새로 열었을 때 저장된 터치 보정값을 확인창으로 되살린다
  useTouchOffsetRestore(currentJobId, teachingPoints, updatePointTouchOffset);
  const {
    isWelding,
    isTouchSensing,
    isArcTesting,
    currentPointIndex,
    currentPointId,
    currentPointTotal,
    simulationMode,
    dryRunMode,
    startTouchSensing,
    stopTouchSensing,
    startWelding,
    stopWelding,
    setSimulationMode,
    setDryRunMode,
  } = useWeldingOperations();
  const {
    robotState: wsRobotState,
    pathHistory: wsPathHistory,
    isConnected: wsConnected,
    connect: wsConnect,
    disconnect: wsDisconnect,
    clearPathHistory: wsClearPathHistory,
  } = useRobotWebSocket({ autoConnect: false });
  const {
    pathHistory: trackingPathHistory,
    currentPosition: trackingCurrentPosition,
    isTracking,
    startTracking,
    stopTracking,
    clearPath: clearTrackingPath,
  } = usePathTracking();
  const {
    wireContinuous,
    setWireContinuous,
    wireFeeding,
    handleWireIn,
    handleWireOut,
    handleWireStop,
  } = useWireControl(isWelding);
  const {
    selectedHeight,
    setSelectedHeight,
    selectedWidth,
    setSelectedWidth,
    selectedType,
    setSelectedType,
    selectedCell,
    setSelectedCell,
    showSecondarySidebar,
    setShowSecondarySidebar,
    partWeldEnabled,
    handleTypeSelect,
    handleCellSelect,
    handleWidthChange,
    handleHeightChange,
    handlePartWeldToggle,
    handleSaveJob,
    handleLoadJob,
    handleDeleteJob,
    handleSaveJobName,
    handleMoveToPoint,
    handleWeldPointClick,
  } = useCellSelectionHandlers({
    teachingPoints,
    teachingRobotState,
    manualMoveSpeed,
    isWelding,
    isTouchSensing,
    isArcTesting,
    isAtPosition,
    moveToPoint,
    saveJob,
    loadJob,
    requestDeleteJob,
    updateJobName,
    loadPointsFromJob,
    editingJobName,
    onStateChange,
  });
  const savedPointsCount = useMemo(
    () => teachingPoints.filter(pt => pt.isSaved).length,
    [teachingPoints],
  );
  // [v1.1.229] 체크박스 활성 판정(포인트 2개 이상)은 PART_ENABLE_GROUPS 기준으로
  // 센다. WELDING_PARTS(=DEFAULT_WELDING_PARTS) 를 쓰면 묶음이 둘로 갈려 드리프트한다.
  // 예전 기준은 묶음 0 에 P4 를 함께 세고 있었다.
  const partSavedPointCounts = useMemo<Record<number, number>>(() => {
    const counts: Record<number, number> = {};
    getPartEnableGroups().forEach((group, index) => {
      let savedCount = 0;
      for (const pointId of group) {
        const pt = teachingPoints.find(p => p.id === pointId);
        if (pt?.isSaved) savedCount++;
      }
      counts[index] = savedCount;
    });
    return counts;
  }, [teachingPoints]);
  const { getSchematicPosition, centerlinePath, fiveMMPoints } = useSchematicCalculations({
    selectedWidth,
    selectedHeight,
    teachingPoints,
  });
  const { robotPathHistory, currentRobotPosition } = usePathVisualization({
    isTracking,
    trackingPathHistory,
    trackingCurrentPosition,
    wsPathHistory,
    wsRobotState,
    fiveMMPoints,
  });
  const { handleCenterlinePointClick } = useCenterlineNavigation({
    teachingRobotState,
    teachingPoints,
    manualMoveSpeed,
    showAlert,
  });
  const {
    isStartingWelding,
    handleStartWelding,
    handleStartWeldingTest,
    handleContinueWelding,
    handleStartTouchSensing,
    handleGlobalEmergencyStop,
    applyParamsToAllPoints,
    applyParamsToBlock,
  } = useWeldingHandlers({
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
  });
  const currentJobName = useMemo(
    () => jobList.find(j => j.id === currentJobId)?.name ?? null,
    [jobList, currentJobId],
  );
  const { autoSaveStatus, lastSavedAt } = useAutoSavePoints({
    teachingPoints,
    currentJobId,
    currentJobName,
    cellType: selectedType ?? '',
    cellId: selectedCell?.id ?? null,
    height: selectedHeight ?? null,
    width: selectedWidth,
  });
  // [v1.1.264] 포인트 하나만 저장. 불러온(또는 모두저장으로 만든) 작업이 있어야 한다.
  const handleSavePoint = useCallback(async (pointId: string) => {
    const pt = teachingPoints.find(p => p.id === pointId);
    if (!pt) return;
    if (!pt.isSaved) {
      showAlert('위치가 저장되지 않은 포인트입니다.', { type: 'warning' });
      return;
    }
    if (!currentJobId) {
      showAlert('저장할 작업이 없습니다. 모두저장으로 작업을 먼저 만들어 주세요.', { type: 'warning' });
      return;
    }
    const ok = await savePoint(currentJobId, pt);
    showAlert(ok ? `${pt.name} 저장 완료` : `${pt.name} 저장 실패`, { type: ok ? 'success' : 'error' });
  }, [teachingPoints, currentJobId, savePoint, showAlert]);
  const clearPathHistory = useCallback(() => {
    wsClearPathHistory();
    clearTrackingPath();
  }, [wsClearPathHistory, clearTrackingPath]);
  const ucellConfig = useMemo<UCellConfig | undefined>(() => {
    if (!selectedCell || !selectedType) return undefined;
    return {
      type: selectedType,
      cellName: selectedCell.name,
      width: selectedWidth,
      height: selectedHeight || 300,
      thickness: 24,
    };
  }, [selectedCell, selectedType, selectedWidth, selectedHeight]);
  const teachingWeldPoints = useMemo(() => {
    return teachingPoints.map(pt => {
      const pos = getSchematicPosition(pt.id);
      return {
        id: pt.id,
        x: pos.x,
        y: pos.y,
        z: 0,
        order: pt.order,
        completed: pt.isSaved,
        tcp: pt.tcp ? { x: pt.tcp.x, y: pt.tcp.y, z: pt.tcp.z } : null,
      };
    });
  }, [teachingPoints, getSchematicPosition]);
  // [v1.1.231] 화면에 들어올 때 DB 파트 구성을 먼저 읽어 둔다.
  // setWeldingPartOrder 는 그동안 startWelding 안에서만 불렸다. 그래서 용접을 한 번
  // 돌리기 전에는 getWeldingParts() 가 DEFAULT_WELDING_PARTS(구 4파트)를 돌려줬고,
  // 거기에 기대는 UI 가 전부 옛 묶음으로 동작했다.
  // 2026-10-08 현장: P10 에서 '블록 적용'을 눌렀더니 P10·P11·P12 가 같이 바뀌었다.
  // 새 구성의 모서리 우 파트는 [P10,P9] 인데, 구 4파트의 [P10,P11,P12] 가 잡힌 것이다.
  // 블록 적용·블록 이름이 영향을 받는다. 실행 경로는 startWelding 이 직접 읽으므로
  // 무사했다.
  // [v1.1.243] 도식 배치·치수선·체크박스 묶음이 파트 구성(4파트/6파트)에 따라
  // 바뀌므로, 구성을 읽은 뒤 화면을 다시 그린다.
  const [, setPartOrderVersion] = useState(0);
  useEffect(() => {
    let cancelled = false;
    getWeldingPartOrder()
      .then(order => {
        if (cancelled || order.length === 0) return;
        setWeldingPartOrder(order.map(o => ({ part_name: o.part_name, points: o.points })));
        setPartOrderVersion(v => v + 1);
        log.info('mount.partOrder', '용접 파트 구성 로드', {
          parts: order.map(o => `${o.execution_order}:${o.part_name}`),
        });
      })
      .catch(() => {
        log.warn('mount.partOrder.fail', '파트 구성을 읽지 못했다. 기본 4파트로 동작한다');
      });
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    log.info('mount', '페이지 진입, 폴링 시작');
    startTeachingPolling();
    return () => stopTeachingPolling();
  }, [startTeachingPolling, stopTeachingPolling]);
  useEffect(() => {
    const checkToolCoord = async () => {
      try {
        const status = await getRealtimeRobotStatus();
        if (
          status.connected &&
          status.current_tool_num !== null &&
          status.current_tool_num !== undefined
        ) {
          if (status.current_tool_num !== 3) {
            showAlert(
              `현재 로봇의 도구좌표계가 toolcoord${status.current_tool_num}입니다.\n티칭 전에 펜던트에서 toolcoord3로 변경해주세요.`,
              { type: 'warning', title: '도구좌표계 불일치' },
            );
          }
        }
      } catch {
      }
    };
    const timer = setTimeout(checkToolCoord, 1000);
    return () => clearTimeout(timer);
  }, [showAlert]);
  // 마지막으로 연 작업 자동 로드 (v1.1.151)
  // v1.1.150까지의 문제 두 가지:
  // 1) 목록(생성일 최신순)의 첫 작업을 불러와서, 마지막으로 연 작업이 아니라 가장 최근에 만든 작업이 열렸다.
  // 2) handleLoadJob이 셀/높이/폭 선택과 onStateChange에 따라 새로 만들어지는데 이 effect가 그걸
  //    의존성으로 가져서, 사용 중에도 다시 실행돼 최신 작업으로 되돌아가고 터치센싱 보정값도 지워졌다.
  // 이제 연 작업 번호를 저장해 두고, 화면이 열릴 때 한 번만 불러온다.
  const autoLoadDoneRef = useRef(false);
  useEffect(() => {
    if (autoLoadDoneRef.current) return;
    autoLoadDoneRef.current = true;
    const loadLastJob = async () => {
      try {
        await fetchJobList();
        const response = await getTeachingJobs();
        const jobs = response?.data?.jobs ?? [];
        const hasPoints = (job: { total_points?: number }) => (job.total_points ?? 0) > 0;
        const savedId = readLastJobId();
        const savedJob =
          savedId !== null
            ? jobs.find((job: { id: number; total_points?: number }) => job.id === savedId && hasPoints(job))
            : undefined;
        const target = savedJob ?? jobs.find(hasPoints);
        if (target) {
          await handleLoadJob(target.id);
          log.info(
            'autoLoad',
            `마지막 작업 자동 로드: ${target.name} (포인트 ${target.total_points}개, ${savedJob ? '마지막으로 연 작업' : '저장된 작업 없음 → 최신 작업'})`,
          );
        } else {
          log.warn('autoLoad.empty', '자동 로드할 작업이 없음 (jobs 목록이 비어있거나 포인트 있는 작업 없음)', {
            jobCount: jobs.length,
          });
        }
      } catch (err) {
        log.error('autoLoad.error', '마지막 작업 자동 로드 실패', { error: String(err) });
      }
    };
    loadLastJob();
  }, [handleLoadJob, fetchJobList]);
  // 현재 작업이 바뀔 때마다 번호를 저장한다 (불러오기, 새로 저장 모두 포함).
  useEffect(() => {
    if (currentJobId != null) writeLastJobId(currentJobId);
  }, [currentJobId]);
  // [v1.1.307] 용접·터치센싱·아크 테스트 중에는 메뉴·로그아웃·관리자 버튼으로 나가지 못하게 한다.
  // [v1.1.373] 용접 시작 준비(카메라 촬영) 중도 포함.
  useEffect(() => {
    setOperationBusy(isWelding || isTouchSensing || isArcTesting || isStartingWelding);
  }, [isWelding, isTouchSensing, isArcTesting, isStartingWelding]);
  useEffect(() => () => setOperationBusy(false), []);
  useEffect(() => {
    if (propSelectedHeight !== undefined) setSelectedHeight(propSelectedHeight);
    if (propSelectedType !== undefined) {
      setSelectedType(propSelectedType);
      setShowSecondarySidebar(true);
    }
    if (propSelectedWidth !== undefined) setSelectedWidth(propSelectedWidth);
    if (propSelectedCell !== undefined) setSelectedCell(propSelectedCell);
  }, [
    propSelectedHeight,
    propSelectedType,
    propSelectedWidth,
    propSelectedCell,
    setSelectedHeight,
    setSelectedType,
    setShowSecondarySidebar,
    setSelectedWidth,
    setSelectedCell,
  ]);
  // 반응형: 캔버스를 남은 영역에 맞춰 축소한다(최대 1100x800, 비율 유지). 큰 화면에서는 그대로 1100x800.
  // 공통 레이아웃의 본문 영역이 화면 높이로 제한되지 않아, 이 화면의 높이를 남은 창 높이로 직접 맞춘다.
  const rootRef = useRef<HTMLDivElement>(null);
  const [rootH, setRootH] = useState<number | undefined>(undefined);
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const update = () => {
      const top = el.getBoundingClientRect().top;
      setRootH(Math.max(300, Math.floor(window.innerHeight - top)));
    };
    update();
    window.addEventListener('resize', update);
    const header = el.parentElement?.previousElementSibling;
    const ro = header ? new ResizeObserver(update) : null;
    if (header && ro) ro.observe(header);
    return () => {
      window.removeEventListener('resize', update);
      ro?.disconnect();
    };
  }, []);
  const canvasBoxRef = useRef<HTMLDivElement>(null);
  const [canvasBox, setCanvasBox] = useState({ w: 1100, h: 800 });
  useEffect(() => {
    const el = canvasBoxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(entries => {
      const r = entries[0].contentRect;
      setCanvasBox({ w: r.width, h: r.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [activeTab, selectedCell]);
  // [v1.1.268] compact 기준 1279x719 -> 1280x800 (정품 펜던트 FR-HMI 1280x800 화면에 맞춤)
  const canvasFitW = Math.max(200, Math.min(1100, canvasBox.w, (canvasBox.h - (window.innerWidth <= 1280 || window.innerHeight <= 800 ? 38 : 48)) * (1100 / 800)));
  const canvasFitH = canvasFitW * (800 / 1100);
  const displayCells = selectedType === 'collar_plate' ? COLLAR_PLATE_CELLS : NORMAL_CELLS;
  return (
    <div ref={rootRef} style={rootH ? { height: rootH } : undefined} className="flex-1 bg-gradient-to-br from-gray-900 via-gray-800 to-gray-900 overflow-hidden flex flex-col">
      <style>{`@media (max-width: 1280px), (max-height: 800px) { .tb-compact button, .tb-compact input { min-height: 40px; } .tb-compact button, .tb-compact label { flex-shrink: 0; } .cv-box.cv-box { padding: 8px; } .cv-cap.cv-cap { margin-top: 4px; } .cv-cap select { min-height: 28px; } .tb-job { max-width: 96px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-right: 8px !important; padding-left: 6px !important; padding-right: 6px !important; } .tb-compact .tb-tab { padding-left: 12px; padding-right: 12px; } .wp-circle { r: 10px; } .wp-num { font-size: 12px; } }`}</style>
      {hasRobotError && (
        <button
          onClick={async () => {
            try {
              await resetRobotError();
              showAlert('로봇 에러 리셋 완료', { type: 'success' });
              setHasRobotError(false);
            } catch (e: any) {
              showAlert(`에러 리셋 실패: ${e.response?.data?.detail || e.message}`, { type: 'error' });
            }
          }}
          style={{
            position: 'fixed', top: 16, right: 16, zIndex: 100,
            padding: '10px 16px', fontSize: 14, fontWeight: 'bold',
            background: '#a16207', color: '#fff', border: 'none', borderRadius: 10, cursor: 'pointer',
          }}
        >에러 리셋</button>
      )}
      <div className="flex flex-1 min-h-0 pt-2">
        <LeftSidebar
          selectedType={selectedType}
          onTypeSelect={handleTypeSelect}
          onNavigate={navigate}
          onAdminClick={() => {
            if (isOperationBusy()) {
              showAlert(OPERATION_BUSY_MESSAGE, { type: 'warning' });
              return;
            }
            navigate('/settings');
          }}
        />
        {showSecondarySidebar && (
          <SecondarySidebar
            selectedType={selectedType}
            selectedHeight={selectedHeight}
            selectedCell={selectedCell}
            displayCells={displayCells}
            selectedWidth={selectedWidth}
            onClose={() => setShowSecondarySidebar(false)}
            onHeightChange={height => {
              setSelectedHeight(height);
              onStateChange({
                height,
                type: selectedType || undefined,
                width: selectedWidth,
                selectedCell,
              });
            }}
            onCellSelect={handleCellSelect}
          />
        )}
        <div className="flex-1 overflow-hidden px-3 pb-2 flex flex-col">
          <div className="flex items-center border-b border-gray-700/50 flex-shrink-0">
            {(selectedHeight || selectedType || selectedCell) && (
              <div className="flex items-center gap-3 px-3 py-1.5 flex-1 min-w-0">
                <h2 className="text-base font-semibold text-white whitespace-nowrap">
                  {selectedCell ? selectedCell.name : 'U-Cell 선택'}
                </h2>
                {selectedCell && (
                  <span
                    className={`px-2 py-0.5 rounded-full text-xs font-medium bg-gradient-to-r ${selectedCell.color} text-white whitespace-nowrap`}
                  >
                    {selectedType === 'normal' ? '일반' : '컬러플레이트'}
                  </span>
                )}
                <ToolbarControls
                  wsConnected={wsConnected}
                  isTracking={isTracking}
                  robotPathHistoryLength={robotPathHistory.length}
                  wireFeeding={wireFeeding}
                  wireContinuous={wireContinuous}
                  wireBlocked={isWelding}
                  autoTouchSensing={autoTouchSensing}
                  selectedWidth={selectedWidth}
                  selectedHeight={selectedHeight}
                  onToggleWsConnection={wsConnected ? wsDisconnect : wsConnect}
                  onClearPathHistory={clearPathHistory}
                  onWireIn={handleWireIn}
                  onWireOut={handleWireOut}
                  onWireStop={handleWireStop}
                  onWireContinuousChange={setWireContinuous}
                  onAutoTouchSensingChange={setAutoTouchSensing}
                  onWidthChange={handleWidthChange}
                  onHeightChange={handleHeightChange}
                />
              </div>
            )}
            <div className="tb-compact flex ml-auto flex-shrink-0 items-center">
              {/* [v1.1.283] 카메라(robot_camera)가 연결돼 있을 때만 보임 */}
              <span className="mr-2 flex items-center">
                <CameraCaptureButton jobId={currentJobId} jobName={currentJobName} points={teachingPoints} disabled={isWelding} />
              </span>
              {currentJobName && (
                <div className="tb-job mr-4 px-3 py-1 text-xs font-bold rounded bg-slate-800/80 border border-slate-700 text-slate-300">
                  작업: <span className="text-white">{currentJobName}</span>
                </div>
              )}
              <button
                onClick={() => setActiveTab('teaching')}
                className={`tb-tab px-5 py-2.5 text-sm font-medium transition whitespace-nowrap ${activeTab === 'teaching' ? 'text-purple-400 border-b-2 border-purple-400' : 'text-gray-500 hover:text-gray-300'}`}
              >
                <MapPin className="w-4 h-4 inline mr-1.5" />
                티칭
              </button>
              {/* [v1.1.295] 작업내역 탭은 대시보드로 옮김 */}
            </div>
          </div>
          {activeTab === 'teaching' ? (
            <div className="flex-1 min-h-0 flex gap-3 mt-2">
              <div className="flex-1 flex flex-col gap-2 min-h-0 min-w-0">
                <div ref={canvasBoxRef} className="cv-box bg-gray-800/60 backdrop-blur-sm rounded-2xl border border-gray-700/50 flex flex-col items-center justify-center p-6 relative flex-1 min-h-0 min-w-0 overflow-hidden">
                  {selectedCell ? (
                    <>
                      <UnifiedWorkspaceCanvas
                        ucellConfig={ucellConfig}
                        workspaceConfig={{
                          bounds: { minX: -400, maxX: 400, minY: -400, maxY: 400 },
                          showGrid: true,
                          gridSpacing: 100,
                        }}
                        pathHistory={robotPathHistory}
                        currentPosition={
                          wsConnected || isTracking ? currentRobotPosition : undefined
                        }
                        weldPoints={teachingWeldPoints}
                        onWeldPointClick={handleWeldPointClick}
                        onReorderPoints={reorderPoints}
                        centerlinePath={centerlinePath}
                        centerlinePoints={fiveMMPoints}
                        onCenterlinePointClick={handleCenterlinePointClick}
                        partWeldEnabled={partWeldEnabled}
                        partSavedPointCounts={partSavedPointCounts}
                        onPartWeldToggle={handlePartWeldToggle}
                        ucellWidth={selectedWidth}
                        ucellHeight={selectedHeight || 550}
                        canvasWidth={canvasFitW}
                        canvasHeight={canvasFitH}
                        animated={true}
                        /* [v1.1.371] 실행 순서 index 대신 진행 중 포인트 id 로 하이라이트 */
                        currentPointId={isWelding ? currentPointId : null}
                        // [v1.1.356] 치수선(길이) 숨김 - 펜던트(1.1.349)와 통일 (사용자 요청 2026-12-08)
                        showDimensions={false}
                      />
                      <div className="cv-cap w-full mt-4 flex items-center justify-center gap-4 text-gray-400 text-sm">
                        <span>폭: {selectedWidth}mm x 높이: {selectedHeight || '---'}mm</span>
                        <span className="flex items-center gap-1.5">
                          <span className="text-gray-500">판두께:</span>
                          <select
                            value={thicknessMm}
                            onChange={e => handleThicknessChange(Number(e.target.value))}
                            className="px-2 py-1 bg-gray-900 border border-gray-700 rounded text-white text-xs focus:outline-none focus:border-cyan-500"
                            title="갭 시스템 파라미터 조회에 사용되는 작업 판두께"
                          >
                            <option value={18}>18mm</option>
                            <option value={20}>20mm</option>
                            <option value={22}>22mm</option>
                            <option value={23}>23mm</option>
                          </select>
                        </span>
                        {/* [v1.1.314] P1·P3·P7·P9 로 나머지 포인트 만들기 (자동 저장됨, 형상 방식 대체) */}
                        <FourPointControl
                          points={teachingPoints}
                          onApply={loadPointsFromJob}
                          disabled={isWelding || isTouchSensing}
                        />
                      </div>
                    </>
                  ) : (
                    <div className="flex items-center justify-center h-full text-gray-500">
                      좌측에서 용접부 타입과 셀을 선택하세요
                    </div>
                  )}
                </div>
              </div>
              <div style={{ width: 'min(580px, max(360px, calc(100vw - 720px)))' }} className="flex-shrink-0 bg-gray-900/80 border-l border-gray-800 flex flex-col">
                {}
                {currentJobId && (
                  <div className="px-4 py-1.5 text-xs border-b border-gray-800 flex items-center gap-2">
                    {autoSaveStatus === 'saving' && (
                      <span className="text-cyan-400 flex items-center gap-1.5">
                        <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-pulse" />
                        자동 저장 중…
                      </span>
                    )}
                    {autoSaveStatus === 'saved' && (
                      <span className="text-green-400 flex items-center gap-1.5">
                        <span className="w-1.5 h-1.5 rounded-full bg-green-400" />
                        저장 완료 {lastSavedAt && `(${lastSavedAt.toLocaleTimeString('ko-KR')})`}
                      </span>
                    )}
                    {autoSaveStatus === 'error' && (
                      <span className="text-red-400 flex items-center gap-1.5">
                        <span className="w-1.5 h-1.5 rounded-full bg-red-400" />
                        자동 저장 실패
                      </span>
                    )}
                    {autoSaveStatus === 'idle' && (
                      <span className="text-gray-500">
                        파라미터 변경 시 자동 저장{' '}
                        {lastSavedAt && `· 마지막: ${lastSavedAt.toLocaleTimeString('ko-KR')}`}
                      </span>
                    )}
                  </div>
                )}
                <div className="flex-1 overflow-y-auto p-4">
                  <TeachingTabContent
                    teachingPoints={teachingPoints}
                    selectedPointId={selectedPointId}
                    isRobotMoving={isRobotMoving}
                    isWelding={isWelding}
                    isTouchSensing={isTouchSensing}
                    isTeachingPolling={isTeachingPolling}
                    teachingRobotState={teachingRobotState}
                    manualMoveSpeed={manualMoveSpeed}
                    simulationMode={simulationMode}
                    dryRunMode={dryRunMode}
                    currentPointIndex={currentPointIndex}
                    currentPointTotal={currentPointTotal}
                    isStartingWelding={isStartingWelding}
                    savedPointsCount={savedPointsCount}
                    isSavingJob={isSavingJob}
                    onSelectPoint={setSelectedPointId}
                    onSavePosition={saveCurrentPositionToPoint}
                    onClearPoint={clearPoint}
                    onClearAllPoints={clearAllPoints}
                    onMoveToPoint={handleMoveToPoint}
                    onSpeedChange={setManualMoveSpeed}
                    onSimulationModeChange={setSimulationMode}
                    onDryRunModeChange={setDryRunMode}
                    twoPassHorizontal={twoPassHorizontal}
                    onTwoPassHorizontalChange={setTwoPassHorizontal}
                    twoPassSettings={twoPassSettings}
                    onTwoPassSettingsChange={setTwoPassSettings}
                    onStartTouchSensing={handleStartTouchSensing}
                    onStopTouchSensing={stopTouchSensing}
                    onStartWelding={handleStartWelding}
                    onStartWeldingTest={handleStartWeldingTest}
                    onContinueWelding={handleContinueWelding}
                    onStopWelding={stopWelding}
                    onOpenJobList={() => {
                      fetchJobList();
                      setIsJobListModalOpen(true);
                    }}
                    onSaveJob={handleSaveJob}
                    onSavePoint={handleSavePoint}
                    onUpdatePointSpeed={updatePointSpeed}
                    onUpdatePointWeldParams={updatePointWeldParams}
                    onUpdatePointGap={updatePointGap}
                    gapThicknessMm={thicknessMm}
                    onGapThicknessChange={handleThicknessChange}
                    onUpdatePointWeaveParams={updatePointWeaveParams}
                    onUpdatePointWeavingType={updatePointWeavingType}
                    onApplyParamsToBlock={applyParamsToBlock}
                    onApplyParamsToAll={applyParamsToAllPoints}
                    onReorderPoints={reorderPoints}
                    onGlobalEmergencyStop={handleGlobalEmergencyStop}
                  />
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </div>
      <JobListModal
        isOpen={isJobListModalOpen}
        jobList={jobList}
        currentJobId={currentJobId}
        jobListPage={jobListPage}
        editingJobId={editingJobId}
        editingJobName={editingJobName}
        JOBS_PER_PAGE={JOBS_PER_PAGE}
        onClose={() => {
          setIsJobListModalOpen(false);
          setEditingJobId(null);
          setJobListPage(1);
        }}
        onLoadJob={handleLoadJob}
        onDeleteJob={handleDeleteJob}
        pendingDeleteJobIds={pendingDeleteJobIds}
        onUndoDeleteJob={undoDeleteJob}
        onEditJobId={setEditingJobId}
        onEditJobName={setEditingJobName}
        onSaveJobName={handleSaveJobName}
        onPageChange={setJobListPage}
      />
    </div>
  );
}
export const CellSelectionCore_CellSelectionCore = CellSelectionCore;
// 실행할 파트 목록의 기본값. welding_part_order 테이블이 비어 있을 때만 쓰인다
// (getWeldingParts 가 _dynamicParts ?? DEFAULT_WELDING_PARTS 를 돌려준다).
// [v1.1.228] 실제 구성은 이제 DB 쪽 6파트다(migrations/012_corner_part_split.sql).
// 이 기본값은 012 이전의 4파트 그대로다. DB 읽기가 실패하면 모서리 파트가 빠진
// 경로로 돌아 바닥 20mm 가 안 깔린다(충돌은 나지 않는다). 로그 welding.partOrder
// 에 파트가 6개로 찍히는지 매번 확인할 것.
// 체크박스 묶음은 아래 PART_ENABLE_GROUPS 가 따로 정한다. 여기를 건드리지 말 것.
export const DEFAULT_WELDING_PARTS = [
  { name: '파트1 (하단 좌측)', points: ['p4', 'p5', 'p6'] },
  { name: '파트2 (좌측)', points: ['p3', 'p2', 'p1'] },
  { name: '파트3 (하단 우측)', points: ['p10', 'p11', 'p12'] },
  { name: '파트4 (우측)', points: ['p9', 'p8', 'p7'] },
] as const;
export const WELDING_PARTS = DEFAULT_WELDING_PARTS;
let _dynamicParts: { name: string; points: string[] }[] | null = null;
export function setWeldingPartOrder(order: { part_name: string; points: string[] }[]) {
  _dynamicParts = order.map(o => ({ name: o.part_name, points: o.points }));
}
export function getWeldingParts(): readonly { name: string; points: readonly string[] }[] {
  return _dynamicParts ?? DEFAULT_WELDING_PARTS;
}
/**
 * [v1.1.243] 지금 파트 구성에 모서리 파트(P3·P4 두 점 / P9·P10 두 점)가 있는가.
 * 228~242 의 6파트 구성 전용 동작(모서리 조건 포인트, P4/P10 depthOffset,
 * P5/P11 측면 터치, 수직 시작 10mm 내림, 펜던트 세그먼트·갭 매핑, 체크박스 묶음)은
 * 이 값이 true 일 때만 켠다. 4파트(227 이전 구성)로 되돌리면 전부 227 동작으로 돈다.
 */
export function isCornerPartPoints(points: readonly string[]): boolean {
  if (points.length !== 2) return false;
  const ids = points.map(p => p.toLowerCase());
  return (ids.includes('p3') && ids.includes('p4')) || (ids.includes('p9') && ids.includes('p10'));
}
export function hasCornerParts(): boolean {
  return getWeldingParts().some(part => isCornerPartPoints(part.points));
}
// [v1.1.237] 파트의 용접 조건(전류·전압·위빙·속도·트래킹)을 읽는 포인트.
// 기본은 파트 첫 포인트다. 모서리 파트만 예외로 모서리 바닥(P4/P10)에서 읽는다.
// 모서리를 위에서 아래로(P3->P4, P9->P10) 돌리면 첫 포인트 P3/P9 가 수직 파트의
// 첫 포인트와 같아진다. 첫 포인트 규칙을 그대로 쓰면 모서리와 수직이 같은 값으로
// 돌아 모서리 조건을 따로 줄 수 없다.
// 파트에 P4/P10 이 같이 들어 있을 때만 바꾸므로 수직 파트([P3,P2,P1])는 그대로
// P3 에서 읽고, 예전 방향([P4,P3])도 첫 포인트가 P4 라 결과가 같다.
const CORNER_CONDITION_POINT: Record<string, string> = { p3: 'p4', p9: 'p10' };
export function getPartConditionPointId(partPoints: readonly string[]): string | undefined {
  const first = partPoints[0];
  if (!first) return undefined;
  const cornerId = CORNER_CONDITION_POINT[first.toLowerCase()];
  // [v1.1.243] 모서리 파트(두 점)일 때만. 4파트의 수직 [P3,P2,P1] 은 P4 가 없어 원래도
  // 안 걸리지만 의도를 분명히 한다.
  return cornerId && isCornerPartPoints(partPoints) && partPoints.includes(cornerId) ? cornerId : first;
}
// [v1.1.228] 한 포인트가 두 파트에 들어갈 수 있게 됐다. 모서리 파트와 수직 파트가
// P3/P9 를 함께 쓴다(이어지는 자리라 좌표를 공유한다).
// 그냥 includes 로 훑으면 배열에서 먼저 나오는 파트가 이기므로, 포인트를 집었을
// 때는 그 포인트에서 조건을 읽는 파트를 우선 돌려준다. 없으면 기존처럼 훑는다.
// [v1.1.237] '시작점인 파트' -> '조건 포인트인 파트'. P3 -> 수직, P4 -> 모서리.
const findPartForPoint = (pointId: string) => {
  const parts = getWeldingParts();
  return (
    parts.find(part => getPartConditionPointId(part.points) === pointId) ??
    parts.find(part => part.points.includes(pointId))
  );
};
export function getBlockPointIds(pointId: string): string[] {
  const part = findPartForPoint(pointId);
  return part ? [...part.points] : [];
}
export function getBlockName(pointId: string): string {
  return findPartForPoint(pointId)?.name ?? '';
}
/** 어느 파트든 조건 포인트인 id 집합. 블록 적용이 덮어쓰면 안 되는 자리다. */
export function getPartConditionPointIds(): Set<string> {
  const ids = new Set<string>();
  getWeldingParts().forEach(part => {
    const id = getPartConditionPointId(part.points);
    if (id) ids.add(id);
  });
  return ids;
}
export interface ExecutablePart {
  name: string;
  pointIds: readonly string[];
  savedPoints: TeachingPoint[];
  shouldExecute: boolean;
}
export type PartWeldEnabled = Record<number, boolean>;
export const DEFAULT_PART_WELD_ENABLED: PartWeldEnabled = {
  0: true,
  1: true,
  2: true,
  3: true,
};
// [v1.1.228] 패스(skip) 체크박스 4개에 어떤 포인트가 묶이는지. 화면의 체크박스는
// 4개로 고정이고 실행 파트는 DB 에서 6개가 올 수 있으므로, 파트 -> 체크박스 키를
// 여기서 역산한다.
//
// 227 까지는 이 역산을 DEFAULT_WELDING_PARTS 로 했는데, 그것은 welding_part_order
// 가 비었을 때의 '실행 기본값'이기도 하다. 체크박스 묶음을 바꾸려고 그쪽을 손대면
// 실행 경로가 같이 바뀐다. 두 역할을 분리한다.
//
// 모서리 파트는 수직과 같은 묶음에 넣는다(사용자 요청 2026-10-07). 모서리는
// 수직선을 타는 용접이라 작업자가 수직과 한 덩어리로 생각한다.
//   0: 수평 좌 (P5-P6)
//   1: 수직 좌 + 모서리 좌 (P1-P3, P4)
//   2: 수평 우 (P11-P12)
//   3: 수직 우 + 모서리 우 (P7-P9, P10)
// 주의: 수평 좌만 끄고 돌리면 모서리 파트가 아크를 켜는 자리(P4)에 수평 비드가
// 없다. 차가운 맨 모서리에서 시작하므로 시작부가 얇게 깔린다. 수평을 건너뛸 때는
// 그걸 감안할 것.
// 한 포인트는 한 묶음에만 들어간다. every 로 판정하므로 파트가 두 묶음에 걸치면
// -1 이 되고 index 로 떨어져 그 파트는 항상 실행된다(안전한 쪽).
// [v1.1.230] 수직 묶음을 용접 방향(아래->위)으로 적는다.
// useSchematicCalculations 가 이 배열 순서대로 중심선을 누적하므로, 위->아래로
// 적어두면 거리 숫자가 반대 끝에서 세어지고 구간 라벨도 뒤집혀 보인다.
// 이동 좌표와 터치 보정 보간은 start/end/ratio 가 서로 맞아떨어져 영향이 없었으나,
// 화면 숫자가 실제와 반대라 혼동된다.
// 다른 소비처(getExecutableParts 의 every, partSavedPointCounts, partOrderMap)는
// 전부 순서를 보지 않으므로 뒤집어도 안전하다.
export const PART_ENABLE_GROUPS: readonly (readonly string[])[] = [
  ['p5', 'p6'],
  ['p4', 'p3', 'p2', 'p1'],
  ['p11', 'p12'],
  ['p10', 'p9', 'p8', 'p7'],
];
// [v1.1.243] 4파트(227 이전) 구성의 묶음. 228 이전에 DEFAULT_WELDING_PARTS 로 역산하던
// 것과 같다. 체크박스 키(0~3)의 뜻은 두 구성 모두 수평 좌 / 수직 좌 / 수평 우 / 수직 우.
export const PART_ENABLE_GROUPS_4PART: readonly (readonly string[])[] = [
  ['p4', 'p5', 'p6'],
  ['p3', 'p2', 'p1'],
  ['p10', 'p11', 'p12'],
  ['p9', 'p8', 'p7'],
];
export function getPartEnableGroups(): readonly (readonly string[])[] {
  return hasCornerParts() ? PART_ENABLE_GROUPS : PART_ENABLE_GROUPS_4PART;
}
export const getExecutableParts = (
  teachingPoints: TeachingPoint[],
  partWeldEnabled?: PartWeldEnabled,
): ExecutablePart[] => {
  const parts = getWeldingParts();
  return parts.map((part, index) => {
    const savedPoints = part.points
      .map(pointId => teachingPoints.find(pt => pt.id === pointId))
      .filter(
        (pt): pt is TeachingPoint =>
          pt !== undefined && pt.isSaved && pt.joints !== null && pt.joints.length > 0,
      );
    const physicalIndex = getPartEnableGroups().findIndex(g =>
      part.points.every(p => g.includes(p)),
    );
    const enableKey = physicalIndex >= 0 ? physicalIndex : index;
    const isEnabled = partWeldEnabled?.[enableKey] ?? true;
    return {
      name: part.name,
      pointIds: part.points as readonly string[],
      savedPoints,
      shouldExecute: savedPoints.length >= 2 && isEnabled,
    };
  });
};
// [v1.1.307] 실제 용접 전 터치 보정 확인. 보정값은 화면 메모리에만 있어 화면을 나가면 사라지고,
// 없으면 교시 좌표 그대로 용접한다. 실행할 파트 중 보정된 포인트가 하나도 없는 파트 이름을 돌려준다.
export const findPartsWithoutTouch = (
  teachingPoints: TeachingPoint[],
  partWeldEnabled?: PartWeldEnabled,
): string[] =>
  getExecutableParts(teachingPoints, partWeldEnabled)
    .filter(part => part.shouldExecute && !part.savedPoints.some(pt => pt.touchOffset))
    .map(part => part.name);
export const touchRequiredMessage = (partNames: string[]): string =>
  `터치센싱 보정값이 없습니다 (${partNames.join(', ')}).\n` +
  '터치센싱을 먼저 하세요. 화면을 나갔다 오면 보정값이 지워집니다.';
// [v1.1.285] 수평 2패스(사용자 요청 2026-11-04). 각장이 5~5.5mm 로 목표(6.5~7mm)보다 작아
// 수평 파트마다 1패스 직후 같은 방향으로 한 번 더 돈다. 화면의 '수평 2패스' 체크 시에만.
// 2패스는 1패스 포인트를 base +Z 로 올린 복사본이다. 조건(전류·전압·속도·위빙)은 1패스와 같다.
// 포인트 id 는 그대로 둔다(p4 진입, 같은 쪽/횡단 전환, 조건 포인트 판정이 id 로 돈다).
// joints 는 비운다. robot-core 배치는 마지막 포인트에 joints 가 있으면 FK 로 tcp 를
// 다시 계산해서 +Z 가 사라진다. 터치 보정은 1패스 값을 그대로 쓴다.
// [v1.1.286] 2패스 조건을 화면 팝업에서 수동으로 바꾼다(DB 없음, 화면을 새로 열면 초기화).
// null 인 항목은 1패스 값을 그대로 쓴다. 위빙 폭을 바꾸면 좌/우 폭은 같은 비율로 바꾼다.
// [v1.1.320] 왼쪽·오른쪽 수평 2패스 조건을 따로 둔다(갭이 양쪽 다를 수 있음, 사용자 요청 2026-11-25).
// 위빙 종류(weavingType)도 2패스만 따로 정할 수 있다(1패스 위빙 없음 + 2패스 위빙 등).
// [v1.1.321] 2패스 위치를 Base +Z(바로 위)에서 '바닥과 앞판 사이 45도 방향'으로 바꾼다(사용자 요청 2026-11-25).
// 앞판은 터치센싱이 항상 Base -X 로 찾는 면(touchSensing findDx(-1))이므로, 앞판에서 멀어지는 쪽은 Base +X.
// offsetZ 값(필드 이름은 그대로)을 45도 방향 거리로 쓴다: X +d·cos45, Z +d·sin45. 토치 자세는 1패스 그대로.
// [v1.1.322] d 음수 허용(-10~10): 같은 45도 선을 따라 아래(루트·앞판) 쪽. 1패스가 루트 접촉 위치라 1패스 비드 쪽으로 들어간다.
// [v1.1.334] 55도 고정 대신 포인트마다 토치 방향을 계산한다(사용자 요청 2026-11-30, 포인트별 각도가 조금씩 다름).
//   용접 시작 때 로봇에서 읽은 툴 좌표(플랜지 -> 팁)를 그 포인트 자세(rx,ry,rz)로 돌려 토치 방향을 구하고
//   단면(XZ)으로 투영한다(torchBackDirXZ). 뒤로·위치 계산은 1.1.333 과 같고 각도만 포인트별. Y 는 그대로.
//   툴 좌표가 없으면(다른 호출) 고정 각도 HORIZONTAL_TORCH_ANGLE_FROM_BOTTOM_DEG 를 쓴다.
// [v1.1.333] '위치'(offsetZ)를 토치 선(55도)에 직각 방향으로 바꾼다(사용자 요청 2026-11-27).
//   45도 대각선은 토치 선(55도)과 10도 차이라 위치를 바꿔도 거의 토치 선을 따라 움직여 닿는 자리가 안 바뀜
//   (-2 에 약 0.3mm). 사용자는 '뒤로'로 와이어 길이는 맞췄고 살짝 아래를 쏘고 싶음.
//   위치 d: Base X -d·sin55, Z +d·cos55. d 음수 = 로봇 쪽·아래 -> 바닥 쪽을 쏨, 양수 = 앞판 쪽·위 -> 앞판 위쪽을 쏨.
//   와이어 길이(팁-닿는 자리 거리)는 그대로. 의미가 바뀌어 기본값 5 -> 0.
// [v1.1.332] 각도 33 -> 55. 33 으로 드라이런하니 여전히 바닥을 쏨(사용자). 각도계는 노즐 옆면에서 잰 값이라
//   토치의 용접선 방향(Y) 기울기가 섞임. 툴 3번(플랜지->팁 8.634, 204.057, 298.694, 방향 0)을 11-26 P4 자세로
//   돌리면 플랜지->팁 단위벡터 [-0.512,-0.448,-0.733]: 단면(XZ)에서 바닥으로부터 atan(0.733/0.512) = 55도,
//   용접선 방향으로 약 41도. 토치 몸통이 플랜지->팁으로 곧다는 가정. 뒤로 10mm = X +5.7, Z +8.2.
// [v1.1.331] liftZ 는 '뒤로 (토치 방향)': 실측한 토치 각도(바닥판에서 33도, 2026-11-27 사용자가 각도계로
//   수평 1패스 자세 노즐에서 잼) 선을 따라 Base +X·cos33, +Z·sin33 으로 뺀다. 와이어가 닿는 자리는 그대로.
//   위로만(1.1.329) -> 앞판 위쪽을 쏨, X 로만(1.1.330, 10mm) -> 와이어 길이는 좋았으나 바닥을 쏨.
//   토치 각도가 바뀌면(토치 교체·재장착) HORIZONTAL_TORCH_ANGLE_FROM_BOTTOM_DEG 를 다시 재서 고칠 것.
// [v1.1.330] liftZ 는 '뒤로 (로봇 쪽)': 높이 그대로 Base +X(앞판에서 멀어지는 쪽)로만 뺀다(사용자 요청 2026-11-27).
//   1.1.329 의 툴 -Z 는 툴 3번 Rx/Ry/Rz 가 0(방향 미설정, 플랜지 방향)이라 실제 토치 방향이 아니었고
//   거의 위로만 움직여 2패스가 앞판 위쪽에 올라감(11-27 사진). 실제 토치 각도는 모름.
// [v1.1.329] liftZ 는 '뒤로 (토치 방향)': 위로(Base +Z)가 아니라 토치축 반대(툴 -Z)로 뺀다(사용자 요청 2026-11-27).
//   토치축을 따라 빼면 와이어가 닿는 지점이 그대로다. 위로만 올리면 토치가 수직에서 9~13도 기울어 있어
//   10mm 에 약 1.7~2.3mm 옮겨진다. 툴 Z = R(rz)·R(ry)·R(rx) 의 3번째 열 (Fairino RPY, 11-26 로그 P4 대입 시
//   [-0.137,-0.068,-0.988], 수직에서 8.8도·앞판 쪽 -X 로 확인).
// [v1.1.325] 높이(liftZ, 0~10mm): 45도 위치와 따로 Base +Z 로만 올린다(사용자 요청 2026-11-26).
// 2패스는 1패스 비드 위를 지나 팁-모재 거리가 비드 높이만큼 줄고 와이어가 짧게 남는다(-2mm 에서 10mm).
// 수평 토치가 거의 수직(수직에서 9~13도)이라 위로만 올리면 겨누는 앞뒤 위치는 거의 그대로, 와이어는 올린 만큼 더 남는다.
// 0 이면 1.1.324 와 같다.
export const HORIZONTAL_SECOND_PASS_Z_MM = 0;
export const HORIZONTAL_TORCH_ANGLE_FROM_BOTTOM_DEG = 55;
// [v1.1.334] 포인트 자세로 계산한 토치 '뒤로' 방향(팁 -> 플랜지)의 단면(XZ) 단위벡터와 바닥에서의 각도.
// 툴 좌표는 방향 없이(Rx/Ry/Rz 0) 팁 위치만 있어서 토치 몸통이 플랜지 -> 팁으로 곧다고 본다.
// Fairino RPY: R = Rz·Ry·Rx. 11-26 P4 자세 + 툴 3번(8.634, 204.057, 298.694) -> 55.1도.
export type ToolOffsetXYZ = { x: number; y: number; z: number };
export const torchBackDirXZ = (
  tcp: { rx: number; ry: number; rz: number },
  toolOffset?: ToolOffsetXYZ | null,
): { bx: number; bz: number; deg: number; fromTool: boolean } => {
  const fixed = () => {
    const a = (HORIZONTAL_TORCH_ANGLE_FROM_BOTTOM_DEG * Math.PI) / 180;
    return { bx: Math.cos(a), bz: Math.sin(a), deg: HORIZONTAL_TORCH_ANGLE_FROM_BOTTOM_DEG, fromTool: false };
  };
  if (!toolOffset) return fixed();
  const r = Math.PI / 180;
  const cx = Math.cos(tcp.rx * r), sx = Math.sin(tcp.rx * r);
  const cy = Math.cos(tcp.ry * r), sy = Math.sin(tcp.ry * r);
  const cz = Math.cos(tcp.rz * r), sz = Math.sin(tcp.rz * r);
  const t = toolOffset;
  const vx = cz * cy * t.x + (cz * sy * sx - sz * cx) * t.y + (cz * sy * cx + sz * sx) * t.z;
  const vz = -sy * t.x + cy * sx * t.y + cy * cx * t.z;
  const bx = -vx;
  const bz = -vz;
  const len = Math.hypot(bx, bz);
  if (!(len > 1e-6)) return fixed();
  return { bx: bx / len, bz: bz / len, deg: (Math.atan2(bz, bx) * 180) / Math.PI, fromTool: true };
};
// [v1.1.382] 토치 작업각(torchBackDirXZ 의 deg, 바닥판에서)을 targetDeg 로 맞춘 tcp. 위치(x,y,z = 와이어 끝)는 그대로,
// 자세만 베이스 Y 축(수평 용접선) 둘레로 돌린다. 회전 순서는 torchBackDirXZ 와 같은 R = Rz*Ry*Rx.
// 툴 좌표가 없으면(방향 계산 불가) null.
export const setTorchAngleXZ = <T extends { rx: number; ry: number; rz: number }>(
  tcp: T,
  toolOffset: ToolOffsetXYZ | null | undefined,
  targetDeg: number,
): T | null => {
  const cur = torchBackDirXZ(tcp, toolOffset);
  if (!cur.fromTool || !Number.isFinite(targetDeg)) return null;
  const r = Math.PI / 180;
  const cx = Math.cos(tcp.rx * r), sx = Math.sin(tcp.rx * r);
  const cy = Math.cos(tcp.ry * r), sy = Math.sin(tcp.ry * r);
  const cz = Math.cos(tcp.rz * r), sz = Math.sin(tcp.rz * r);
  const R = [
    [cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx],
    [sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx],
    [-sy, cy * sx, cy * cx],
  ];
  // 토치 뒤 방향 b 의 (x,z) 각도를 delta 만큼 올리는 회전(베이스 Y 축)
  const delta = (targetDeg - cur.deg) * r;
  const c = Math.cos(delta), s = Math.sin(delta);
  const M = [[c, 0, -s], [0, 1, 0], [s, 0, c]];
  const P = M.map(row => [0, 1, 2].map(j => row[0] * R[0][j] + row[1] * R[1][j] + row[2] * R[2][j]));
  // 로봇이 주는 값과 같은 -180~180 범위로 둔다(atan2·asin 결과 그대로)
  const ry = Math.asin(Math.max(-1, Math.min(1, -P[2][0]))) / r;
  const rx = Math.atan2(P[2][1], P[2][2]) / r;
  const rz = Math.atan2(P[1][0], P[0][0]) / r;
  return { ...tcp, rx: +rx.toFixed(3), ry: +ry.toFixed(3), rz: +rz.toFixed(3) };
};
// [v1.1.391] 오른쪽 토치 자세를 왼쪽의 좌우 대칭으로 맞춘다(사용자 결정 2026-12-23, 항상 적용).
// 12-23 블록에서 같은 조건인데 오른쪽 전류·전압·비드와 수직 트래킹이 왼쪽과 달랐고 토치 자세도 달랐다
// (수평 작업각 P4 51.6 / P10 59.0도, 진행각 22.5 / 30.7도, 수직 작업각 33.6~40.5 / 46.8~49.1도).
// 짝: 수평 P10<-P4, P11<-P5, P12<-P6, 수직 P9<-P3, P8<-P2, P7<-P1.
// 대칭면은 베이스 XZ 면(Y 뒤집기). 앞판 Base -X 면, 옆판 왼쪽 -Y / 오른쪽 +Y 면이라는 가정(터치센싱과 같음).
// 왼쪽 토치 방향(플랜지 -> 팁, 툴 좌표를 자세로 돌린 것)의 Y 성분만 뒤집은 방향으로, 오른쪽 자세를
// 와이어 끝(TCP) 둘레 최소 회전으로 돌린다. 토치 축 둘레 돌림(롤)은 오른쪽 티칭 그대로라 손목·케이블 변화가 가장 작다.
// 위치(x,y,z)는 그대로. 12-23 로그 대입: P10 10.6도, P7 6.3도 회전, 작업각·진행각이 왼쪽과 같아짐.
// 툴 좌표가 없으면 null. 관절 계산(IK) 확인과 파트 단위 되돌리기는 weldingExecution applyRightMirror.
export const RIGHT_MIRROR_SOURCE: Readonly<Record<string, string>> = {
  p10: 'p4', p11: 'p5', p12: 'p6', p9: 'p3', p8: 'p2', p7: 'p1',
};
export const mirrorTorchFromLeft = <T extends { rx: number; ry: number; rz: number }>(
  rightTcp: T,
  leftTcp: { rx: number; ry: number; rz: number },
  toolOffset: ToolOffsetXYZ | null | undefined,
): { tcp: T; rotDeg: number } | null => {
  if (!toolOffset) return null;
  const r = Math.PI / 180;
  const mat = (o: { rx: number; ry: number; rz: number }) => {
    const cx = Math.cos(o.rx * r), sx = Math.sin(o.rx * r);
    const cy = Math.cos(o.ry * r), sy = Math.sin(o.ry * r);
    const cz = Math.cos(o.rz * r), sz = Math.sin(o.rz * r);
    return [
      [cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx],
      [sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx],
      [-sy, cy * sx, cy * cx],
    ];
  };
  const t = [toolOffset.x, toolOffset.y, toolOffset.z];
  const dir = (M: number[][]) => {
    const v = M.map(row => row[0] * t[0] + row[1] * t[1] + row[2] * t[2]);
    const len = Math.hypot(v[0], v[1], v[2]);
    return len > 1e-6 ? v.map(c => c / len) : null;
  };
  const Rr = mat(rightTcp);
  const vr = dir(Rr);
  const vl = dir(mat(leftTcp));
  if (!vr || !vl) return null;
  const vt = [vl[0], -vl[1], vl[2]];
  const k = [vr[1] * vt[2] - vr[2] * vt[1], vr[2] * vt[0] - vr[0] * vt[2], vr[0] * vt[1] - vr[1] * vt[0]];
  const s = Math.hypot(k[0], k[1], k[2]);
  const c = vr[0] * vt[0] + vr[1] * vt[1] + vr[2] * vt[2];
  if (s < 1e-9) return c > 0 ? { tcp: rightTcp, rotDeg: 0 } : null;
  const [ux, uy, uz] = k.map(v => v / s);
  const K = [[0, -uz, uy], [uz, 0, -ux], [-uy, ux, 0]];
  const KK = K.map(row => [0, 1, 2].map(j => row[0] * K[0][j] + row[1] * K[1][j] + row[2] * K[2][j]));
  const Q = [0, 1, 2].map(i => [0, 1, 2].map(j => (i === j ? 1 : 0) + s * K[i][j] + (1 - c) * KK[i][j]));
  const P = Q.map(row => [0, 1, 2].map(j => row[0] * Rr[0][j] + row[1] * Rr[1][j] + row[2] * Rr[2][j]));
  const ry = Math.asin(Math.max(-1, Math.min(1, -P[2][0]))) / r;
  const rx = Math.atan2(P[2][1], P[2][2]) / r;
  const rz = Math.atan2(P[1][0], P[0][0]) / r;
  return {
    tcp: { ...rightTcp, rx: +rx.toFixed(3), ry: +ry.toFixed(3), rz: +rz.toFixed(3) },
    rotDeg: (Math.atan2(s, c) * 180) / Math.PI,
  };
};
export interface SecondPassSideSettings {
  offsetZ: number;
  liftZ: number;
  current: number | null;
  voltage: number | null;
  speed: number | null;
  weavingType: string | null;
  weaveRange: number | null;
  weaveFreq: number | null;
  // [v1.1.290] 체류(ms). 왼쪽 수평([P4,P5,P6]) 기준. 오른쪽 수평은 1패스처럼 좌우를 바꿔 넣는다
  weaveLeftStay: number | null;
  weaveRightStay: number | null;
  // [v1.1.380] 수평 1패스 위치(mm). 2패스와 같은 방식, 2패스를 안 켜도 적용. 수직에는 안 씀. 이 기기에 저장(아래 save/load)
  // [v1.1.381] 1패스 뒤로는 뺌(사용자 결정 2026-12-21)
  firstOffsetZ?: number;
}
export interface SecondPassSettings {
  left: SecondPassSideSettings;
  right: SecondPassSideSettings;
  // [v1.1.339] 2패스만: 수평 1패스와 수직을 건너뛰고 체크된 수평 한쪽의 2패스만 용접 (사용자 요청 2026-12-02)
  secondPassOnly?: boolean;
  // [v1.1.379] 수직 2패스 (없으면 꺼짐). 아래 addSecondPasses 주석 참고
  vertical?: VerticalSecondPassSettings;
  // [v1.1.396] 수평 2패스 왼쪽·오른쪽 따로 켜기(펜던트 그림 위 체크, 사용자 요청 2026-12-28).
  // 없으면 켜짐: 셀 화면·예전 값은 수평 체크 하나(twoPassHorizontal)로 두 쪽 다.
  leftEnabled?: boolean;
  rightEnabled?: boolean;
}
// [v1.1.379] 수직 2패스 조건. left = 왼쪽 수직(P3->P1), right = 오른쪽 수직(P9->P7). 필드 뜻은 수평과 같고
// offsetZ = 위치(+ 앞판 쪽 / - 옆판 쪽), liftZ = 뒤로(토치 방향). 체류는 왼쪽 수직 기준, 오른쪽은 좌우를 바꿔 넣는다.
export interface VerticalSecondPassSettings {
  enabled: boolean;  // [v1.1.389] 한쪽이라도 켜졌는지(leftEnabled || rightEnabled)
  // [v1.1.389] 쪽별 켜기(사용자 요청 2026-12-23: 블록은 한쪽만 gap 이 큰 경우가 있음). 없으면(예전 값) enabled 를 따름
  leftEnabled?: boolean;
  rightEnabled?: boolean;
  left: SecondPassSideSettings;
  right: SecondPassSideSettings;
  // 2패스만: 1패스·다른 파트를 건너뛰고 체크된 수직 2패스만 (수평 2패스만과 같이 체크하면 둘 다)
  secondPassOnly?: boolean;
}
// [v1.1.335] 2패스 기본값 = 사용자가 왼쪽 수평으로 실험해 정한 값(2026-11-30, 11-27 화면 사진).
// 오른쪽도 같은 값. 체류는 왼쪽 기준 입력이라 오른쪽은 applySecondPassWeave 에서 좌우가 바뀌어 들어간다.
// 우 체류는 0(1패스는 위빙이 없어 '1패스와 같음'으로 두면 안 됨, 사용자).
// [v1.1.337] 사용자 요청으로 왼쪽·오른쪽 모두 새 값(2026-12-02 화면 사진): 위치 -1.8, 뒤로 8,
// 320A/33V/36cpm, 위빙 폭 3.5mm·2Hz, 체류 좌 0·우 0.
// [v1.1.369] 사용자 요청으로 왼쪽·오른쪽 모두 새 값(2026-12-15 화면 사진, 2패스 시험 후): 위치 -1.5, 뒤로 8,
// 330A/33V/34cpm, 평면 삼각파, 위빙 폭 4mm·1.5Hz, 체류 좌 0·우 0.
// [v1.1.381] 기본값 변경(사용자 2026-12-21): 1패스 위치 0 -> -4.5mm. 2패스 위치 -1.5 -> +1mm, 330A/33V/34cpm -> 270A/32V/44cpm, 위빙 폭 4 -> 1mm, 나머지 그대로
// [v1.1.390] 1패스 위치 -4.5 -> -3.8mm (사용자 2026-12-23, 블록 용접 후 결정. 왼·오 같음)
export const DEFAULT_SECOND_PASS_SIDE: SecondPassSideSettings = {
  firstOffsetZ: -3.8,
  offsetZ: 1,
  liftZ: 8,
  current: 270,
  voltage: 32,
  speed: 44,
  weavingType: 'plane_triangle',
  weaveRange: 1,
  weaveFreq: 1.5,
  weaveLeftStay: 0,
  weaveRightStay: 0,
};
export const DEFAULT_SECOND_PASS_SETTINGS: SecondPassSettings = {
  left: DEFAULT_SECOND_PASS_SIDE,
  right: DEFAULT_SECOND_PASS_SIDE,
};
// [v1.1.380] 수평 1패스 위치(사용자 요청 2026-12-21). 2패스 조건 창에서 넣고, 화면을 다시 열어도 유지(브라우저 저장).
// 펜던트는 재부팅 때 autostart.sh 가 브라우저 데이터를 지워 0 으로 돌아간다.
// [v1.1.383] 키 이름 변경: 1.1.380 때(기본 0) 저장해 둔 값이 남아 새 기본값 -4.5mm 가 안 나오는 기기가 있어, 예전 저장값은 안 읽는다
const FIRST_PASS_SHIFT_KEY = 'vot.horizontalFirstPassShift.v2';
const clampMm = (v: unknown, min: number, max: number): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : 0;
};
export const hasFirstPassShift = (s?: SecondPassSettings | null): boolean =>
  !!s && [s.left, s.right].some(x => (x.firstOffsetZ ?? 0) !== 0);
export const saveFirstPassShift = (s: SecondPassSettings): void => {
  try {
    const pick = (x: SecondPassSideSettings) => ({ firstOffsetZ: x.firstOffsetZ ?? 0 });
    localStorage.setItem(FIRST_PASS_SHIFT_KEY, JSON.stringify({ left: pick(s.left), right: pick(s.right) }));
  } catch {
    // 저장 못 해도 이번 화면에서는 적용됨
  }
};
// 펜던트·셀 화면 2패스 설정 초기값: 기본값 + 저장된 1패스 위치
export const loadSecondPassSettingsInitial = (): SecondPassSettings => {
  try {
    const raw = localStorage.getItem(FIRST_PASS_SHIFT_KEY);
    if (!raw) return DEFAULT_SECOND_PASS_SETTINGS;
    const v = JSON.parse(raw);
    const pick = (o: { firstOffsetZ?: unknown } | undefined) => ({
      firstOffsetZ: clampMm(o?.firstOffsetZ, -10, 10),
    });
    return {
      ...DEFAULT_SECOND_PASS_SETTINGS,
      left: { ...DEFAULT_SECOND_PASS_SETTINGS.left, ...pick(v?.left) },
      right: { ...DEFAULT_SECOND_PASS_SETTINGS.right, ...pick(v?.right) },
    };
  } catch {
    return DEFAULT_SECOND_PASS_SETTINGS;
  }
};
// [v1.1.379] 수직 2패스 기본값: 위치·뒤로 0, 조건은 모두 1패스와 같음(시험하며 정할 값)
// [v1.1.385] 기본값 변경(사용자 2026-12-22 화면 사진, 왼·오 같음): 위치 0, 뒤로 4mm, 전류·전압 1패스와 같음,
// 20cpm, 평면 삼각파, 폭 4mm, 1.5Hz, 체류 300/300 (이전: 위치·뒤로 0, 나머지 1패스와 같음)
export const DEFAULT_VERTICAL_SECOND_PASS_SIDE: SecondPassSideSettings = {
  offsetZ: 0,
  liftZ: 4,
  current: null,
  voltage: null,
  speed: 20,
  weavingType: 'plane_triangle',
  weaveRange: 4,
  weaveFreq: 1.5,
  weaveLeftStay: 300,
  weaveRightStay: 300,
};
export const DEFAULT_VERTICAL_SECOND_PASS_SETTINGS: VerticalSecondPassSettings = {
  enabled: false,
  leftEnabled: false,
  rightEnabled: false,
  left: DEFAULT_VERTICAL_SECOND_PASS_SIDE,
  right: DEFAULT_VERTICAL_SECOND_PASS_SIDE,
  secondPassOnly: false,
};
// [v1.1.379] 수직 2패스용 토치 '뒤로' 방향(팁 -> 플랜지)의 수평면(XY) 단위벡터와 앞판 법선(+X)에서의 각도.
// 계산은 torchBackDirXZ 와 같고 투영 면만 XY. 앞판은 Base -X 면, 옆판은 왼쪽 -Y / 오른쪽 +Y 면
// (터치센싱 findDx(-1), 왼쪽 dy 음수·오른쪽 양수). 툴 좌표가 없으면 구석 이등분선(45도)을 쓴다.
// 위치 방향 p 는 뒤로 방향에 직각인 두 방향 중 앞판(-X) 쪽.
// 수직 자세에서 실측 확인 전이다(1.1.379). 시작 때 로그 welding.twoPassVerticalAngle 로 포인트별 각도를 남긴다.
export const torchBackDirXY = (
  tcp: { rx: number; ry: number; rz: number },
  toolOffset: ToolOffsetXYZ | null | undefined,
  side: 'L' | 'R',
): { bx: number; by: number; px: number; py: number; deg: number; fromTool: boolean } => {
  const sy0 = side === 'L' ? 1 : -1;
  let bx = Math.SQRT1_2;
  let by = sy0 * Math.SQRT1_2;
  let fromTool = false;
  if (toolOffset) {
    const r = Math.PI / 180;
    const cx = Math.cos(tcp.rx * r), sx = Math.sin(tcp.rx * r);
    const cy = Math.cos(tcp.ry * r), sy = Math.sin(tcp.ry * r);
    const cz = Math.cos(tcp.rz * r), sz = Math.sin(tcp.rz * r);
    const t = toolOffset;
    const vx = cz * cy * t.x + (cz * sy * sx - sz * cx) * t.y + (cz * sy * cx + sz * sx) * t.z;
    const vy = sz * cy * t.x + (sz * sy * sx + cz * cx) * t.y + (sz * sy * cx - cz * sx) * t.z;
    const len = Math.hypot(vx, vy);
    if (len > 1e-6) {
      bx = -vx / len;
      by = -vy / len;
      fromTool = true;
    }
  }
  let px = -by;
  let py = bx;
  if (px > 0) {
    px = -px;
    py = -py;
  }
  // deg 는 맞는 쪽(왼쪽 +Y, 오른쪽 -Y)으로 벗어난 각도. 반대쪽이면 음수가 돼 시작 전 검사(10~80도)에서 걸린다.
  return { bx, by, px, py, deg: (Math.atan2(sy0 * by, bx) * 180) / Math.PI, fromTool };
};
const applySecondPassWeave = (wp: WeaveParams, s: SecondPassSideSettings, mirror: boolean): WeaveParams => {
  if (s.weaveRange === null && s.weaveFreq === null && s.weaveLeftStay === null && s.weaveRightStay === null) return wp;
  const next: WeaveParams = { ...wp };
  // 오른쪽 수평(mirror)은 입력한 좌/우 체류를 바꿔 넣는다 (1패스 300/0 <-> 0/300 과 같은 방식)
  const leftStay = mirror ? s.weaveRightStay : s.weaveLeftStay;
  const rightStay = mirror ? s.weaveLeftStay : s.weaveRightStay;
  if (leftStay !== null) next.weaveLeftStayTime = leftStay;
  if (rightStay !== null) next.weaveRightStayTime = rightStay;
  if (s.weaveFreq !== null) next.weaveFrequency = s.weaveFreq;
  if (s.weaveRange !== null) {
    const ratio = wp.weaveRange > 0 ? s.weaveRange / wp.weaveRange : 0;
    next.weaveRange = s.weaveRange;
    next.weaveLeftRange = ratio > 0 ? wp.weaveLeftRange * ratio : s.weaveRange / 2;
    next.weaveRightRange = ratio > 0 ? wp.weaveRightRange * ratio : s.weaveRange / 2;
  }
  return next;
};
// [v1.1.379] 수평·수직 2패스를 한 곳에서 붙인다(실행·용접 계속 위치 찾기가 같은 배열을 써야 함).
// 수직 2패스(사용자 요청 2026-12-21): 평소엔 안 쓰고 gap 6mm 이상에서 시험용. 같은 쪽 수직 1패스 바로 뒤.
//   수직 끝(P1/P7) -> 2패스 시작(P3/P9)은 weldingExecution 의 viaHomeToSecondPass(뒤로 빠지기 -> 홈 -> 시작점 접근).
//   아크 트래킹·수직 시작 8mm 내림·크레이터는 1패스와 같다(포인트 id 로 판단). 4파트 구성에서만.
// 2패스만: 수평·수직 각각 체크. 하나라도 체크하면 2패스가 아닌 파트는 모두 건너뛰고,
//   '2패스만'이 체크된 쪽(수평/수직)의 2패스만 한다.
const copyAsSecondPass = (
  part: ExecutablePart,
  s: SecondPassSideSettings,
  mirror: boolean,
  shouldExecute: boolean,
  moveTcp: (tcp: NonNullable<TeachingPoint['tcp']>) => NonNullable<TeachingPoint['tcp']>,
): ExecutablePart => ({
  ...part,
  shouldExecute,
  name: `${part.name} 2패스`,
  savedPoints: part.savedPoints.map(pt => ({
    ...pt,
    name: `${pt.name}(2패스)`,
    joints: null,
    tcp: pt.tcp ? moveTcp(pt.tcp) : pt.tcp,
    weldCurrent: pt.weldCurrent !== null && s.current !== null ? s.current : pt.weldCurrent,
    weldVoltage: pt.weldVoltage !== null && s.voltage !== null ? s.voltage : pt.weldVoltage,
    moveSpeed: s.speed !== null ? s.speed : pt.moveSpeed,
    weavingType: s.weavingType !== null ? s.weavingType : pt.weavingType,
    weaveParams: applySecondPassWeave(pt.weaveParams, s, mirror),
  })),
});
// [v1.1.389] 수직 2패스 쪽별 켜짐
// [v1.1.396] 수평 2패스 쪽별 켜짐(SecondPassSettings.leftEnabled/rightEnabled, 없으면 켜짐). 수평 체크(twoPassHorizontal)와 같이 본다
export const horizontalSideOn = (s: SecondPassSettings | undefined, side: 'left' | 'right'): boolean =>
  (side === 'left' ? s?.leftEnabled : s?.rightEnabled) ?? true;
export const verticalSideOn = (v: VerticalSecondPassSettings | undefined, side: 'left' | 'right'): boolean =>
  !!v?.enabled && ((side === 'left' ? v.leftEnabled : v.rightEnabled) ?? true);
export const addSecondPasses = (
  executableParts: ExecutablePart[],
  horizontalEnabled?: boolean,
  settings?: SecondPassSettings,
  toolOffset?: ToolOffsetXYZ | null,
): ExecutablePart[] => {
  const all = settings ?? DEFAULT_SECOND_PASS_SETTINGS;
  const vertical = all.vertical;
  const verticalEnabled = !!vertical?.enabled && !hasCornerParts();
  // [v1.1.380] 수평 1패스 위치. 2패스는 옮기기 전(원래) 1패스 포인트에서 만든다(2패스 값은 원래 이음 기준).
  const firstShift = hasFirstPassShift(all);
  // [v1.1.382] 수평 각도 맞추기: 툴 좌표가 있으면(실제 용접) 늘 한다. 미리보기(pathFinding)는 툴 좌표가 없어 안 함(배열 길이는 같음)
  const unifyAngle = !!toolOffset;
  if (!horizontalEnabled && !verticalEnabled && !firstShift && !unifyAngle) return executableParts;
  const groups = getPartEnableGroups();
  // [v1.1.339] 2패스만: 1패스 파트는 실행 안 함(shouldExecute false 로 남겨 순서만 유지).
  // 2패스는 1패스 포인트(터치 보정 포함)를 복사해 만들므로 원래 파트의 shouldExecute 로 판단한다.
  const hOnly = !!horizontalEnabled && !!all.secondPassOnly;
  const vOnly = verticalEnabled && !!vertical?.secondPassOnly;
  const anyOnly = hOnly || vOnly;
  const result: ExecutablePart[] = [];
  for (const part of executableParts) {
    const groupIndex = groups.findIndex(g => part.pointIds.every(p => g.includes(p)));
    let firstPart = part;
    const isHorizontal = groupIndex === 0 || groupIndex === 2;
    // [v1.1.382] 수평 시작점(P4 / P10) 티칭 작업각. 1패스 P5·P6(P11·P12)를 이 각도로 맞추고(사용자 결정 2026-12-22, 항상),
    // 2패스도 2패스 각도 칸이 비어 있으면 이 각도로 맞춘다. 와이어 끝 자리는 그대로.
    const startTcp = isHorizontal && unifyAngle ? part.savedPoints.find(pt => pt.tcp)?.tcp : undefined;
    const startDir = startTcp ? torchBackDirXZ(startTcp, toolOffset) : null;
    const startDeg = startDir?.fromTool ? startDir.deg : null;
    const fs = groupIndex === 2 ? all.right : all.left;
    const fo = isHorizontal && firstShift ? clampMm(fs.firstOffsetZ ?? 0, -10, 10) : 0;
    if (isHorizontal && (fo !== 0 || startDeg !== null)) {
      firstPart = {
        ...part,
        savedPoints: part.savedPoints.map(pt => {
          if (!pt.tcp) return pt;
          let tcp = pt.tcp;
          let changed = false;
          if (startDeg !== null && Math.abs(torchBackDirXZ(tcp, toolOffset).deg - startDeg) >= 0.05) {
            const rot = setTorchAngleXZ(tcp, toolOffset, startDeg);
            if (rot) { tcp = rot; changed = true; }
          }
          if (fo !== 0) {
            const d = torchBackDirXZ(tcp, toolOffset);
            tcp = { ...tcp, x: tcp.x - fo * d.bz, z: tcp.z + fo * d.bx };
            changed = true;
          }
          return changed ? { ...pt, joints: null, tcp } : pt;
        }),
      };
    }
    result.push(anyOnly ? { ...firstPart, shouldExecute: false } : firstPart);
    if (!part.shouldExecute) continue;
    // [v1.1.396] 수평도 켠 쪽만(horizontalSideOn)
    if (horizontalEnabled && (groupIndex === 0 || groupIndex === 2) && horizontalSideOn(all, groupIndex === 2 ? 'right' : 'left')) {
      const s = groupIndex === 2 ? all.right : all.left;
      const offsetZ = Number.isFinite(s.offsetZ) ? s.offsetZ : HORIZONTAL_SECOND_PASS_Z_MM;
      const liftZ = Number.isFinite(s.liftZ) ? Math.min(10, Math.max(0, s.liftZ)) : 0;
      // [v1.1.382] 2패스도 시작점(P4/P10) 티칭 각도로 맞춤. 먼저 자세를 돌리고, 위치·뒤로는 돌린 토치 방향 기준
      // [v1.1.383] 2패스 각도 ± 칸은 뺌(기록 claude/two-pass-angle-archive.md)
      const angle = startDeg;
      result.push(copyAsSecondPass(part, s, groupIndex === 2, anyOnly ? hOnly : true, tcp0 => {
        const tcp = angle !== null ? (setTorchAngleXZ(tcp0, toolOffset, angle) ?? tcp0) : tcp0;
        const d = torchBackDirXZ(tcp, toolOffset);
        return {
          ...tcp,
          x: tcp.x - offsetZ * d.bz + liftZ * d.bx,
          z: tcp.z + offsetZ * d.bx + liftZ * d.bz,
        };
      }));
    } else if (verticalEnabled && vertical && (groupIndex === 1 || groupIndex === 3)
      && verticalSideOn(vertical, groupIndex === 3 ? 'right' : 'left')) {
      const s = groupIndex === 3 ? vertical.right : vertical.left;
      const side: 'L' | 'R' = groupIndex === 3 ? 'R' : 'L';
      const offset = Number.isFinite(s.offsetZ) ? Math.min(10, Math.max(-10, s.offsetZ)) : 0;
      const lift = Number.isFinite(s.liftZ) ? Math.min(10, Math.max(0, s.liftZ)) : 0;
      result.push(copyAsSecondPass(part, s, groupIndex === 3, anyOnly ? vOnly : true, tcp => {
        const d = torchBackDirXY(tcp, toolOffset, side);
        return {
          ...tcp,
          x: tcp.x + offset * d.px + lift * d.bx,
          y: tcp.y + offset * d.py + lift * d.by,
        };
      }));
    }
  }
  // [v1.1.346] 1.1.340 순서 변경(수평 1패스 -> 수직 -> 2패스)을 되돌림(사용자 요청 2026-12-04).
  // 다시 수평 1패스 -> 수평 2패스 -> 같은 쪽 수직. 2패스는 위 루프에서 1패스 바로 뒤에 붙는다.
  // weldingExecution 의 viaHomeToSecondPass(수직 끝 -> 2패스 홈 경유)는 수직 2패스(1.1.379)에서 쓰인다.
  return result;
};
// 예전 이름(1.1.285~378). 수직 2패스도 같이 붙는다.
export const addHorizontalSecondPass = addSecondPasses;
export const flattenExecutableParts = (executableParts: ExecutablePart[]): TeachingPoint[] => {
  const result: TeachingPoint[] = [];
  for (const part of executableParts) {
    if (part.shouldExecute) {
      result.push(...part.savedPoints);
    }
  }
  return result;
};
export interface PartBoundaryInfo {
  pointPartIndices: number[];
  partStartIndices: number[];
  partEndIndices: number[];
}
export const getPartBoundaryInfo = (executableParts: ExecutablePart[]): PartBoundaryInfo => {
  const pointPartIndices: number[] = [];
  const partStartIndices: number[] = [];
  const partEndIndices: number[] = [];
  let currentIndex = 0;
  executableParts.forEach((part, partIndex) => {
    if (part.shouldExecute && part.savedPoints.length > 0) {
      partStartIndices.push(currentIndex);
      partEndIndices.push(currentIndex + part.savedPoints.length - 1);
      for (let i = 0; i < part.savedPoints.length; i++) {
        pointPartIndices.push(partIndex);
        currentIndex++;
      }
    }
  });
  return { pointPartIndices, partStartIndices, partEndIndices };
};
export interface UCellData {
  id: number;
  name: string;
  color: string;
}
export interface WeaveParams {
  weaveFrequency: number;
  weaveRange: number;
  weaveLeftRange: number;
  weaveRightRange: number;
  weaveLeftStayTime: number;
  weaveRightStayTime: number;
  weaveCircleRadio: number;
  weaveYawAngle: number;
  weaveRotAngle: number;
}
export const DEFAULT_WEAVE_PARAMS: WeaveParams = {
  weaveFrequency: 2.0,
  weaveRange: 5.0,
  weaveLeftRange: 5.0,
  weaveRightRange: 5.0,
  weaveLeftStayTime: 800,
  weaveRightStayTime: 800,
  weaveCircleRadio: 50,
  weaveYawAngle: 0,
  weaveRotAngle: 0,
};
// 수직 파트(P1~P3, P7~P9) 기본 위빙 — 수직 삼각파
export const VERTICAL_WEAVE_PARAMS: WeaveParams = {
  weaveFrequency: 2.0,
  weaveRange: 3.0,
  weaveLeftRange: 3.0,
  weaveRightRange: 3.0,
  weaveLeftStayTime: 300,
  weaveRightStayTime: 300,
  weaveCircleRadio: 50,
  weaveYawAngle: 0,
  weaveRotAngle: 0,
};
// 좌측 수평 파트(P5~P6) 기본 위빙 — 평면 삼각파
export const HORIZONTAL_LEFT_WEAVE_PARAMS: WeaveParams = {
  weaveFrequency: 2.0,
  weaveRange: 1.5,
  weaveLeftRange: 5.0,
  weaveRightRange: 5.0,
  weaveLeftStayTime: 300,
  weaveRightStayTime: 0,
  weaveCircleRadio: 50,
  weaveYawAngle: 0,
  weaveRotAngle: 0,
};
// 우측 수평 파트(P10~P12) 기본 위빙 — 평면 삼각파(체류 좌우 반전)
export const HORIZONTAL_RIGHT_WEAVE_PARAMS: WeaveParams = {
  weaveFrequency: 2.0,
  weaveRange: 1.5,
  weaveLeftRange: 5.0,
  weaveRightRange: 5.0,
  weaveLeftStayTime: 0,
  weaveRightStayTime: 300,
  weaveCircleRadio: 50,
  weaveYawAngle: 0,
  weaveRotAngle: 0,
};
export interface TeachingPoint {
  id: string;
  name: string;
  order: number;
  tcp: { x: number; y: number; z: number; rx: number; ry: number; rz: number } | null;
  joints: number[] | null;
  isSaved: boolean;
  toolNum: number;
  userNum: number;
  moveSpeed: number;
  velMode: 0 | 1;
  weldVoltage: number | null;
  weldCurrent: number | null;
  weavingType: string | null;
  weaveParams: WeaveParams;
  gap: number;
  posture?: 'vertical' | 'horizontal';  // 자세 (갭 시스템 파라미터 조회용)
  touchDirection: 1 | -1;
  touchBottom: boolean;
  touchOffset: {
    dx: number;
    dy: number;
    dz: number;
  } | null;
}
// 새 작업 생성 시 포인트에 들어가는 기본값 (createInitialTeachingPoints가 그대로 복사).
// moveSpeed = 용접 이동 속도(cm/min).
// v1.1.157: 현장 값으로 갱신.
//   수직(p1~p3, p7~p9) 속도 17 / 250A / 28V
//   수평(p4~p6, p10~p12) 속도 26 / 290A / 32V   (p12는 비어 있던 전류·전압을 같이 채움)
// v1.1.143: 현장 용접 테스트 결과로 정정. 수직 18 / 수평 25 (전류·전압은 수직 300A·28V, 수평 220A·24V)
// v1.1.137의 값(수직 27.5 / 수평 16.7)은 목표 시간에서 역산한 값이었는데,
// 실제 용접 결과 수직/수평이 뒤바뀐 배분이었음이 확인됐다. 위 값은 계산이 아니라
// 실제로 비드가 제대로 나온 조건이다.
// v1.1.130에서 WELD_BATCH_SPEED_SCALE을 0.431로 바로잡은 뒤로 이 숫자가 실제 cm/min과
// 일치한다. 임의로 올리면 그대로 과속이 되므로 실측 없이 바꾸지 말 것.
// (p12는 예전에 '종료점'으로 설계돼 혼자 50이었으나, 현장에서는 정상 용접 포인트로 쓰므로
//  같은 파트인 p10/p11과 동일하게 맞춤.)
// [v1.1.245] 위빙 타입 기본값을 전 포인트 평면 삼각파(plane_triangle)로 (사용자 요청 2026-10-13).
// 수직 포인트(P1~P3, P7~P9)도 같다. 위빙 폭·체류(weaveParams)는 종전 값 그대로다.
export const UCELL_POINT_DEFINITIONS: Omit<
  TeachingPoint,
  'tcp' | 'joints' | 'isSaved' | 'touchOffset'
>[] = [
  {
    id: 'home',
    name: 'Home',
    order: 0,
    toolNum: 3,
    userNum: 0,
    moveSpeed: 50,
    velMode: 1,
    weldVoltage: null,
    weldCurrent: null,
    weavingType: null,
    weaveParams: { ...DEFAULT_WEAVE_PARAMS },
    gap: 0,
    touchDirection: 1,
    touchBottom: false,
  },
  {
    id: 'p1',
    name: 'P1 (좌측 상단)',
    order: 1,
    toolNum: 3,
    userNum: 0,
    moveSpeed: 16,
    velMode: 1,
    weldVoltage: 28,
    weldCurrent: 250,
    weavingType: 'plane_triangle',
    weaveParams: { ...VERTICAL_WEAVE_PARAMS },
    gap: 0,
    touchDirection: 1,
    touchBottom: true,
  },
  {
    id: 'p2',
    name: 'P2 (좌측 중간)',
    order: 2,
    toolNum: 3,
    userNum: 0,
    moveSpeed: 16,
    velMode: 1,
    weldVoltage: 28,
    weldCurrent: 250,
    weavingType: 'plane_triangle',
    weaveParams: { ...VERTICAL_WEAVE_PARAMS },
    gap: 0,
    touchDirection: 1,
    touchBottom: false,
  },
  {
    id: 'p3',
    name: 'P3 (좌측 하단)',
    order: 3,
    toolNum: 3,
    userNum: 0,
    moveSpeed: 16,
    velMode: 1,
    weldVoltage: 28,
    weldCurrent: 250,
    weavingType: 'plane_triangle',
    weaveParams: { ...VERTICAL_WEAVE_PARAMS },
    gap: 0,
    touchDirection: 1,
    touchBottom: false,
  },
  {
    // [v1.1.352] 수평 1패스 새 작업 기본값 260A/28V/45cpm·위빙 없음 (사용자 요청 2026-12-08, 12-02 시험값). 2패스 위빙은 2패스 창 값.
    id: 'p4',
    name: 'P4 (하단 좌측 시작)',
    order: 4,
    toolNum: 3,
    userNum: 0,
    moveSpeed: 45,
    velMode: 1,
    weldVoltage: 28,
    weldCurrent: 260,
    weavingType: 'none',
    weaveParams: { ...HORIZONTAL_LEFT_WEAVE_PARAMS },
    gap: 0,
    touchDirection: 1,
    touchBottom: false,
  },
  {
    id: 'p5',
    name: 'P5 (하단 좌측 중간)',
    order: 5,
    toolNum: 3,
    userNum: 0,
    moveSpeed: 45,
    velMode: 1,
    weldVoltage: 28,
    weldCurrent: 260,
    weavingType: 'none',
    weaveParams: { ...HORIZONTAL_LEFT_WEAVE_PARAMS },
    gap: 0,
    touchDirection: 1,
    touchBottom: false,
  },
  {
    id: 'p6',
    name: 'P6 (하단 우측)',
    order: 6,
    toolNum: 3,
    userNum: 0,
    moveSpeed: 45,
    velMode: 1,
    weldVoltage: 28,
    weldCurrent: 260,
    weavingType: 'none',
    weaveParams: { ...HORIZONTAL_LEFT_WEAVE_PARAMS },
    gap: 0,
    touchDirection: -1,
    touchBottom: false,
  },
  {
    id: 'p7',
    name: 'P7 (우측 상단)',
    order: 7,
    toolNum: 3,
    userNum: 0,
    moveSpeed: 16,
    velMode: 1,
    weldVoltage: 28,
    weldCurrent: 250,
    weavingType: 'plane_triangle',
    weaveParams: { ...VERTICAL_WEAVE_PARAMS },
    gap: 0,
    touchDirection: -1,
    touchBottom: false,
  },
  {
    id: 'p8',
    name: 'P8 (우측 중간)',
    order: 8,
    toolNum: 3,
    userNum: 0,
    moveSpeed: 16,
    velMode: 1,
    weldVoltage: 28,
    weldCurrent: 250,
    weavingType: 'plane_triangle',
    weaveParams: { ...VERTICAL_WEAVE_PARAMS },
    gap: 0,
    touchDirection: -1,
    touchBottom: false,
  },
  {
    id: 'p9',
    name: 'P9 (우측 하단)',
    order: 9,
    toolNum: 3,
    userNum: 0,
    moveSpeed: 16,
    velMode: 1,
    weldVoltage: 28,
    weldCurrent: 250,
    weavingType: 'plane_triangle',
    weaveParams: { ...VERTICAL_WEAVE_PARAMS },
    gap: 0,
    touchDirection: -1,
    touchBottom: false,
  },
  {
    id: 'p10',
    name: 'P10 (하단 우측 시작)',
    order: 10,
    toolNum: 3,
    userNum: 0,
    moveSpeed: 45,
    velMode: 1,
    weldVoltage: 28,
    weldCurrent: 260,
    weavingType: 'none',
    weaveParams: { ...HORIZONTAL_RIGHT_WEAVE_PARAMS },
    gap: 0,
    touchDirection: -1,
    touchBottom: false,
  },
  {
    id: 'p11',
    name: 'P11 (하단 우측 중간)',
    order: 11,
    toolNum: 3,
    userNum: 0,
    moveSpeed: 45,
    velMode: 1,
    weldVoltage: 28,
    weldCurrent: 260,
    weavingType: 'none',
    weaveParams: { ...HORIZONTAL_RIGHT_WEAVE_PARAMS },
    gap: 0,
    touchDirection: -1,
    touchBottom: false,
  },
  {
    id: 'p12',
    name: 'P12 (하단 중앙)',
    order: 12,
    toolNum: 3,
    userNum: 0,
    moveSpeed: 45,
    velMode: 1,
    weldVoltage: 28,
    weldCurrent: 260,
    weavingType: 'none',
    weaveParams: { ...HORIZONTAL_RIGHT_WEAVE_PARAMS },
    gap: 0,
    touchDirection: -1,
    touchBottom: false,
  },
];
export const WEAVING_TYPE_OPTIONS = [
  { value: 'none', label: '없음', code: -1 },
  { value: 'plane_triangle', label: '평면 삼각파', code: 0 },
  { value: 'vertical_l_triangle', label: '수직 L형 삼각파', code: 1 },
  { value: 'circle_cw', label: '원형 (시계방향)', code: 2 },
  { value: 'circle_ccw', label: '원형 (반시계방향)', code: 3 },
  { value: 'plane_sine', label: '평면 사인파', code: 4 },
  { value: 'vertical_l_sine', label: '수직 L형 사인파', code: 5 },
  { value: 'vertical_triangle', label: '수직 삼각파', code: 6 },
  { value: 'vertical_sine', label: '수직 사인파', code: 7 },
];
export const HEIGHT_OPTIONS = [
  { value: 475, label: '475mm' },
  { value: 500, label: '500mm' },
  { value: 550, label: '550mm' },
];
export const NORMAL_CELLS: UCellData[] = [
  { id: 1, name: 'U-cell (1번)', color: 'from-cyan-500 to-blue-600' },
  { id: 2, name: 'U-cell (2번)', color: 'from-cyan-500 to-blue-600' },
  { id: 3, name: 'U-cell (3번)', color: 'from-cyan-500 to-blue-600' },
  { id: 4, name: 'U-cell (4번)', color: 'from-cyan-500 to-blue-600' },
  { id: 5, name: 'U-cell (5번)', color: 'from-cyan-500 to-blue-600' },
];
export const COLLAR_PLATE_CELLS: UCellData[] = [
  { id: 6, name: 'Collar (1번)', color: 'from-orange-500 to-red-600' },
  { id: 7, name: 'Collar (2번)', color: 'from-orange-500 to-red-600' },
  { id: 8, name: 'Collar (3번)', color: 'from-orange-500 to-red-600' },
  { id: 9, name: 'Collar (4번)', color: 'from-orange-500 to-red-600' },
];
export const createInitialTeachingPoints = (): TeachingPoint[] => {
  return UCELL_POINT_DEFINITIONS.map(
    def =>
      ({
        ...def,
        tcp: null,
        joints: null,
        isSaved: false,
        touchOffset: null,
      }) as TeachingPoint,
  );
};
export const UNIFIED_COLOR = '#6B7280';
interface SimpleViewProps {
  width: number;
  height: number;
  thickness: number;
  className: string;
}
export const UCellSimpleView: React.FC<SimpleViewProps> = ({ width, height, thickness, className }) => (
  <div className={`flex items-center justify-center ${className}`}>
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="drop-shadow-lg">
      <rect x="0" y="0" width={thickness} height={height} fill={UNIFIED_COLOR} className="transition-colors duration-200" />
      <rect x={width - thickness} y="0" width={thickness} height={height} fill={UNIFIED_COLOR} className="transition-colors duration-200" />
      <rect x="0" y={height - thickness} width={width} height={thickness} fill={UNIFIED_COLOR} className="transition-colors duration-200" />
      <rect x="2" y="2" width={thickness - 4} height={height - thickness - 2} fill="rgba(255,255,255,0.1)" />
      <rect x={width - thickness + 2} y="2" width={thickness - 4} height={height - thickness - 2} fill="rgba(255,255,255,0.1)" />
      <rect x="2" y={height - thickness + 2} width={width - 4} height={thickness - 4} fill="rgba(255,255,255,0.1)" />
    </svg>
  </div>
);
interface Normal3ViewProps {
  scaledWidth: number;
  scaledHeight: number;
  strokeWidth: number;
  className: string;
}
export const UCellNormal3View: React.FC<Normal3ViewProps> = ({ scaledWidth, scaledHeight, strokeWidth, className }) => (
  <div className={`flex items-center justify-center ${className}`}>
    <svg
      width={scaledWidth}
      height={scaledHeight}
      viewBox="0 0 460 420"
      className="drop-shadow-lg"
      style={{ '--unified-color': UNIFIED_COLOR, '--stroke-width': strokeWidth } as React.CSSProperties}
    >
      <line x1="104" y1="40" x2="104" y2="270" stroke="var(--unified-color)" strokeWidth="var(--stroke-width)" vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeLinejoin="round" />
      <line x1="356" y1="40" x2="356" y2="270" stroke="var(--unified-color)" strokeWidth="var(--stroke-width)" vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M104 270 Q 180 270 170 335" stroke="var(--unified-color)" strokeWidth="var(--stroke-width)" vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <path d="M356 270 Q 280 270 290 335" stroke="var(--unified-color)" strokeWidth="var(--stroke-width)" vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <line x1="170" y1="335" x2="290" y2="335" stroke="var(--unified-color)" strokeWidth="var(--stroke-width)" vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  </div>
);
interface CollarPlateViewProps {
  thickness: number;
}
export const CollarPlateSvg: React.FC<CollarPlateViewProps> = ({ thickness }) => (
  <>
    <line x1={thickness / 2} y1="0" x2={thickness / 2} y2="300" stroke={UNIFIED_COLOR} strokeWidth={thickness} strokeLinecap="round" />
    <line x1={400 - thickness / 2} y1="0" x2={400 - thickness / 2} y2="300" stroke={UNIFIED_COLOR} strokeWidth={thickness} strokeLinecap="round" />
    <line x1="0" y1={300 - thickness / 2} x2="400" y2={300 - thickness / 2} stroke={UNIFIED_COLOR} strokeWidth={thickness} strokeLinecap="round" />
    <line x1={thickness + 220} y1="100" x2={thickness + 220} y2="300" stroke={UNIFIED_COLOR} strokeWidth={thickness} strokeLinecap="round" />
    <line x1={thickness + 220} y1="100" x2={400 - thickness - 0} y2="100" stroke={UNIFIED_COLOR} strokeWidth={thickness} strokeLinecap="round" />
  </>
);
interface DefaultUCellSvgProps {
  thickness: number;
}
export const DefaultUCellSvg: React.FC<DefaultUCellSvgProps> = ({ thickness }) => (
  <>
    <rect x="0" y="0" width={thickness} height={300} fill={UNIFIED_COLOR} className="transition-colors duration-200" />
    <rect x={400 - thickness} y="0" width={thickness} height={300} fill={UNIFIED_COLOR} className="transition-colors duration-200" />
    <rect x="0" y={300 - thickness} width={400} height={thickness} fill={UNIFIED_COLOR} className="transition-colors duration-200" />
    <rect x="2" y="2" width={thickness - 4} height={300 - thickness - 2} fill="rgba(255,255,255,0.1)" />
    <rect x={400 - thickness + 2} y="2" width={thickness - 4} height={300 - thickness - 2} fill="rgba(255,255,255,0.1)" />
    <rect x="2" y={300 - thickness + 2} width={400 - 4} height={thickness - 4} fill="rgba(255,255,255,0.1)" />
  </>
);
