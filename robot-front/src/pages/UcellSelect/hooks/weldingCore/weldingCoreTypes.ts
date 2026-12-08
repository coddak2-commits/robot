import { TeachingPoint, PartWeldEnabled, SecondPassSettings } from '../..';
import { RealtimeRobotStatus, WeldingLogSegment } from '../../../../lib';

export interface WeldingSequenceSettings {
  touchSensingEnabled: boolean;
  touchSpeed: number;
  touchDistance: number;
  touchOffsetDepth: number;
  /** [v1.1.232] 터치 결과 dz 에 더하는 Z 전용 여유값(mm). 0 = 종전과 동일. */
  touchOffsetDepthZ: number;
  touchApproachOffset: number;
  touchHomeRetractOffset: number;
  touchSensingPointSpeed: number;
  p1TouchCenter: boolean;
  p1TouchLeft: boolean;
  p1TouchRight: boolean;
  p1TouchBottom: boolean;
  p2TouchCenter: boolean;
  p2TouchLeft: boolean;
  p2TouchRight: boolean;
  p3TouchCenter: boolean;
  p3TouchLeft: boolean;
  p3TouchRight: boolean;
  p3TouchBottom: boolean;
  p4TouchCenter: boolean;
  p4TouchTop: boolean;
  p4TouchBottom: boolean;
  p4TouchSide: boolean;
  p5TouchCenter: boolean;
  p5TouchTop: boolean;
  p5TouchBottom: boolean;
  p5TouchSide: boolean;
  p6TouchCenter: boolean;
  p6TouchTop: boolean;
  p6TouchBottom: boolean;
  p7TouchCenter: boolean;
  p7TouchLeft: boolean;
  p7TouchRight: boolean;
  p8TouchCenter: boolean;
  p8TouchLeft: boolean;
  p8TouchRight: boolean;
  p9TouchCenter: boolean;
  p9TouchLeft: boolean;
  p9TouchRight: boolean;
  p9TouchBottom: boolean;
  p10TouchCenter: boolean;
  p10TouchTop: boolean;
  p10TouchBottom: boolean;
  p10TouchSide: boolean;
  p11TouchCenter: boolean;
  p11TouchTop: boolean;
  p11TouchBottom: boolean;
  p11TouchSide: boolean;
  p12TouchCenter: boolean;
  p12TouchTop: boolean;
  p12TouchBottom: boolean;
  splineMoveEnabled: boolean;
  splineType: number;
  splineAverageTime: number;
  arcTrackingEnabled: boolean;
  arcTrackingLeftRight: boolean;
  arcTrackingUpDown: boolean;
  arcTrackingKlr: number;
  arcTrackingKud: number;
  arcTrackingStepMaxLr: number;
  arcTrackingStepMaxUd: number;
  arcTrackingSumMaxLr: number;
  arcTrackingSumMaxUd: number;
}
export interface SafetySettings {
  gasPreFlowTime: number;
  gasPostFlowTime: number;
}
export interface TouchSensingResult {
  pointId: string;
  dx: number;
  dy: number;
  dz: number;
}
export interface TouchSensingOptions {
  touchBottom?: boolean;
  depthOffset?: number;
  isDryRun?: boolean;
  manualSpeed?: number;
  partWeldEnabled?: PartWeldEnabled;
  suppressAlerts?: boolean;
  onUpdatePoint?: (pointId: string, offset: { dx: number; dy: number; dz: number }) => void;
  skipHomeReturn?: boolean;  // 터치센싱 후 자동 홈복귀 스킵 (자동용접 흐름용)
  // [v1.1.343] 터치 보정값 저장용 작업 정보
  jobId?: number | null;
  jobName?: string | null;
}
export interface ClosestCenterlineResult {
  // 교시 원좌표 기준 센터라인 점. 실제 개선선은 여기에 centerlineOffset 을 더한 자리다.
  centerlineTcp: { x: number; y: number; z: number; rx: number; ry: number; rz: number };
  // [v1.1.225] 그 지점의 터치 보정값(양 끝 포인트의 touchOffset 을 구간 비율로 보간).
  // '용접 계속' 복귀 이동에 offsetFlag=1 로 그대로 넘긴다. 보정이 없으면 모두 0.
  centerlineOffset: { dx: number; dy: number; dz: number };
  segmentStartIndex: number;
  closestTeachingPointIndex: number;
  distance: number;
  segmentRatio: number;
  segmentLength: number;
}
export interface WeldingStartOptions {
  startFromClosest?: boolean;
  currentTcp?: number[];
  manualMoveSpeed?: number;
  isDryRun?: boolean;
  isWeldingTest?: boolean;
  partWeldEnabled?: PartWeldEnabled;
  // [v1.1.285] 수평 2패스
  twoPassHorizontal?: boolean;
  // [v1.1.286] 2패스 수동 조건 (null 항목은 1패스 값)
  twoPassSettings?: SecondPassSettings;
  // [v1.1.348] 수직 중간 조건 변경(펜던트 gap 위 박스). key = 수직 파트 조건 포인트 id(p3/p9)
  verticalMidChange?: Record<string, VerticalMidChange>;
}
// [v1.1.348] 가운데점(P2/P8) 높이를 지나면 바꿀 값. null 이면 시작 값 그대로.
export interface VerticalMidChange {
  current: number;
  voltage: number;
  weaveRange: number | null;
  weaveLeftStayTime: number | null;
  weaveRightStayTime: number | null;
  gapLower: number;
  gapUpper: number;
  // [v1.1.352] 위 박스 위빙 형태 번호(0~7)·주파수. 없으면 시작 값 그대로
  weaveType?: number | null;
  weaveFrequency?: number | null;
}
export interface WeldingResult {
  operationType: 'welding' | 'dryrun' | 'simulation';
  jobId?: number;
  jobName?: string;
  startedAt: Date;
  completedAt: Date;
  totalDistanceMm: number;
  cpm: number;
  expectedDurationSec: number;
  actualDurationSec: number;
  timeDifferenceSec: number;
  timeDifferencePercent: number;
  segments: WeldingLogSegment[];
  totalPoints: number;
  completedPoints: number;
  resultStatus: 'success' | 'failed' | 'stopped';
  errorMessage?: string;
  logId?: number;
}
export interface UseWeldingOperationsReturn {
  isArcTesting: boolean;
  isWelding: boolean;
  arcActive: boolean;
  isTouchSensing: boolean;
  currentPointIndex: number;
  simulationMode: boolean;
  dryRunMode: boolean;
  lastWeldingResult: WeldingResult | null;
  startArcTest: (teachingPoints: TeachingPoint[], robotState: RealtimeRobotStatus | null, manualSpeed: number, isSimulation: boolean) => Promise<void>;
  stopArcTest: () => Promise<void>;
  startTouchSensing: (
    teachingPoints: TeachingPoint[],
    robotState: RealtimeRobotStatus | null,
    options?: TouchSensingOptions
  ) => Promise<TouchSensingResult[]>;
  stopTouchSensing: () => Promise<void>;
  startWelding: (teachingPoints: TeachingPoint[], robotState: RealtimeRobotStatus | null, simulationMode: boolean, jobId?: number, jobName?: string, options?: WeldingStartOptions) => Promise<WeldingResult | null>;
  stopWelding: () => Promise<void>;
  findClosestCenterlinePoint: (teachingPoints: TeachingPoint[], currentTcp: number[], partWeldEnabled?: PartWeldEnabled) => ClosestCenterlineResult | null;
  setSimulationMode: (enabled: boolean) => void;
  setDryRunMode: (enabled: boolean) => void;
}
