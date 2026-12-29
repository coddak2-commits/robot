import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useTeachingPoints, useRobotControl, useSchematicCalculations, useJobManagement, useWeldingOperations, usePathTracking, usePathVisualization, useWeldingHandlers, useTouchOffsetRestore } from '../UcellSelect/hooks';
import { UnifiedWorkspaceCanvas, UCellConfig } from '../UcellSelect/components';
import { paramApi, Posture, deviationApi } from '../../lib/gapApi';
import { pulseWireFeed, stopAllWireFeed, wireFeedDurationMs, WIRE_STOP_FAILED_MESSAGE, getTeachingJobs, createLogger } from '../../lib';
import { readLastJobId, writeLastJobId } from '../../lib/lastJob';
import { setOperationBusy, OPERATION_BUSY_MESSAGE } from '../../lib/operationBusy';
import { getRobotError, resetRobotError, connectRobotSDK, getWeldingPartOrder } from '../../lib/robotApi/index';
import { getAlarmGuide } from '../../lib/robotAlarmGuide';
import { setWeldingPartOrder, hasCornerParts, loadSecondPassSettingsInitial, SecondPassSettings, findPartsWithoutTouch, touchRequiredMessage, WEAVING_TYPE_OPTIONS, VERTICAL_WEAVE_PARAMS, HORIZONTAL_LEFT_WEAVE_PARAMS, HORIZONTAL_RIGHT_WEAVE_PARAMS, horizontalSideOn, verticalSideOn, DEFAULT_VERTICAL_SECOND_PASS_SETTINGS } from '../UcellSelect';
import { TwoPassControl, VerticalTwoPassControl } from '../UcellSelect/components/TwoPassControl';
import { RequireRole, useGapAuth } from '../../contexts/gapAuth';
import { useAlert } from '../../contexts';
import { playSaveOkBeep, playErrorBeep } from '../../lib/audio';
import { CameraCaptureButton } from '../UcellSelect/components/CameraCaptureButton';
import { UcellReferenceButton } from '../UcellSelect/components/UcellReferenceButton';
import { FourPointControl } from '../UcellSelect/components/FourPointControl';
import { autoCaptureBeforeWeld, collectPointGaps } from '../../lib/cameraApi';

const CELL_CONFIG: UCellConfig = {
  type: 'normal',
  cellName: 'U-cell (1번)',
  width: 550,
  height: 550,
  thickness: 20,
};

const STEP_OPTIONS = [1.0, 5.0, 25.0]; // v1.1.178: 와이어 조정 화면(/gap/wire-inching)과 동일하게 맞춤

// [v1.1.228] 모서리 파트(P4->P3, P10->P9)를 세그먼트로 추가한다.
// 갭은 세그먼트 startId 포인트에 저장되므로 모서리 갭은 P4/P10 에 들어간다.
// 수평은 P5-P6 / P11-P12 로 줄어든다(시작점이 모서리로 옮겨갔다).
// 모서리 구간은 20mm 라 라벨이 수직 2-3 과 겹친다. offset 으로 벽 쪽으로 밀어둔다.
// [v1.1.237] 모서리는 P3->P4, P9->P10(위->아래)로 돈다. 라벨만 방향에 맞췄다.
// 갭은 그대로 P4/P10 에 저장한다. 모서리 파트의 조건 포인트가 P4/P10 이다.
const SEGMENTS: { key: string; startId: string; endId: string; label: string; offsetX?: number; offsetY?: number }[] = [
  // [v1.1.362] 수직은 박스 한 칸 (위/아래 따로 넣던 1.1.348 기능 뺌). 값은 P2/P8 에 저장(종전 아래 박스 자리), 박스는 P2/P8 옆.
  // [v1.1.368] 박스가 P2/P8 동그라미를 가려서 위치만 P2~P3 / P8~P9 사이(종전 아래 박스 자리)로. 값은 그대로 startId(P2/P8)에 저장.
  { key: 'p1-p3', startId: 'p2', endId: 'p3', label: '1-3', offsetX: -25 },
  { key: 'p4-p3', startId: 'p4', endId: 'p3', label: '3-4', offsetX: -70 },
  { key: 'p5-p6', startId: 'p5', endId: 'p6', label: '5-6', offsetY: 85 },
  { key: 'p7-p9', startId: 'p8', endId: 'p9', label: '7-9', offsetX: 25 },
  { key: 'p10-p9', startId: 'p10', endId: 'p9', label: '9-10', offsetX: 70 },
  { key: 'p11-p12', startId: 'p11', endId: 'p12', label: '11-12', offsetY: 85 },
];

// [v1.1.243] 4파트(227 이전) 구성의 세그먼트. 수평은 시작점(P4/P10)에 갭을 저장한다.
const SEGMENTS_4PART: typeof SEGMENTS = [
  // [v1.1.362] 수직은 박스 한 칸 (위/아래 따로 넣던 1.1.348 기능 뺌). 값은 P2/P8 에 저장(종전 아래 박스 자리), 박스는 P2/P8 옆.
  // [v1.1.368] 박스가 P2/P8 동그라미를 가려서 위치만 P2~P3 / P8~P9 사이(종전 아래 박스 자리)로. 값은 그대로 startId(P2/P8)에 저장.
  { key: 'p1-p3', startId: 'p2', endId: 'p3', label: '1-3', offsetX: -25 },
  { key: 'p4-p6', startId: 'p4', endId: 'p6', label: '4-6', offsetY: 85 },
  { key: 'p7-p9', startId: 'p8', endId: 'p9', label: '7-9', offsetX: 25 },
  { key: 'p10-p12', startId: 'p10', endId: 'p12', label: '10-12', offsetY: 85 },
];
const getSegments = () => (hasCornerParts() ? SEGMENTS : SEGMENTS_4PART);

// 파트별 "패스(skip)" 체크박스 배치 (U-셀 안쪽)
const PART_CHECKBOXES: { partIdx: number; refPoint: string; offsetX?: number; offsetY?: number }[] = [
  // v1.1.178: 중앙 허브(폭 300~340, 화면 중앙)와 겹치지 않도록 벽 가까이로 옮김.
  { partIdx: 0, refPoint: 'p5', offsetY: -35 },
  { partIdx: 1, refPoint: 'p2', offsetX: 65 },
  { partIdx: 2, refPoint: 'p11', offsetY: -35 },
  { partIdx: 3, refPoint: 'p8', offsetX: -65 },
];

// 파트별 대표 gap 소스 매핑
// 파트 실행 순서상 사용될 gap을 어느 세그먼트에서 가져올지 (수직 파트는 세그먼트 2개 평균)
// [v1.1.228] 모서리 파트 2개 추가. 수평 대표 갭 소스는 P4/P10 -> P5/P11 로 옮겨간다.
// 주의: 아래 points 는 '이 파라미터를 적용할 포인트' 목록이고, findIndex 로 먼저
// 걸리는 항목이 이긴다. 모서리 파트의 끝점 P3/P9 는 수직 파트의 시작점이기도 한데,
// weldingExecution 은 파트 파라미터를 그 파트 '첫 포인트'에서 읽으므로 P3/P9 에는
// 반드시 수직 파라미터가 들어가야 한다. 그래서 모서리 항목에서 P3/P9 를 빼고,
// 수직 항목을 모서리보다 앞에 둔다. 순서를 바꾸면 수직 전체가 모서리 조건으로 돈다.
// (여기 순서는 파라미터 매핑용이고 실행 순서는 welding_part_order 가 정한다.)
// [v1.1.237] 모서리 파트가 [P3,P4] 로 바뀌었지만 이 표는 그대로 맞다. 모서리 조건은
// P4/P10 에서 읽고(getPartConditionPointId), P3/P9 는 수직 조건 그대로다.
const PART_GAP_MAP: { points: string[]; gapPoints: string[] }[] = [
  { points: ['p5', 'p6'], gapPoints: ['p5'] },             // 수평 좌 - 세그먼트 p5-p6
  { points: ['p3', 'p2', 'p1'], gapPoints: ['p2'] },       // 수직 좌 - 박스 1-3 (P2 저장, v1.1.362)
  { points: ['p4'], gapPoints: ['p4'] },                   // 모서리 좌 - 세그먼트 p4-p3
  { points: ['p11', 'p12'], gapPoints: ['p11'] },          // 수평 우 - 세그먼트 p11-p12
  { points: ['p9', 'p8', 'p7'], gapPoints: ['p8'] },       // 수직 우 - 박스 7-9 (P8 저장, v1.1.362)
  { points: ['p10'], gapPoints: ['p10'] },                 // 모서리 우 - 세그먼트 p10-p9
];

// [v1.1.243] 4파트(227 이전) 구성. 수평 대표 갭은 시작점 P4/P10.
const PART_GAP_MAP_4PART: typeof PART_GAP_MAP = [
  { points: ['p4', 'p5', 'p6'], gapPoints: ['p4'] },        // 수평 좌 - 세그먼트 p4-p6
  { points: ['p3', 'p2', 'p1'], gapPoints: ['p2'] },       // 수직 좌 - 박스 1-3 (P2 저장, v1.1.362)
  { points: ['p10', 'p11', 'p12'], gapPoints: ['p10'] },   // 수평 우 - 세그먼트 p10-p12
  { points: ['p9', 'p8', 'p7'], gapPoints: ['p8'] },       // 수직 우 - 박스 7-9 (P8 저장, v1.1.362)
];
const getPartGapMap = () => (hasCornerParts() ? PART_GAP_MAP : PART_GAP_MAP_4PART);
const log_pendant = createLogger('pendant');

// v1.1.176: 캔버스 크기를 창 크기에 맞춰 계산한다(펜던트 1024x600 대응).
// 아래 값은 최대 크기이고, 창이 작으면 그만큼 줄어든다. 오버레이(갭 입력, 패스 체크박스)는
// worldToCanvas가 캔버스 크기를 인자로 받으므로 자동으로 따라 움직인다.
const MAX_CANVAS_W = 1100;
const MAX_CANVAS_H = 800;
const MIN_CANVAS_W = 440;
const MIN_CANVAS_H = 400;
// [v1.1.271] 170 -> 220. 1.1.269 에서 도크 폭을 180 으로 키워(+패딩·여백 약 210) 우측 갭 박스가 도크와 겹쳤다.
const DOCK_RESERVE = 220; // 우측 용접 실행 도크가 차지하는 폭
const BOUNDS = { minX: -420, maxX: 420, minY: -420, maxY: 420 }; // v1.1.187: 여백 확보와 U셀 크기 절충
const worldToCanvas = (p: { x: number; y: number }, cw: number, ch: number) => ({
  x: (p.x - BOUNDS.minX) * (cw / (BOUNDS.maxX - BOUNDS.minX)),
  y: ch - (p.y - BOUNDS.minY) * (ch / (BOUNDS.maxY - BOUNDS.minY)),
});

const getPosture = (pointId: string): Posture => {
  const m = pointId.match(/^p(\d+)$/i);
  if (!m) return 'vertical';
  const n = Number(m[1]);
  // [v1.1.228] 4/10 추가. 모서리 파트(P4->P3, P10->P9)는 수직선을 타는 용접이라
  // 갭 파라미터도 수직 테이블을 조회해야 한다. 수평 시작점은 P5/P11 로 옮겨갔다.
  // [v1.1.243] 4파트 구성에서는 P4/P10 이 수평 시작점이라 228 이전처럼 수평으로 본다.
  const verticalIds = hasCornerParts() ? [1, 2, 3, 4, 7, 8, 9, 10] : [1, 2, 3, 7, 8, 9];
  if (verticalIds.includes(n)) return 'vertical';
  return 'horizontal';
};


type RealAlert = { id: string; type: 'error' | 'warning' | 'info'; message: string; timestamp: string; action?: string };

const fetchRealAlerts = async (): Promise<RealAlert[]> => {
  const alerts: RealAlert[] = [];
  try {
    const err = await getRobotError();
    if (err?.has_error) {
      // [v1.1.304] 코드만 나오던 것을 이름 + 조치로
      const g = getAlarmGuide(err.main_code, err.sub_code);
      alerts.push({
        id: `robot-err-${err.main_code}-${err.sub_code}`,
        type: 'error',
        message: `로봇 오류 ${err.main_code}-${err.sub_code}: ${g.name}`,
        action: g.action,
        timestamp: new Date().toISOString(),
      });
    }
  } catch {}
  if (typeof localStorage !== 'undefined' && localStorage.getItem('gap_token')) {
    try {
      const devs = await deviationApi.listRecent(10);
      devs.forEach(d => {
        const type: RealAlert['type'] = d.level >= 3 ? 'error' : d.level === 2 ? 'warning' : 'info';
        alerts.push({
          id: `dev-${d.id}`,
          type,
          message: `편차 [L${d.level}] ${d.point_code ?? '-'} ${d.field_name}: 지시 ${d.command_value} → 실측 ${d.actual_value} (${Number(d.deviation_pct).toFixed(1)}%)`,
          timestamp: d.created_at,
        });
      });
    } catch {}
  }
  return alerts.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
};

const PendantInner: React.FC = () => {
  const { show: showAlert } = useAlert();
  const {
    teachingPoints,
    saveCurrentPositionToPoint,
    updatePointSpeed,
    updatePointWeldParams,
    updatePointGap,
    updatePointWeaveParams,
    updatePointWeavingType,
    updatePointTouchOffset,
    clearAllTouchOffsets,
    loadPointsFromJob,
  } = useTeachingPoints();

  const { teachingRobotState, isRobotMoving, moveToPoint, startTeachingPolling, stopTeachingPolling } = useRobotControl();

  const { currentJobId, jobList, fetchJobList, loadJob, saveJob, overwriteJob, isSavingJob } = useJobManagement();
  // [v1.1.343] 화면을 새로 열었을 때 저장된 터치 보정값을 확인창으로 되살린다
  useTouchOffsetRestore(currentJobId, teachingPoints, updatePointTouchOffset);
  const {
    isWelding,
    isTouchSensing,
    currentPointIndex,
    currentPointId,
    currentPointTotal,
    startWelding,
    stopWelding,
    startTouchSensing,
    stopTouchSensing,
  } = useWeldingOperations();
  const [jobPickerOpen, setJobPickerOpen] = useState(false);
  // v1.1.176: 창 크기에 맞춘 캔버스 크기
  const [viewport, setViewport] = useState({ w: window.innerWidth, h: window.innerHeight });
  useEffect(() => {
    const onResize = () => setViewport({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  // v1.1.179: 좁은 화면(폭 1200 미만 또는 높이 700 미만)에서는 허브를 U셀 위에 겹치지 않고
  // 왼쪽 열로 뺀다. U셀 안쪽이 비어 파트 체크박스/갭 입력과 겹치지 않는다.
  const compact = viewport.w < 1200 || viewport.h < 700;
  const hubReserve = 0; // v1.1.180: 허브를 다시 U셀 중앙에 둔다(좌측 열 배치 취소)
  const canvasW = Math.max(MIN_CANVAS_W, Math.min(MAX_CANVAS_W, viewport.w - DOCK_RESERVE - hubReserve - 24));
  const canvasH = Math.max(MIN_CANVAS_H, Math.min(MAX_CANVAS_H, viewport.h - 24));
  // 오버레이 오프셋은 1100x800 기준 픽셀값이므로 캔버스가 줄면 같은 비율로 줄인다.
  const offScaleX = Math.max(0.6, canvasW / MAX_CANVAS_W);
  const offScaleY = Math.max(0.6, canvasH / MAX_CANVAS_H);
  const OVERLAY_MARGIN = 14;
  // 그려진 U셀 사각형의 캔버스 좌표 (CELL_CONFIG 기준, 중앙 정렬)
  const cellLeftX = ((-CELL_CONFIG.width / 2) - BOUNDS.minX) * (canvasW / (BOUNDS.maxX - BOUNDS.minX));
  const cellRightX = ((CELL_CONFIG.width / 2) - BOUNDS.minX) * (canvasW / (BOUNDS.maxX - BOUNDS.minX));
  const cellBottomY = canvasH - ((-CELL_CONFIG.height / 2) - BOUNDS.minY) * (canvasH / (BOUNDS.maxY - BOUNDS.minY));
  const cellTopY = canvasH - ((CELL_CONFIG.height / 2) - BOUNDS.minY) * (canvasH / (BOUNDS.maxY - BOUNDS.minY));
  const cellMidY = (cellTopY + cellBottomY) / 2;
  const partCheckboxPos = (partIdx: number) => {
    const w = cellRightX - cellLeftX;
    switch (partIdx) {
      case 0: return { x: cellLeftX + w * 0.28, y: cellBottomY - 40 }; // 하단 좌측 (p4-p6)
      case 1: return { x: cellLeftX + 58, y: cellMidY }; // 좌측 수직 (p1-p3)
      case 2: return { x: cellLeftX + w * 0.72, y: cellBottomY - 40 }; // 하단 우측 (p10-p12)
      default: return { x: cellRightX - 58, y: cellMidY }; // 우측 수직 (p7-p9)
    }
  };
  const clampX = (x: number) => Math.min(canvasW - OVERLAY_MARGIN, Math.max(OVERLAY_MARGIN, x));
  const clampY = (y: number) => Math.min(canvasH - OVERLAY_MARGIN, Math.max(OVERLAY_MARGIN, y));
  const currentJobName = jobList.find(j => j.id === currentJobId)?.name ?? null;
  const savedCount = teachingPoints.filter(p => p.id !== 'home' && p.isSaved).length;
  const openJobPicker = async () => {
    await fetchJobList();
    setJobPickerOpen(true);
  };
  const pickJob = async (jobId: number) => {
    const result = await loadJob(jobId);
    if (result) loadPointsFromJob(result.points);
    setJobPickerOpen(false);
  };
  // [v1.1.307] 마지막으로 연 작업 자동 로드. 용접부 선택 화면과 같은 저장 값(vot.lastJobId)을 쓴다.
  // 저장된 번호가 없거나 그 작업에 포인트가 없으면 포인트 있는 최신 작업을 연다. 화면이 열릴 때 한 번만.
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
        if (!target) return;
        const result = await loadJob(target.id);
        if (result) loadPointsFromJob(result.points);
      } catch {
        // 실패하면 지금처럼 '작업 불러오기'로 직접 고른다.
      }
    };
    loadLastJob();
  }, [fetchJobList, loadJob, loadPointsFromJob]);
  // 현재 작업이 바뀔 때마다 번호를 저장한다 (불러오기, 새로 저장 모두 포함).
  useEffect(() => {
    if (currentJobId != null) writeLastJobId(currentJobId);
  }, [currentJobId]);
  // [v1.1.372] 용접 시작 버튼 두 번 눌림 막기 (11-17 15:48 두 번 시작). 카메라 촬영·gap 조회 동안은
  // isWelding 이 아직 false 라 버튼이 살아 있었다. 누르는 즉시 잠그고, 용접이 끝나거나 실패하면 푼다.
  const startingRef = useRef(false);
  const [starting, setStarting] = useState(false);
  // [v1.1.307] 용접·터치센싱 중에는 메뉴·로그아웃으로 나가지 못하게 한다.
  // [v1.1.372] 용접 시작 준비(카메라 촬영·gap 조회) 중도 포함.
  const operationBusy = isWelding || isTouchSensing || starting;
  useEffect(() => {
    setOperationBusy(operationBusy);
  }, [operationBusy]);
  useEffect(() => () => setOperationBusy(false), []);
  const warnIfBusy = (): boolean => {
    if (!operationBusy) return false;
    showAlert(OPERATION_BUSY_MESSAGE, { type: 'warning' });
    return true;
  };
  // [v1.1.220] 작업 저장. 펜던트에는 불러오기만 있고 저장이 없어서, 여기서 포인트를
  // 다시 잡아도 DB에 남길 방법이 없었다. 작업을 불러온 상태면 덮어쓰기/새로 저장을
  // 고르게 하고, 고른 작업이 없으면 바로 새 작업으로 저장한다.
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const openSaveDialog = () => {
    if (savedCount === 0) {
      showAlert('저장된 포인트가 없습니다. 포인트를 먼저 교시하세요.', { type: 'warning' });
      return;
    }
    if (currentJobId == null) {
      void doSaveAsNew();
      return;
    }
    setSaveModalOpen(true);
  };
  const doSaveAsNew = async () => {
    setSaveModalOpen(false);
    // 펜던트는 터치 전용이라 이름 입력이 번거롭다. saveJob의 기본 이름(작업_날짜시간)을 쓴다.
    const ok = await saveJob(teachingPoints, CELL_CONFIG.type, 1, CELL_CONFIG.height, CELL_CONFIG.width);
    if (ok) {
      playSaveOkBeep();
      showAlert('새 작업으로 저장했습니다', { type: 'success' });
    } else {
      playErrorBeep();
      showAlert('작업 저장 실패', { type: 'error' });
    }
  };
  const doOverwrite = async () => {
    setSaveModalOpen(false);
    if (currentJobId == null) return;
    const name = currentJobName ?? `작업_${currentJobId}`;
    const ok = await overwriteJob(currentJobId, teachingPoints, CELL_CONFIG.type, 1, CELL_CONFIG.height, CELL_CONFIG.width, name);
    if (ok) {
      playSaveOkBeep();
      showAlert(`'${name}'에 덮어썼습니다`, { type: 'success' });
    } else {
      playErrorBeep();
      showAlert('덮어쓰기 실패', { type: 'error' });
    }
  };
  const {
    pathHistory: trackingPathHistory,
    currentPosition: trackingCurrentPosition,
    isTracking,
    startTracking,
    stopTracking,
    clearPath: clearTrackingPath,
  } = usePathTracking();

  const MANUAL_SPEED_FOR_WELD = 40;

  // [v1.1.222] dryRun / partEnabled 선언을 useWeldingHandlers 호출 위로 올렸다.
  // 원래는 아래쪽(약 367행)에 선언돼 있어서 훅에 상수를 넣을 수밖에 없었고,
  // 그 결과 '용접 계속'이 Dry Run 체크와 파트 패스 체크박스를 둘 다 무시했다.
  const [dryRun, setDryRun] = useState(false);
  // [v1.1.285] 수평 2패스 체크 (체크 시에만 수평 파트마다 +Z 5mm 로 한 번 더)
  const [twoPass, setTwoPass] = useState(false);
  // [v1.1.286] 2패스 수동 조건 (DB 없음)
  // [v1.1.380] 저장된 수평 1패스 위치·뒤로를 불러온다
  const [twoPassSettings, setTwoPassSettings] = useState<SecondPassSettings>(loadSecondPassSettingsInitial);
  const [partEnabled, setPartEnabled] = useState<[boolean, boolean, boolean, boolean]>([true, true, true, true]);
  const partWeldEnabledMap = useMemo(
    () => ({ 0: partEnabled[0], 1: partEnabled[1], 2: partEnabled[2], 3: partEnabled[3] }),
    [partEnabled],
  );
  // [v1.1.396] 2패스 켜기는 그림 위 파트별 체크, 조건 창은 관리자만(사용자 요청 2026-12-28).
  // 실행 도크에 2패스 체크·조건이 쌓여 용접 시작 버튼이 밀렸다. 작업자는 체크와 '2패스만'만 쓴다.
  const { isAdmin } = useGapAuth();
  const hSideOn = (side: 'left' | 'right') => twoPass && horizontalSideOn(twoPassSettings, side);
  const vSideOn = (side: 'left' | 'right') => verticalSideOn(twoPassSettings.vertical, side);
  const anySecondPass = hSideOn('left') || hSideOn('right') || vSideOn('left') || vSideOn('right');
  const secondPassOnlyOn = (twoPass && !!twoPassSettings.secondPassOnly)
    || (!!twoPassSettings.vertical?.enabled && !!twoPassSettings.vertical?.secondPassOnly);
  // 수평은 twoPass(한쪽이라도) + leftEnabled/rightEnabled, 수직은 vertical 의 쪽별 값.
  // 다 끄면 2패스만도 같이 끈다(TwoPassControl 과 같은 규칙).
  const setPassSide = (isH: boolean, side: 'left' | 'right', on: boolean) => {
    if (isH) {
      const l = side === 'left' ? on : hSideOn('left');
      const r = side === 'right' ? on : hSideOn('right');
      const any = l || r;
      setTwoPass(any);
      setTwoPassSettings(s => ({ ...s, leftEnabled: l, rightEnabled: r, secondPassOnly: any ? s.secondPassOnly : false }));
    } else {
      setTwoPassSettings(s => {
        const v = s.vertical ?? DEFAULT_VERTICAL_SECOND_PASS_SETTINGS;
        const l = side === 'left' ? on : verticalSideOn(v, 'left');
        const r = side === 'right' ? on : verticalSideOn(v, 'right');
        const any = l || r;
        return { ...s, vertical: { ...v, enabled: any, leftEnabled: l, rightEnabled: r, secondPassOnly: any ? v.secondPassOnly : false } };
      });
    }
  };
  // '2패스만'은 켜진 쪽(수평/수직)에 같이 건다. 켜진 2패스 말고는 1패스를 포함해 모두 안 한다(addSecondPasses)
  const setSecondPassOnly = (on: boolean) => {
    setTwoPassSettings(s => ({
      ...s,
      secondPassOnly: twoPass ? on : false,
      vertical: s.vertical ? { ...s.vertical, secondPassOnly: s.vertical.enabled ? on : false } : s.vertical,
    }));
  };

  const {
    handleStartTouchSensing,
    handleGlobalEmergencyStop,
  } = useWeldingHandlers({
    teachingPoints,
    teachingRobotState,
    simulationMode: false,
    dryRunMode: dryRun,
    manualMoveSpeed: MANUAL_SPEED_FOR_WELD,
    autoTouchSensing: false,
    partWeldEnabled: partWeldEnabledMap,
    twoPassHorizontal: twoPass,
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
    wsClearPathHistory: () => {},
  });

  const homePoint = teachingPoints.find(p => p.id === 'home');
  const homeSaved = !!homePoint?.isSaved;
  const [, setPartOrderVersion] = useState(0);
  // [v1.1.231] 화면에 들어올 때 DB 파트 구성을 먼저 읽어 둔다.
  // setWeldingPartOrder 는 그동안 startWelding 안에서만 불렸다. 그래서 용접을 한 번
  // 돌리기 전에는 getWeldingParts() 가 DEFAULT_WELDING_PARTS(구 4파트)를 돌려줬고,
  // 거기에 기대는 UI 가 전부 옛 묶음으로 동작했다.
  // 2026-10-08 현장: P10 에서 '블록 적용'을 눌렀더니 P10·P11·P12 가 같이 바뀌었다.
  // 새 구성의 모서리 우 파트는 [P10,P9] 인데, 구 4파트의 [P10,P11,P12] 가 잡힌 것이다.
  // 블록 적용·블록 이름이 영향을 받는다. 실행 경로는 startWelding 이 직접 읽으므로
  // 무사했다.
  useEffect(() => {
    let cancelled = false;
    getWeldingPartOrder()
      .then(order => {
        if (cancelled || order.length === 0) return;
        setWeldingPartOrder(order.map(o => ({ part_name: o.part_name, points: o.points })));
        // [v1.1.243] 세그먼트·갭 매핑이 파트 구성에 따라 바뀌므로 다시 그린다.
        setPartOrderVersion(v => v + 1);
      })
      .catch(() => { /* 읽기 실패 시 기본 4파트로 동작한다 */ });
    return () => { cancelled = true; };
  }, []);
  const [homeSaveFlash, setHomeSaveFlash] = useState<'success' | 'error' | null>(null);
  useEffect(() => {
    if (!homeSaveFlash) return;
    const timer = setTimeout(() => setHomeSaveFlash(null), 2000);
    return () => clearTimeout(timer);
  }, [homeSaveFlash]);
  const [teachSaveFlash, setTeachSaveFlash] = useState<{ pointId: string; status: 'success' | 'error' } | null>(null);
  useEffect(() => {
    if (!teachSaveFlash) return;
    const timer = setTimeout(() => setTeachSaveFlash(null), 2000);
    return () => clearTimeout(timer);
  }, [teachSaveFlash]);

  const handleSaveHome = async () => {
    try {
      await saveCurrentPositionToPoint('home');
      playSaveOkBeep();
      setHomeSaveFlash('success');
      showAlert('홈 위치 저장됨', { type: 'success' });
    } catch (e: any) {
      playErrorBeep();
      setHomeSaveFlash('error');
      showAlert(`홈 저장 실패: ${e.message}`, { type: 'error' });
    }
  };

  const handleMoveHome = () => {
    if (!homePoint || !homeSaved) return;
    moveToPoint(homePoint, { overrideSpeed: 50 });
  };

  const { getSchematicPosition, fiveMMPoints } = useSchematicCalculations({
    selectedWidth: CELL_CONFIG.width,
    selectedHeight: CELL_CONFIG.height,
    teachingPoints,
  });
  // [v1.1.354] 터치센싱·용접 중 로봇 위치를 캔버스에 표시 (Cell 화면과 같은 방식, 사용자 요청 2026-12-08)
  const { robotPathHistory, currentRobotPosition } = usePathVisualization({
    isTracking,
    trackingPathHistory,
    trackingCurrentPosition,
    wsPathHistory: [],
    wsRobotState: null,
    fiveMMPoints,
  });

  useEffect(() => {
    startTeachingPolling();
    return () => stopTeachingPolling();
  }, [startTeachingPolling, stopTeachingPolling]);

  const [needsReconnectAttention, setNeedsReconnectAttention] = useState(false);
  const [reconnectPanelOpen, setReconnectPanelOpen] = useState(false);
  const [isReconnecting, setIsReconnecting] = useState(false);
  const [lastAttemptAt, setLastAttemptAt] = useState<Date | null>(null);
  const disconnectedSinceRef = useRef<number | null>(null);
  const RECONNECT_ATTENTION_DELAY_MS = 3000;
  useEffect(() => {
    const connected = teachingRobotState?.connected;
    if (connected) {
      disconnectedSinceRef.current = null;
      setNeedsReconnectAttention(false);
      return;
    }
    if (disconnectedSinceRef.current === null) {
      disconnectedSinceRef.current = Date.now();
    }
    const elapsed = Date.now() - disconnectedSinceRef.current;
    if (elapsed >= RECONNECT_ATTENTION_DELAY_MS) {
      setNeedsReconnectAttention(true);
    } else {
      const timer = setTimeout(() => setNeedsReconnectAttention(true), RECONNECT_ATTENTION_DELAY_MS - elapsed);
      return () => clearTimeout(timer);
    }
  }, [teachingRobotState?.connected]);
  useEffect(() => {
    if (!needsReconnectAttention) setReconnectPanelOpen(false);
  }, [needsReconnectAttention]);
  const handleManualReconnect = async () => {
    setIsReconnecting(true);
    try {
      await connectRobotSDK();
    } catch {
    } finally {
      setLastAttemptAt(new Date());
      setIsReconnecting(false);
    }
  };

  const weldPoints = useMemo(() => teachingPoints.filter(pt => pt.id !== 'home').map(pt => {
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
  }), [teachingPoints, getSchematicPosition]);

  const [gapEditSeg, setGapEditSeg] = useState<{ startId: string; label: string } | null>(null);
  const [gapEditValue, setGapEditValue] = useState<string>('');
  const [teachPointId, setTeachPointId] = useState<string | null>(null);
  const [teachBusy, setTeachBusy] = useState(false);
  const [thickness] = useState<number>(() => {
    const v = typeof localStorage !== 'undefined' ? localStorage.getItem('gap_thickness_mm') : null;
    return v ? Number(v) : 20;
  });

  const [alerts, setAlerts] = useState<RealAlert[]>([]);
  const [alertsOpen, setAlertsOpen] = useState(false);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      const a = await fetchRealAlerts();
      if (alive) setAlerts(a);
    };
    load();
    const i = setInterval(load, 5000);
    return () => { alive = false; clearInterval(i); };
  }, []);
  const errorCount = alerts.filter(a => a.type === 'error').length;
  const warningCount = alerts.filter(a => a.type === 'warning').length;

  const [stepMm, setStepMm] = useState<number>(1.0);
  const [busy, setBusy] = useState(false);
  const [lastAction, setLastAction] = useState<string>('');
  const ioType = 0;

  const startStop = async (direction: 'forward' | 'reverse', amountMm: number) => {
    const label = direction === 'forward' ? '밀기' : '당기기';
    setBusy(true);
    setLastAction(`${direction === 'forward' ? '▶' : '◀'} ${label} ${amountMm}mm 진행 중 (${wireFeedDurationMs(amountMm)}ms)...`);
    const result = await pulseWireFeed(direction, amountMm, ioType);
    if (result.ok) {
      setLastAction(`✓ ${label} ${amountMm}mm 완료`);
    } else if (!result.stopped) {
      showAlert(WIRE_STOP_FAILED_MESSAGE, { type: 'error' });
      setLastAction('✗ 정지 실패');
    } else {
      showAlert(`실패: ${result.error ?? '송급 시작 실패'}`, { type: 'error' });
      setLastAction('✗ 실패');
    }
    setBusy(false);
  };

  // [v1.1.398] gap 조회를 시작·계속이 같이 쓰도록 따로 뺐다(동작은 1.1.397 시작과 같음).
  // 파트별 gap 박스로 DB 조회 -> 파트 내 모든 포인트에 전류·전압·속도·위빙 적용(화면 상태에도) -> 로그.
  const lookupGapParams = async (mode: 'start' | 'continue') => {
    // 파트별 gap → 파라미터 조회
    const partGapMap = getPartGapMap();
    // [v1.1.362] 1.1.348 수직 위/아래 박스 따로 조회(중간 조건 변경)는 뺐다 (사용자 결정 2026-12-11).
    // 파트마다 gap 박스 하나(수직 P2/P8, 수평 P4/P10 등)로 한 번 조회해서 끝까지 같은 값.
    const lookups = await Promise.all(partGapMap.map(async pg => {
      const gaps = pg.gapPoints.map(id => teachingPoints.find(x => x.id === id)?.gap ?? 0);
      const gap = gaps.reduce((a, b) => a + b, 0) / gaps.length;
      try {
        const res = await paramApi.lookup({
          posture: getPosture(pg.gapPoints[0]),
          gap,
          thickness,
          material: 'SS400',
          joint: 'fillet',
        });
        return { pg, res, gap };
      } catch (e: any) {
        return { pg, res: null, gap, err: e };
      }
    }));

    // 조회 결과를 파트 내 모든 포인트에 적용
    // [v1.1.342] 위빙 폭·좌/우 체류도 DB 값으로 (사용자 요청 2026-12-03).
    // [v1.1.352] 위빙 사용·형태·주파수도 DB 값으로 (사용자 요청 2026-12-07). 위빙 사용(weave_enabled) 0 이면 위빙 없음
    // (수평 1패스. 2패스 위빙은 2패스 창 값). 체류는 왼쪽 기준 값이고, 오른쪽 수평은 좌/우를 바꿔 넣는다
    // (기본값 300/0 <-> 0/300, 2패스 창과 같은 방식). 수직은 양쪽 같은 값.
    // DB 형태 번호가 목록에 없거나 숫자가 아니면 그 포인트의 위빙은 포인트 값 그대로 둔다.
    type DbWeaveParam = {
      weave_enabled: boolean | number; weave_type: number; weave_freq_hz: number;
      weave_range_mm: number; weave_left_dwell_ms: number; weave_right_dwell_ms: number;
    };
    const isRightHorizontal = (pg: (typeof partGapMap)[number]) =>
      getPosture(pg.gapPoints[0]) === 'horizontal' && pg.points.some(id => ['p10', 'p11', 'p12'].includes(id));
    const baseWeave = (id: string) => {
      if (getPosture(id) === 'vertical') return VERTICAL_WEAVE_PARAMS;
      return ['p10', 'p11', 'p12'].includes(id) ? HORIZONTAL_RIGHT_WEAVE_PARAMS : HORIZONTAL_LEFT_WEAVE_PARAMS;
    };
    const dbWeave = (pt: (typeof teachingPoints)[number], param: DbWeaveParam, mirror: boolean) => {
      const enabled = param.weave_enabled === true || Number(param.weave_enabled) === 1;
      if (!enabled) return { weavingType: 'none', weaveParams: null };
      const opt = WEAVING_TYPE_OPTIONS.find(o => o.code >= 0 && o.code === Number(param.weave_type));
      const freq = Number(param.weave_freq_hz);
      const range = Number(param.weave_range_mm);
      const left = Number(param.weave_left_dwell_ms);
      const right = Number(param.weave_right_dwell_ms);
      if (!opt || ![freq, range, left, right].every(Number.isFinite)) return null;
      return {
        weavingType: opt.value,
        weaveParams: {
          ...(pt.weaveParams ?? baseWeave(pt.id)),
          weaveFrequency: freq,
          weaveRange: range,
          weaveLeftStayTime: mirror ? right : left,
          weaveRightStayTime: mirror ? left : right,
        },
      };
    };
    const weaveById: Record<string, ReturnType<typeof dbWeave>> = {};
    const updated = teachingPoints.map(pt => {
      const idx = partGapMap.findIndex(p => p.points.includes(pt.id));
      if (idx < 0) return pt;
      const res = lookups[idx]?.res;
      if (!res?.param) return pt;
      const weave = dbWeave(pt, res.param, isRightHorizontal(partGapMap[idx]));
      weaveById[pt.id] = weave;
      return {
        ...pt,
        weldCurrent: Number(res.param.current_a),
        weldVoltage: Number(res.param.voltage_v),
        moveSpeed: Number(res.param.speed_cpm),
        ...(weave ? { weavingType: weave.weavingType } : {}),
        ...(weave?.weaveParams ? { weaveParams: weave.weaveParams } : {}),
      };
    });
    // state에도 반영 (UI/재실행 대비)
    updated.forEach(pt => {
      const idx = partGapMap.findIndex(p => p.points.includes(pt.id));
      const param = idx < 0 ? null : lookups[idx]?.res?.param;
      if (!param) return;
      updatePointWeldParams(pt.id, Number(pt.weldVoltage), Number(pt.weldCurrent));
      updatePointSpeed(pt.id, Number(pt.moveSpeed));
      const weave = weaveById[pt.id];
      if (weave) {
        updatePointWeavingType(pt.id, weave.weavingType);
        if (weave.weaveParams) updatePointWeaveParams(pt.id, weave.weaveParams);
      }
    });

    // [v1.1.392] 파트별 gap 과 조회된 조건을 로그로 남긴다(사용자 요청 2026-12-24).
    // 12-23 블록에서 수직 왼 14 / 오 16cpm 차이의 출처(P2·P8 gap)를 로그로 확인할 수 없었다.
    const lookupLog = lookups.map(({ pg, res, gap, err }: any) => {
      const p = res?.param;
      const part = pg.points.map((id: string) => id.toUpperCase()).join('-');
      const gapBox = pg.gapPoints.map((id: string) => id.toUpperCase()).join('/');
      if (!p) {
        return {
          part, gapBox, gap, thickness, ok: false,
          text: `${part} (gap ${gapBox} ${gap}mm): 조회 실패 - ${err?.message ?? res?.warning ?? '조건 없음'}`,
        };
      }
      const kind = res.matched
        ? `정확 행 id ${p.id}`
        : res.fallback_level === 1
          ? `보간(기준 id ${p.id})`
          : res.fallback_level === 2
            ? `두께 ${Number(p.thickness_mm)}mm 행 id ${p.id}`
            : `폴백 ${res.fallback_level}`;
      const weaveOn = p.weave_enabled === true || Number(p.weave_enabled) === 1;
      const weave = weaveOn
        ? `위빙 형태 ${p.weave_type} ${Number(p.weave_freq_hz)}Hz 폭 ${Number(p.weave_range_mm)} 체류 ${Number(p.weave_left_dwell_ms)}/${Number(p.weave_right_dwell_ms)}`
        : '위빙 없음';
      return {
        part, gapBox, gap, thickness, ok: true, kind,
        rowGap: Number(p.gap_mm), rowThickness: Number(p.thickness_mm),
        current: Number(p.current_a), voltage: Number(p.voltage_v), speed: Number(p.speed_cpm),
        weave, warning: res.warning ?? null,
        text: `${part} (gap ${gapBox} ${gap}mm, 두께 ${thickness}): ${kind}, ${Number(p.current_a)}A ${Number(p.voltage_v)}V ${Number(p.speed_cpm)}cpm, ${weave}`,
      };
    });
    log_pendant.info(
      'pendant.paramLookup',
      `용접 조건 조회${mode === 'continue' ? '(용접 계속)' : ''}${dryRun ? '(드라이런)' : ''}: ${lookupLog.map(l => l.text).join(' / ')}`,
      { mode, parts: lookupLog.map(({ text, ...rest }) => rest) },
    );

    const missing = lookups.filter(l => !l.res?.param);
    if (missing.length) {
      showAlert(`파라미터 조회 실패: ${missing.length}개 파트 (gap 없음/미매칭)`, { type: 'warning' });
    }
    return updated;
  };

  const startWithGapLookup = async () => {
    if (isWelding || isRobotMoving || startingRef.current) return;
    startingRef.current = true;
    setStarting(true);
    try {
      await runStartWithGapLookup();
    } finally {
      startingRef.current = false;
      setStarting(false);
    }
  };
  const runStartWithGapLookup = async () => {
    if (isWelding || isRobotMoving) return;
    // [v1.1.307] 실제 용접은 터치 보정이 있어야 시작한다 (화면을 나갔다 오면 보정값이 없다).
    if (!dryRun) {
      const missing = findPartsWithoutTouch(teachingPoints, partWeldEnabledMap);
      if (missing.length > 0) {
        showAlert(touchRequiredMessage(missing), { type: 'warning', title: '터치센싱 필요' });
        return;
      }
    }
    try {
      // [v1.1.284] 실제 용접 시작 직전 카메라 자동 촬영 (카메라 연결 시에만, 실패해도 용접 진행)
      if (!dryRun) {
        try {
          await autoCaptureBeforeWeld({
            job_id: currentJobId,
            job_name: currentJobName,
            part_gaps: collectPointGaps(teachingPoints),
          });
        } catch {
          // 무시
        }
      }
      const updated = await lookupGapParams('start');

      clearTrackingPath();
      startTracking(!dryRun);
      const currentJob = jobList.find(j => j.id === currentJobId);
      try {
        const partWeldEnabled = partWeldEnabledMap;
        // [v1.1.221] 3번째 인자(simMode)에 false가 박혀 있어서 Dry Run을 켜도 아크가 나갔다.
        // weldingExecution.ts의 아크 점화 조건은 simMode만 본다(798행 hasWelding && !simMode).
        // options.isDryRun은 로그 이름/경로추적/갭검증에만 쓰이고 아크를 막지 않는다.
        // UcellSelect는 simulationMode || dryRunMode를 넘기고 있었는데 펜던트만 빠져 있었다.
        await startWelding(updated, teachingRobotState, dryRun, currentJobId ?? undefined, currentJob?.name, {
          partWeldEnabled,
          isDryRun: dryRun,
          twoPassHorizontal: twoPass,
          twoPassSettings,
        });
      } finally {
        stopTracking();
      }
    } catch (e: any) {
      showAlert(`용접 시작 실패: ${e.response?.data?.detail || e.message}`, { type: 'error' });
    }
  };

  // [v1.1.398] 펜던트 '용접 계속'도 gap 으로 조건을 조회한다(사용자 요청 2026-12-29).
  // 예전에는 훅의 handleContinueWelding 이 화면에 들고 있던 포인트 값으로 이어서 해서, 화면을 새로 열고
  // 바로 '계속'하면 작업에 저장된 예전 값으로, gap 박스를 바꾼 뒤엔 이전 조회 값으로 용접했다.
  // 이어서 하는 방식(가까운 위치부터)·터치 보정 확인·드라이런·파트 제외·2패스는 훅의 계속과 같다.
  const continueWithGapLookup = async () => {
    if (isWelding || isRobotMoving || startingRef.current) return;
    startingRef.current = true;
    setStarting(true);
    try {
      await runContinueWithGapLookup();
    } finally {
      startingRef.current = false;
      setStarting(false);
    }
  };
  const runContinueWithGapLookup = async () => {
    if (isWelding || isRobotMoving) return;
    const currentTcp = teachingRobotState?.tcp;
    if (!currentTcp || currentTcp.length < 3) {
      showAlert('로봇 TCP 위치를 가져올 수 없습니다.', { type: 'error' });
      return;
    }
    if (!dryRun) {
      const missing = findPartsWithoutTouch(teachingPoints, partWeldEnabledMap);
      if (missing.length > 0) {
        showAlert(touchRequiredMessage(missing), { type: 'warning', title: '터치센싱 필요' });
        return;
      }
    }
    try {
      const updated = await lookupGapParams('continue');
      startTracking(!dryRun);
      const currentJob = jobList.find(j => j.id === currentJobId);
      try {
        await startWelding(updated, teachingRobotState, dryRun, currentJobId ?? undefined, currentJob?.name, {
          startFromClosest: true,
          currentTcp,
          manualMoveSpeed: MANUAL_SPEED_FOR_WELD,
          isDryRun: dryRun,
          partWeldEnabled: partWeldEnabledMap,
          twoPassHorizontal: twoPass,
          twoPassSettings,
        });
      } finally {
        stopTracking();
      }
    } catch (e: any) {
      showAlert(`용접 계속 실패: ${e.response?.data?.detail || e.message}`, { type: 'error' });
    }
  };

  const wireStopAll = async () => {
    if (await stopAllWireFeed(ioType)) {
      setLastAction('■ 정지됨');
    } else {
      showAlert(WIRE_STOP_FAILED_MESSAGE, { type: 'error' });
      setLastAction('✗ 정지 실패');
    }
  };

  return (
    <div className="pd-root" style={{ minHeight: '100vh', background: '#0d1220', color: '#fff', position: 'relative', overflow: 'hidden' }}>
      {/* [v1.1.269] 장갑 끼고 누를 수 있게 포인트 번호 원을 키운다(기본 r12/14px -> r18/18px). */}
      <style>{'.pd-root .wp-circle { r: 18px; } .pd-root .wp-num { font-size: 18px; }'}</style>
      <div style={{ position: 'relative', width: '100%', height: '100vh', boxSizing: 'border-box', paddingRight: DOCK_RESERVE, paddingLeft: hubReserve, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ position: 'relative', width: canvasW, height: canvasH }}>
        <UnifiedWorkspaceCanvas
          ucellConfig={CELL_CONFIG}
          workspaceConfig={{ bounds: BOUNDS, showGrid: true, gridSpacing: 100 }}
          weldPoints={weldPoints}
          onWeldPointClick={pt => setTeachPointId(pt.id)}
          ucellWidth={CELL_CONFIG.width}
          ucellHeight={CELL_CONFIG.height}
          canvasWidth={canvasW}
          canvasHeight={canvasH}
          animated
          /* [v1.1.371] 실행 순서 index 대신 진행 중 포인트 id 로 하이라이트(2패스·전환 포함 순서와 화면 목록이 달라 어긋났음) */
          currentPointId={isWelding ? currentPointId : null}
          showDimensions={false}
          pathHistory={robotPathHistory}
          currentPosition={isTracking ? currentRobotPosition : undefined}
        />

        {/* 세그먼트별 갭 입력 오버레이 */}
        {getSegments().map(seg => {
          const a = getSchematicPosition(seg.startId);
          const b = getSchematicPosition(seg.endId);
          const mid = worldToCanvas({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, canvasW, canvasH);
          const left = clampX(mid.x + (seg.offsetX ?? 0) * offScaleX);
          // [v1.1.271] 하단 갭 박스(높이 약 40px)가 화면 아래로 잘려 105 -> 85, 위아래 여백도 박스 반 높이(28)로.
          const top = Math.min(canvasH - 28, Math.max(28, mid.y + (seg.offsetY ?? 0) * offScaleY));
          const pt = teachingPoints.find(p => p.id === seg.startId);
          const g = pt?.gap ?? 0;
          const dec = () => updatePointGap(seg.startId, Math.max(0, g - 1));
          const inc = () => updatePointGap(seg.startId, Math.min(8, g + 1)); // [v1.1.386] 최대 6 -> 8
          return (
            <div key={seg.key} style={{
              position: 'absolute', left, top, transform: 'translate(-50%, -50%)', transformOrigin: 'center',
              // [v1.1.269] 갭 박스 확대(장갑 터치): 0.7배 축소 제거, -/+ 10px -> 32px
              // [v1.1.270] 우측 실행 도크와 겹쳐 좌우만 줄임: -/+ 폭 32 -> 22(높이 34 유지), 숫자 폭 36 -> 24, 간격 4 -> 1
              display: 'flex', alignItems: 'center', gap: 1,
              background: 'rgba(15, 23, 42, 0.95)', border: '1px solid #334155', borderRadius: 8, padding: '3px 2px',
              zIndex: 5,
            }}>
              <button onClick={dec} disabled={g <= 0}
                style={{ width: 22, height: 34, boxSizing: 'border-box', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: '#1e293b', color: '#fff', border: 'none', borderRadius: 6, overflow: 'visible', cursor: g <= 0 ? 'not-allowed' : 'pointer', fontSize: 20, fontWeight: 'bold', opacity: g <= 0 ? 0.4 : 1, padding: 0, lineHeight: 1 }}
              >−</button>
              <button onClick={() => { setGapEditSeg({ startId: seg.startId, label: seg.label }); setGapEditValue(String(g)); }}
                style={{ minWidth: 24, textAlign: 'center', fontSize: 22, lineHeight: 1, fontWeight: 'bold', background: 'transparent', color: '#fff', border: 'none', cursor: 'pointer', padding: 0 }}
              >{g}</button>
              <button onClick={inc} disabled={g >= 8}
                style={{ width: 22, height: 34, boxSizing: 'border-box', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: '#1e293b', color: '#fff', border: 'none', borderRadius: 6, overflow: 'visible', cursor: g >= 8 ? 'not-allowed' : 'pointer', fontSize: 20, fontWeight: 'bold', opacity: g >= 8 ? 0.4 : 1, padding: 0, lineHeight: 1 }}
              >+</button>
            </div>
          );
        })}

        {/* 파트별 패스 체크박스 */}
        {PART_CHECKBOXES.map(pc => {
          // v1.1.182: 티칭 좌표 기준이면 U셀 그림과 어긋나 벽에 겹친다.
          // 그려진 U셀 사각형을 기준으로 배치한다(좌/우 벽 안쪽, 바닥 위).
          const pos = partCheckboxPos(pc.partIdx);
          const left = clampX(pos.x);
          const top = clampY(pos.y);
          const enabled = partEnabled[pc.partIdx];
          const toggle = () => setPartEnabled(prev => {
            const next = [...prev] as [boolean, boolean, boolean, boolean];
            next[pc.partIdx] = !next[pc.partIdx];
            return next;
          });
          return (
            <div key={pc.partIdx} onClick={toggle} style={{
              position: 'absolute', left, top, transform: 'translate(-50%, -50%)',
              display: 'flex', alignItems: 'center', gap: 5,
              padding: '4px 10px',
              background: enabled ? 'rgba(34, 197, 94, 0.3)' : 'rgba(107, 114, 128, 0.3)',
              border: `1.5px solid ${enabled ? '#22c55e' : '#6b7280'}`,
              borderRadius: 4, cursor: 'pointer', userSelect: 'none', zIndex: 5,
              fontSize: 12, fontWeight: 'bold',
              color: enabled ? '#22c55e' : '#9ca3af',
            }}>
              <span style={{
                width: 14, height: 14, borderRadius: 2, boxSizing: 'border-box',
                background: enabled ? '#22c55e' : 'transparent',
                border: `1.5px solid ${enabled ? '#22c55e' : '#9ca3af'}`,
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              }}>
                {enabled && (
                  <svg width="10" height="10" viewBox="0 0 10 10">
                    <path d="M1.5 5 L4 7.5 L8.5 2.5" stroke="white" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                )}
              </span>
              {/* [v1.1.396] '패스' -> '제외' (2패스와 헷갈리지 않게, 사용자 요청 2026-12-28) */}
              <span>{enabled ? '용접' : '제외'}</span>
            </div>
          );
        })}
        {/* [v1.1.396] 파트별 2패스 체크. 수평은 파트 체크 바깥쪽 옆, 수직은 파트 체크 아래.
            그 파트를 제외하면 흐리게 보인다(파트를 제외하면 2패스도 안 함). */}
        {PART_CHECKBOXES.map(pc => {
          const pos = partCheckboxPos(pc.partIdx);
          const isH = pc.partIdx === 0 || pc.partIdx === 2;
          const side: 'left' | 'right' = pc.partIdx >= 2 ? 'right' : 'left';
          const dx = pc.partIdx === 0 ? -78 : pc.partIdx === 2 ? 78 : 0;
          const dy = isH ? 0 : 32;
          const left = clampX(pos.x + dx * offScaleX);
          const top = clampY(pos.y + dy * offScaleY);
          const on = isH ? hSideOn(side) : vSideOn(side);
          const partOn = partEnabled[pc.partIdx];
          return (
            <div key={`2p-${pc.partIdx}`} onClick={() => { if (!isWelding) setPassSide(isH, side, !on); }} style={{
              position: 'absolute', left, top, transform: 'translate(-50%, -50%)',
              display: 'flex', alignItems: 'center', gap: 5,
              padding: '4px 10px',
              background: on ? 'rgba(59, 130, 246, 0.35)' : 'rgba(107, 114, 128, 0.3)',
              border: `1.5px solid ${on ? '#3b82f6' : '#6b7280'}`,
              borderRadius: 4, cursor: isWelding ? 'not-allowed' : 'pointer', userSelect: 'none', zIndex: 5,
              fontSize: 12, fontWeight: 'bold',
              color: on ? '#93c5fd' : '#9ca3af', opacity: partOn ? 1 : 0.45,
            }}>
              <span style={{
                width: 14, height: 14, borderRadius: 2, boxSizing: 'border-box',
                background: on ? '#3b82f6' : 'transparent',
                border: `1.5px solid ${on ? '#3b82f6' : '#9ca3af'}`,
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              }}>
                {on && (
                  <svg width="10" height="10" viewBox="0 0 10 10">
                    <path d="M1.5 5 L4 7.5 L8.5 2.5" stroke="white" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                )}
              </span>
              <span>2패스</span>
            </div>
          );
        })}
        </div>

        {/* 중앙 통합 허브 (U-셀 내부) */}
        <div style={{
          position: 'absolute',
          top: '50%',
          left: `calc(50% - ${DOCK_RESERVE / 2}px)`,
          transform: compact ? 'translate(-50%, -72%)' : 'translate(-50%, -55%)',
          width: compact ? 'min(250px, calc(100vw - 320px))' : 'min(340px, calc(100vw - 200px))',
          maxHeight: '96vh', overflowY: 'auto',
          background: 'rgba(15, 23, 42, 0.85)', backdropFilter: 'blur(6px)',
          border: '1px solid #334155', borderRadius: 14, padding: compact ? 4 : 16, zIndex: 10,
          display: 'flex', flexDirection: 'column', gap: compact ? 2 : 12,
        }}>
          {/* 진행 상황 (용접 중) */}
          {isWelding && (
            <div>
              <div style={{ fontSize: 12, color: '#94a3b8', marginBottom: 4, display: 'flex', justifyContent: 'space-between' }}>
                <span>진행 중</span>
                <span style={{ color: '#86efac', fontWeight: 'bold' }}>
                  {currentPointIndex + 1} / {currentPointTotal > 0 ? currentPointTotal : savedCount}
                </span>
              </div>
              <div style={{ height: 8, background: '#020617', borderRadius: 4, overflow: 'hidden' }}>
                <div style={{
                  width: `${(currentPointTotal > 0 ? currentPointTotal : savedCount) > 0 ? Math.min(100, ((currentPointIndex + 1) / (currentPointTotal > 0 ? currentPointTotal : savedCount)) * 100) : 0}%`,
                  height: '100%', background: '#10b981', transition: 'width 0.3s',
                }} />
              </div>
            </div>
          )}

          {/* 로봇 상태 */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
            <span style={{ color: '#94a3b8' }}>로봇</span>
            <div style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ color: teachingRobotState?.connected ? '#86efac' : '#f87171', fontWeight: 'bold' }}>
                {teachingRobotState?.connected ? '● 연결' : '○ 미연결'}
                {isRobotMoving && ' · 이동 중'}
              </span>
              {needsReconnectAttention && (
                <button onClick={() => setReconnectPanelOpen(v => !v)}
                  style={{
                    padding: '2px 6px', fontSize: 11, fontWeight: 'bold',
                    background: 'rgba(248,113,113,0.15)', color: '#f87171',
                    border: '1px solid #f87171', borderRadius: 4, cursor: 'pointer',
                  }}
                >재연결 안내</button>
              )}
              {needsReconnectAttention && reconnectPanelOpen && (
                <div style={{
                  position: 'absolute', top: '100%', right: 0, marginTop: 6, width: 220, zIndex: 20,
                  background: '#1e293b', border: '1px solid #334155', borderRadius: 8, padding: 10,
                  fontSize: 11, color: '#cbd5e1', textAlign: 'left',
                }}>
                  <div style={{ marginBottom: 8, lineHeight: 1.5 }}>
                    로봇과 연결이 끊어졌습니다. 케이블/전원/네트워크를 확인한 뒤 재연결을 시도하세요.
                  </div>
                  {lastAttemptAt && (
                    <div style={{ marginBottom: 8, color: '#64748b' }}>마지막 시도: {lastAttemptAt.toLocaleTimeString()}</div>
                  )}
                  <button onClick={handleManualReconnect} disabled={isReconnecting}
                    style={{
                      width: '100%', padding: '6px 0', fontSize: 12, fontWeight: 'bold',
                      background: isReconnecting ? '#334155' : '#0369a1', color: '#fff',
                      border: 'none', borderRadius: 6, cursor: isReconnecting ? 'not-allowed' : 'pointer',
                    }}
                  >{isReconnecting ? '시도 중...' : '지금 재연결 시도'}</button>
                </div>
              )}
            </div>
          </div>

          {/* 와이어 수동 제어 (인라인) */}
          <div>
            <div style={{ fontSize: 12, color: '#94a3b8', marginBottom: 6 }}>와이어 수동 제어</div>
            <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
              {STEP_OPTIONS.map(v => (
                <button key={v} onClick={() => setStepMm(v)} disabled={busy}
                  style={{
                    flex: 1, padding: compact ? '4px 0' : '6px 0', fontSize: compact ? 11 : 12, fontWeight: 'bold',
                    background: stepMm === v ? '#2b7ae6' : '#1e293b',
                    color: '#fff', border: 'none', borderRadius: 6, cursor: busy ? 'not-allowed' : 'pointer',
                  }}
                >{v}mm</button>
              ))}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, marginBottom: 6 }}>
              <button onClick={() => startStop('reverse', stepMm)} disabled={busy}
                style={{ padding: compact ? '7px 0' : '10px 0', fontSize: compact ? 12 : 13, fontWeight: 'bold', background: busy ? '#334155' : '#a30', color: '#fff', border: 'none', borderRadius: 6, cursor: busy ? 'wait' : 'pointer' }}
              >◀ 당기기</button>
              <button onClick={() => startStop('forward', stepMm)} disabled={busy}
                style={{ padding: compact ? '7px 0' : '10px 0', fontSize: compact ? 12 : 13, fontWeight: 'bold', background: busy ? '#334155' : '#0a5', color: '#fff', border: 'none', borderRadius: 6, cursor: busy ? 'wait' : 'pointer' }}
              >밀기 ▶</button>
            </div>
            <button onClick={wireStopAll}
              style={{ width: '100%', padding: compact ? '6px 0' : '8px 0', fontSize: compact ? 11 : 12, fontWeight: 'bold', background: '#475569', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer' }}
            >와이어 정지</button>
            {lastAction && <div style={{ marginTop: 6, padding: 4, fontSize: 11, color: '#86efac', background: '#020617', borderRadius: 4, textAlign: 'center' }}>{lastAction}</div>}
          </div>

          {/* 홈 제어 */}
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <span style={{ fontSize: 12, color: '#94a3b8' }}>홈</span>
              <span style={{ fontSize: 12, color: homeSaved ? '#86efac' : '#f87171', fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: 6 }}>
                {homeSaved ? '저장됨' : '미저장'}
                {homeSaveFlash && (
                  <span style={{ color: homeSaveFlash === 'success' ? '#4ade80' : '#f87171' }}>
                    {homeSaveFlash === 'success' ? '✓ 저장 완료' : '✗ 저장 실패'}
                  </span>
                )}
              </span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              <button onClick={handleSaveHome} disabled={isRobotMoving}
                style={{
                  padding: compact ? '7px 0' : '10px 0', fontSize: compact ? 11 : 12, fontWeight: 'bold',
                  background: '#1e293b', color: '#fff', border: '1px solid #334155',
                  borderRadius: 6, cursor: isRobotMoving ? 'not-allowed' : 'pointer',
                }}
              >현재 위치 저장</button>
              <button onClick={handleMoveHome} disabled={!homeSaved || isRobotMoving}
                style={{
                  padding: '10px 0', fontSize: 12, fontWeight: 'bold',
                  background: homeSaved ? '#2b7ae6' : '#334155', color: '#fff', border: 'none',
                  borderRadius: 6, cursor: homeSaved && !isRobotMoving ? 'pointer' : 'not-allowed',
                }}
              >홈으로 이동</button>
            </div>
          </div>

        </div>
      </div>

      {/* 좌상단 작업 선택 */}
      <div style={{ position: 'fixed', top: 16, left: 16, zIndex: 30, display: 'flex', gap: 8, alignItems: 'center' }}>
        {/* v1.1.188: 메인 메뉴로 이동 */}
        <button onClick={() => { if (warnIfBusy()) return; window.location.href = '/menu'; }}
          style={{
            padding: '10px 16px', fontSize: 14, fontWeight: 'bold',
            background: '#1e293b', color: '#fff', border: '1px solid #334155', borderRadius: 10, cursor: 'pointer',
            opacity: operationBusy ? 0.4 : 1,
          }}
        >메뉴</button>
        <button onClick={openJobPicker}
          style={{
            padding: '10px 16px', fontSize: 14, fontWeight: 'bold',
            background: '#1e293b', color: '#fff', border: '1px solid #334155',
            borderRadius: 10, cursor: 'pointer',
          }}
        >
          작업: {currentJobName ?? '선택 안 됨'}
        </button>
        <button onClick={openSaveDialog} disabled={isSavingJob || isWelding || isTouchSensing}
          style={{
            padding: '10px 16px', fontSize: 14, fontWeight: 'bold',
            background: isSavingJob || isWelding || isTouchSensing ? '#334155' : '#1e40af',
            color: '#fff', border: '1px solid #334155', borderRadius: 10,
            cursor: isSavingJob || isWelding || isTouchSensing ? 'not-allowed' : 'pointer',
          }}
        >{isSavingJob ? '저장 중...' : '작업 저장'}</button>
        <span style={{ fontSize: 12, color: '#cbd5e1' }}>
          {savedCount}/{teachingPoints.length - 1} 저장됨
        </span>
        {/* [v1.1.284] 카메라(robot_camera)가 연결돼 있을 때만 보임 */}
        <CameraCaptureButton jobId={currentJobId} jobName={currentJobName} points={teachingPoints} disabled={isWelding || isTouchSensing} />
        {/* [v1.1.310] U셀 기준 등록(카메라 위치 보정). 카메라 연결 시만 보임 */}
        <UcellReferenceButton jobId={currentJobId} jobName={currentJobName} points={teachingPoints} disabled={isWelding || isTouchSensing} />
        {/* [v1.1.314] P1·P3·P7·P9 로 나머지 포인트 만들기 (형상 방식 대체) */}
        <FourPointControl
          points={teachingPoints}
          onApply={loadPointsFromJob}
          disabled={isWelding || isTouchSensing}
          saveHint="'작업 저장'을 눌러 저장하세요."
        />
      </div>

      {/* 우상단 알람 배지 + 로그아웃 */}
      <div style={{ position: 'fixed', top: 16, right: 16, zIndex: 30, display: 'flex', gap: 8, alignItems: 'flex-start' }}>
        <button onClick={() => {
          if (warnIfBusy()) return;
          if (!window.confirm('로그아웃 하시겠습니까?')) return;
          localStorage.removeItem('token');
          localStorage.removeItem('user');
          localStorage.removeItem('gap_token');
          localStorage.removeItem('gap_user');
          window.location.href = '/login?redirect=/pendant';
        }}
          style={{
            padding: '10px 16px', fontSize: 14, fontWeight: 'bold',
            background: '#334155', color: '#fff', border: 'none', borderRadius: 10, cursor: 'pointer',
            opacity: operationBusy ? 0.4 : 1,
          }}
        >로그아웃</button>
        {errorCount > 0 && (
          <button onClick={async () => {
            try {
              await resetRobotError();
              showAlert('로봇 에러 리셋 완료', { type: 'success' });
              const a = await fetchRealAlerts();
              setAlerts(a);
            } catch (e: any) {
              showAlert(`에러 리셋 실패: ${e.response?.data?.detail || e.message}`, { type: 'error' });
            }
          }}
            style={{
              padding: '10px 16px', fontSize: 14, fontWeight: 'bold',
              background: '#a16207', color: '#fff', border: 'none', borderRadius: 10, cursor: 'pointer',
            }}
          >에러 리셋</button>
        )}
        <button onClick={() => setAlertsOpen(v => !v)}
          style={{
            padding: '10px 16px', fontSize: 14, fontWeight: 'bold',
            background: errorCount > 0 ? '#dc2626' : warningCount > 0 ? '#a16207' : '#065f46',
            color: '#fff', border: 'none', borderRadius: 10, cursor: 'pointer',
            boxShadow: errorCount > 0 ? '0 0 0 2px rgba(220,38,38,0.4)' : undefined,
          }}
        >
          {alerts.length === 0
            ? '● 정상'
            : `⚠ 알람 ${alerts.length} (오류 ${errorCount} / 경고 ${warningCount})`}
        </button>
        {alertsOpen && (
          <div style={{
            marginTop: 8, width: 'min(420px, 92vw)', maxHeight: '60vh', overflowY: 'auto',
            background: '#0f172a', border: '1px solid #334155', borderRadius: 12, padding: 12,
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
              <strong style={{ fontSize: 14 }}>알람 목록</strong>
              <button onClick={() => setAlertsOpen(false)}
                style={{ background: 'none', color: '#94a3b8', border: 'none', fontSize: 18, cursor: 'pointer' }}
              >×</button>
            </div>
            {alerts.length === 0 && <div style={{ color: '#64748b', fontSize: 13, textAlign: 'center', padding: 20 }}>알람 없음</div>}
            {alerts.map(a => (
              <div key={a.id} style={{
                padding: 10, marginBottom: 6, borderRadius: 6, fontSize: 13,
                background: a.type === 'error' ? '#7f1d1d' : a.type === 'warning' ? '#78350f' : '#1e3a5f',
                borderLeft: `4px solid ${a.type === 'error' ? '#f87171' : a.type === 'warning' ? '#fbbf24' : '#60a5fa'}`,
              }}>
                <div>{a.message}</div>
                {a.action && (
                  <div style={{ marginTop: 6, padding: '6px 8px', background: 'rgba(0,0,0,0.25)', borderRadius: 4, fontSize: 13, color: '#fde68a' }}>
                    조치: {a.action}
                  </div>
                )}
                <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 4 }}>
                  {new Date(a.timestamp).toLocaleString('ko-KR')}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Dry Run 배지 (상단 중앙) */}
      {dryRun && (
        <div style={{
          position: 'fixed', top: 12, left: '50%', transform: 'translateX(-50%)', zIndex: 30,
          padding: '14px 40px', fontSize: 28, fontWeight: 900,
          background: '#f59e0b', color: '#000', border: '3px solid #fde68a', borderRadius: 12,
          letterSpacing: 4, boxShadow: '0 4px 20px rgba(245,158,11,0.5)',
          animation: 'pulse 1.5s ease-in-out infinite',
        }}>⚠ DRY RUN — 아크 OFF ⚠</div>
      )}
      <style>{`@keyframes pulse { 0%,100% { opacity: 1; } 50% { opacity: 0.7; } }`}</style>

      {/* 우측 세로 용접 실행 도크 */}
      <div style={{
        // [v1.1.223] 우하단 비상 정지 버튼과 겹치지 않도록 높이 상한을 줄였다.
        position: 'fixed', right: 8, top: '46%', transform: 'translateY(-50%)', zIndex: 20, maxHeight: '72vh', overflowY: 'auto',
        display: 'flex', flexDirection: 'column', gap: 8,
        background: 'rgba(15, 23, 42, 0.9)', backdropFilter: 'blur(6px)',
        border: '1px solid #334155', borderRadius: 12, padding: 10, minWidth: 180,
        // [v1.1.344] 2패스 요약 글이 길면 도크가 옆으로 넓어져 캔버스(9~12번)를 가렸다. 폭 고정, 글은 줄바꿈.
        width: DOCK_RESERVE - 16, boxSizing: 'border-box', overflowX: 'hidden', overflowWrap: 'anywhere',
        // [v1.1.269] 실행 도크 버튼 확대(장갑 터치)
      }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 15, color: '#cbd5e1', cursor: 'pointer', padding: '10px 8px', background: dryRun ? '#78350f' : '#1e293b', borderRadius: 8 }}>
          <input type="checkbox" checked={dryRun} onChange={e => setDryRun(e.target.checked)} style={{ width: 22, height: 22, cursor: 'pointer' }} />
          Dry Run (아크 OFF)
        </label>
        {/* [v1.1.396] 2패스 켜기는 그림 위 파트별 체크. 여기는 '2패스만'(켜진 2패스가 있을 때)과 관리자 조건 버튼만 */}
        {anySecondPass && (
          <label style={{
            display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, color: secondPassOnlyOn ? '#fed7aa' : '#cbd5e1',
            cursor: isWelding ? 'not-allowed' : 'pointer', padding: '8px 8px',
            background: secondPassOnlyOn ? '#7c2d12' : '#1e293b', borderRadius: 8, opacity: isWelding ? 0.6 : 1,
          }}>
            <input type="checkbox" checked={secondPassOnlyOn} disabled={isWelding}
              onChange={e => setSecondPassOnly(e.target.checked)}
              style={{ width: 20, height: 20, cursor: isWelding ? 'not-allowed' : 'pointer' }} />
            2패스만 (1패스 안 함)
          </label>
        )}
        {isAdmin && (
          <>
            <TwoPassControl
              buttonOnly="수평 2패스 조건"
              enabled={twoPass}
              onEnabledChange={setTwoPass}
              settings={twoPassSettings}
              onSettingsChange={setTwoPassSettings}
              disabled={isWelding}
              hideSummary
            />
            <VerticalTwoPassControl
              buttonOnly="수직 2패스 조건"
              settings={twoPassSettings}
              onSettingsChange={setTwoPassSettings}
              disabled={isWelding}
              hideSummary
            />
          </>
        )}
        {/* [v1.1.220] 펜던트에도 터치센싱 버튼 추가. 훅에는 이미 있었는데 화면에만 없었다. */}
        <button onClick={handleStartTouchSensing} disabled={isWelding || isTouchSensing || isRobotMoving || starting}
          style={{
            padding: '20px 14px', fontSize: 18, fontWeight: 'bold',
            background: isWelding || isTouchSensing || isRobotMoving || starting ? '#334155' : '#7c3aed', color: '#fff', border: 'none',
            borderRadius: 8, cursor: isWelding || isTouchSensing || isRobotMoving || starting ? 'not-allowed' : 'pointer',
          }}
        >{isTouchSensing ? '터치센싱 중...' : '터치센싱'}</button>
        <button onClick={startWithGapLookup} disabled={isWelding || isRobotMoving || starting}
          style={{
            padding: '20px 14px', fontSize: 18, fontWeight: 'bold',
            background: isWelding || isRobotMoving || starting ? '#334155' : (dryRun ? '#2b7ae6' : '#0a5'), color: '#fff', border: 'none',
            borderRadius: 8, cursor: isWelding || isRobotMoving || starting ? 'not-allowed' : 'pointer',
          }}
        >{starting && !isWelding ? '준비 중...' : (dryRun ? '경로 확인 시작' : '용접 시작')}</button>
        <button onClick={continueWithGapLookup} disabled={isWelding || isRobotMoving || starting}
          style={{
            padding: '20px 14px', fontSize: 18, fontWeight: 'bold',
            background: isWelding || isRobotMoving || starting ? '#334155' : '#2b7ae6', color: '#fff', border: 'none',
            borderRadius: 8, cursor: isWelding || isRobotMoving || starting ? 'not-allowed' : 'pointer',
          }}
        >용접 계속</button>
      </div>

      {/* [v1.1.223] 비상 정지를 실행 도크에서 분리해 우하단에 따로 고정한다.
          도크 안에 있으면 위에 버튼을 하나 추가할 때마다 자리가 한 칸씩 밀린다.
          실제로 v1.1.220에서 터치센싱 버튼을 추가하면서 약 56px 내려갔고,
          현장에서 예전 자리를 누르다가 바로 위의 '용접 계속'(용접 중 비활성)을
          눌러 비상 정지가 안 걸린 적이 있다. 여기 두면 도크에 뭘 더 넣어도
          자리가 변하지 않고, 도크가 스크롤돼도 항상 화면에 남는다.
          위치를 옮기거나 다른 버튼을 이 블록 안에 추가하지 말 것. */}
      <button onClick={handleGlobalEmergencyStop}
        style={{
          position: 'fixed', right: 8, bottom: 8, zIndex: 40,
          minWidth: 200, padding: '28px 22px', fontSize: 22, fontWeight: 'bold',
          background: '#dc2626', color: '#fff',
          border: '2px solid #fca5a5', borderRadius: 12,
          boxShadow: '0 4px 14px rgba(0,0,0,0.5)', cursor: 'pointer',
        }}
      >■ 비상 정지</button>

      {/* [v1.1.220] 작업 저장 모달 */}
      {saveModalOpen && (
        <div onClick={() => setSaveModalOpen(false)} style={{
          position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100,
        }}>
          <div onClick={e => e.stopPropagation()} style={{
            background: '#0f172a', border: '1px solid #334155', borderRadius: 16,
            padding: 20, width: 460, maxWidth: '90vw', display: 'flex', flexDirection: 'column',
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <h2 style={{ margin: 0, fontSize: 20 }}>작업 저장</h2>
              <button onClick={() => setSaveModalOpen(false)} style={{ background: 'none', color: '#94a3b8', border: 'none', fontSize: 24, cursor: 'pointer' }}>×</button>
            </div>
            <div style={{ fontSize: 13, color: '#94a3b8', marginBottom: 14 }}>
              저장된 포인트 {savedCount}개를 어디에 저장할까요?
            </div>
            <button onClick={doOverwrite} disabled={isSavingJob}
              style={{
                padding: 16, marginBottom: 8, fontSize: 15, fontWeight: 'bold',
                background: isSavingJob ? '#334155' : '#1e40af', color: '#fff',
                border: '1px solid #334155', borderRadius: 8,
                cursor: isSavingJob ? 'not-allowed' : 'pointer', textAlign: 'left',
              }}
            >현재 작업에 덮어쓰기<br />
              <span style={{ fontSize: 12, fontWeight: 'normal', color: '#cbd5e1' }}>{currentJobName}</span>
            </button>
            <button onClick={doSaveAsNew} disabled={isSavingJob}
              style={{
                padding: 16, marginBottom: 8, fontSize: 15, fontWeight: 'bold',
                background: isSavingJob ? '#334155' : '#1e293b', color: '#fff',
                border: '1px solid #334155', borderRadius: 8,
                cursor: isSavingJob ? 'not-allowed' : 'pointer', textAlign: 'left',
              }}
            >새 작업으로 저장<br />
              <span style={{ fontSize: 12, fontWeight: 'normal', color: '#cbd5e1' }}>이름은 자동으로 작업_날짜시간</span>
            </button>
            <button onClick={() => setSaveModalOpen(false)}
              style={{
                padding: 12, fontSize: 14, background: 'none', color: '#94a3b8',
                border: '1px solid #334155', borderRadius: 8, cursor: 'pointer',
              }}
            >취소</button>
          </div>
        </div>
      )}

      {/* 작업 선택 모달 */}
      {jobPickerOpen && (
        <div onClick={() => setJobPickerOpen(false)} style={{
          position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100,
        }}>
          <div onClick={e => e.stopPropagation()} style={{
            background: '#0f172a', border: '1px solid #334155', borderRadius: 16,
            padding: 20, width: 560, maxWidth: '90vw', maxHeight: '80vh', display: 'flex', flexDirection: 'column',
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <h2 style={{ margin: 0, fontSize: 20 }}>작업 선택</h2>
              <button onClick={() => setJobPickerOpen(false)} style={{ background: 'none', color: '#94a3b8', border: 'none', fontSize: 24, cursor: 'pointer' }}>×</button>
            </div>
            <div style={{ overflowY: 'auto', flex: 1 }}>
              {jobList.length === 0 && <div style={{ color: '#64748b', textAlign: 'center', padding: 20 }}>작업 없음</div>}
              {jobList.map(j => (
                <button key={j.id} onClick={() => pickJob(j.id)}
                  style={{
                    display: 'block', width: '100%', textAlign: 'left', padding: 14, marginBottom: 6,
                    fontSize: 15, fontWeight: 'bold',
                    background: j.id === currentJobId ? '#1e40af' : '#1e293b',
                    color: '#fff', border: '1px solid #334155', borderRadius: 8, cursor: 'pointer',
                  }}
                >
                  {j.name} {j.id === currentJobId && ' (현재)'}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 포인트 티칭 모달 */}
      {teachPointId && (() => {
        const pt = teachingPoints.find(p => p.id === teachPointId);
        const saved = !!pt?.isSaved;
        const label = teachPointId.toUpperCase();
        const doSave = async () => {
          setTeachBusy(true);
          try {
            await saveCurrentPositionToPoint(teachPointId);
            playSaveOkBeep();
            setTeachSaveFlash({ pointId: teachPointId, status: 'success' });
            showAlert(`${label} 위치 저장됨`, { type: 'success' });
            setTimeout(() => setTeachPointId(null), 500);
          } catch (e: any) {
            playErrorBeep();
            setTeachSaveFlash({ pointId: teachPointId, status: 'error' });
            showAlert(`저장 실패: ${e.message}`, { type: 'error' });
          } finally {
            setTeachBusy(false);
          }
        };
        const doMove = () => {
          if (!pt || !saved) return;
          moveToPoint(pt, { overrideSpeed: 40 });
          setTeachPointId(null);
        };
        return (
          <div onClick={() => setTeachPointId(null)} style={{
            position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 200,
          }}>
            <div onClick={e => e.stopPropagation()} style={{
              background: '#0f172a', border: '1px solid #334155', borderRadius: 14,
              padding: 20, width: 'min(360px, 92vw)', maxHeight: '90vh', overflowY: 'auto',
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                <h2 style={{ margin: 0, fontSize: 20 }}>{label} 티칭</h2>
                <button onClick={() => setTeachPointId(null)} style={{ background: 'none', color: '#94a3b8', border: 'none', fontSize: 22, cursor: 'pointer' }}>×</button>
              </div>
              <div style={{ marginBottom: 14, fontSize: 14, color: saved ? '#86efac' : '#f87171', display: 'flex', alignItems: 'center', gap: 8 }}>
                상태: <strong>{saved ? '저장됨' : '미저장'}</strong>
                {teachSaveFlash?.pointId === teachPointId && (
                  <span style={{ color: teachSaveFlash.status === 'success' ? '#4ade80' : '#f87171', fontWeight: 'bold' }}>
                    {teachSaveFlash.status === 'success' ? '✓ 저장 완료' : '✗ 저장 실패'}
                  </span>
                )}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <button onClick={doMove} disabled={!saved || isRobotMoving}
                  style={{
                    padding: '16px 0', fontSize: 15, fontWeight: 'bold',
                    background: saved && !isRobotMoving ? '#2b7ae6' : '#334155', color: '#fff', border: 'none',
                    borderRadius: 8, cursor: saved && !isRobotMoving ? 'pointer' : 'not-allowed',
                  }}
                >여기로 이동</button>
                <button onClick={doSave} disabled={teachBusy || isRobotMoving}
                  style={{
                    padding: '16px 0', fontSize: 15, fontWeight: 'bold',
                    background: teachBusy || isRobotMoving ? '#334155' : '#0a5', color: '#fff', border: 'none',
                    borderRadius: 8, cursor: teachBusy || isRobotMoving ? 'not-allowed' : 'pointer',
                  }}
                >{teachBusy ? '저장 중...' : '현재 위치 저장'}</button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* 갭 직접 입력 모달 */}
      {gapEditSeg && (
        <div onClick={() => setGapEditSeg(null)} style={{
          position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 200,
        }}>
          <div onClick={e => e.stopPropagation()} style={{
            background: '#0f172a', border: '1px solid #334155', borderRadius: 14,
            padding: 20, width: 'min(320px, 92vw)', maxHeight: '90vh', overflowY: 'auto',
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <h2 style={{ margin: 0, fontSize: 18 }}>{gapEditSeg.label} 갭 입력 (mm)</h2>
              <button onClick={() => setGapEditSeg(null)} style={{ background: 'none', color: '#94a3b8', border: 'none', fontSize: 22, cursor: 'pointer' }}>×</button>
            </div>
            <div style={{
              width: '100%', padding: 14, fontSize: 34, fontWeight: 'bold', textAlign: 'center',
              background: '#020617', color: '#fff', border: '1px solid #334155', borderRadius: 8,
              minHeight: 60,
            }}>{gapEditValue || '0'}</div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6, marginTop: 12 }}>
              {['1','2','3','4','5','6','7','8','9','.','0','⌫'].map(k => (
                <button key={k}
                  onClick={() => {
                    if (k === '⌫') { setGapEditValue(v => v.slice(0, -1)); return; }
                    if (k === '.' && gapEditValue.includes('.')) return;
                    setGapEditValue(v => (v === '0' && k !== '.' ? k : v + k));
                  }}
                  style={{
                    padding: '18px 0', fontSize: 22, fontWeight: 'bold',
                    background: '#1e293b', color: '#fff', border: '1px solid #334155',
                    borderRadius: 8, cursor: 'pointer',
                  }}
                >{k}</button>
              ))}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 14 }}>
              <button onClick={() => setGapEditSeg(null)}
                style={{ padding: 12, fontSize: 15, background: '#334155', color: '#fff', border: 'none', borderRadius: 8, cursor: 'pointer' }}
              >취소</button>
              <button onClick={() => {
                const v = Math.min(8, Math.max(0, parseFloat(gapEditValue) || 0)); // [v1.1.386] 최대 6 -> 8
                updatePointGap(gapEditSeg.startId, +v.toFixed(1));
                setGapEditSeg(null);
              }}
                style={{ padding: 12, fontSize: 15, fontWeight: 'bold', background: '#2b7ae6', color: '#fff', border: 'none', borderRadius: 8, cursor: 'pointer' }}
              >확인</button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
};




const PendantPage: React.FC = () => (
  <RequireRole roles={['admin', 'operator']}>
    <PendantInner />
  </RequireRole>
);

export default PendantPage;
