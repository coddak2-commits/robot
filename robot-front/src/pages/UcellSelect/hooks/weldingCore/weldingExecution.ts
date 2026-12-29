import { TeachingPoint, getExecutableParts, flattenExecutableParts, getPartBoundaryInfo, getPartConditionPointId, isCornerPartPoints, addSecondPasses, DEFAULT_SECOND_PASS_SETTINGS, torchBackDirXZ, torchBackDirXY, ToolOffsetXYZ, hasFirstPassShift, verticalSideOn, horizontalSideOn, ExecutablePart, RIGHT_MIRROR_SOURCE, mirrorTorchFromLeft } from '../..';
import { getToolCoordWithID } from '../../../../lib';
import { enableRobot, RealtimeRobotStatus, endWeave, WeldingLogSegment, arcOff, getRobotSettings, moveToCartesianPosition, getInverseKin, arcTraceControl, batchMoveL, BatchMovePoint, getWeldingPartOrder, clearStopLatch, findDx, pulseWireFeedMs, wireFeedDurationMs, WireDirection, splineMove, markArcOff, buildCraterFill } from '../../../../lib';
import { createLogger } from '../../../../lib';
import React from 'react';
import { setWeldingPartOrder } from '../..';
import { WeldingResult, WeldingStartOptions, ClosestCenterlineResult } from './weldingCoreTypes';
import { findClosestCenterlinePoint } from './pathFinding';
import { saveStoppedLog, saveWeldingLog } from './loggingHelpers';
import { moveToJointWithStopCheck, getWeaveTypeCode, calculateDistance, getMinimumWeavingDistance, moveHomeFromVerticalEnd, moveHomeFromP7ViaP8, VERTICAL_END_HOME_LIN, checkStartJ1, P7_EXIT_SLOW } from './moveStopCheck';
import { loadWeldingSettings } from './sequenceSettings';
import { safeArcOn, setupAndStartWeave, endPartWelding, startPartWelding, safeEndWeave, safeArcOff } from './weaveHelpers';
import { blackflyStart, blackflyStop, newBlackflyRunId } from '../../../../lib/blackflyApi';
import { determinePointTouchOffset } from './weldingPointLoop';

const log_weldingExecution = createLogger('weldingCore.weldingExecution');

// 파트 전환 와이어 보정 (v1.1.160, 목표 스틱아웃 25mm).
//
// v1.1.153~159: 아크 OFF 후 후퇴 위치에서 한 번에 밀었다. 그 상태로 이동하니
// 길어진 와이어가 기존 수직 비드에 닿아 휘어서 시작부가 불량이었다(2026-09-18 사진).
// v1.1.160: 두 단계로 나눈다.
//   ① 후퇴 위치에서 retractMm 만큼 당긴다 → 짧은 상태로 이동하므로 간섭 없음
//   ② 시작점에 도착한 뒤 feedMm 만큼 민다 → 이동이 끝난 뒤라 닿을 일이 없음
// v1.1.165: 밀기 양을 포인트별로 나눈다. 2026-09-21 현장 실측에서 같은 12mm를 밀었는데도
// 시작 스틱아웃이 P4 약 10mm, P10 약 15mm로 갈렸다. 목표는 20~25mm(중간값 22mm)이므로
// 부족한 만큼을 각각 더한다(P4 +12 → 24mm, P10 +7 → 19mm).
// 당기기 10mm는 이동 중 기존 비드 간섭을 막는 용도라 그대로 둔다. 밀기는 도착 후라
// 길어져도 닿지 않는다.
// 수직 시작(P9)은 이미 정상이라 0으로 둔다. 0이면 그 단계는 실행하지 않는다.
// v1.1.169: 파트 순서를 수평 먼저(4-5-6, 3-2-1, 10-11-12, 9-8-7)로 바꾸면서
// 와이어 당기기/밀기를 전부 끈다(사용자 요청, 효과 확인용). 0이면 실행하지 않는다.
// 되살릴 때 참고: 1.1.165 값은 P4 10/24, P10 10/19, 그 외 수평 10/12.
const HORIZONTAL_WIRE_PLAN: Record<string, { retractMm: number; feedMm: number }> = {
  p4: { retractMm: 0, feedMm: 0 },
  p10: { retractMm: 0, feedMm: 0 },
};
const HORIZONTAL_WIRE_DEFAULT = { retractMm: 0, feedMm: 0 };
const VERTICAL_WIRE_PLAN = { retractMm: 0, feedMm: 0 };
const VERTICAL_POINT_NUMBERS = [1, 2, 3, 7, 8, 9];
// [v1.1.227] 크레이터 채움은 수직 파트 끝에서만 한다(사용자 요청 2026-10-07).
// v1.1.219에서 분기 없이 모든 파트 끝에 넣었던 것을 좁힌다.
// 수평(P4-P6, P10-P12) 끝은 다음 파트와 이어지는 자리라 크레이터가 생기지 않는다.
// 거기서 램프를 돌면 그 자리에 1.6초를 더 머물며 쌓기만 한다.
// buildCraterFill 에 전류를 안 넘기면 undefined 가 되고, robot-core 는
// v1.1.218 과 같은 경로(전류 유지 500ms -> arcEnd -> 번백)로 간다.
//
// [v1.1.228] 판정 기준을 '수직 포인트'에서 '비드가 실제로 끊기는 자리'로 바꾼다.
// 227 의 번호 목록(1,2,3,7,8,9)은 수직 파트가 P1/P7 에서 끝나던 구성에서만 맞았다.
// 모서리 파트(P4->P3, P10->P9)를 넣으면 그 파트 끝 P3/P9 가 목록에 걸려 크레이터가
// 돌고, 수직이 같은 자리에서 바로 이어받는데 거기 1.6초를 더 쌓아 개선선 중간에
// 덩어리가 생긴다. 한 셀에서 비드가 끊기는 자리는 수직 위쪽 끝 둘뿐이다.
//   수평 끝 P6/P12  : 바닥 중앙에서 서로 만난다
//   모서리 끝 P3/P9 : 수직 파트가 같은 자리에서 이어받는다
//   수직 끝 P1/P7   : 여기만 끊긴다
// 파트 구성을 또 바꿀 때는 이 목록만 보면 된다.
// [v1.1.319] 수평 끝 P6/P12 에도 다시 크레이터를 건다(사용자 요청 2026-11-25).
// 수평이 끝나면 와이어가 25mm -> 10mm 미만으로 짧아졌다(수직 끝은 정상).
// 300A/31V 그대로 끄던 것을 크레이터로 낮춘 뒤 끈다. 번백 레벨은 코어가 원래 값으로
// 되돌리므로 그대로이고, 끝에서 머무는 시간은 0.5초 -> 0.9초로 늘어난다.
const CRATER_END_POINT_IDS = ['p1', 'p7', 'p6', 'p12'];
const isCraterEndPointId = (pointId?: string): boolean =>
  CRATER_END_POINT_IDS.includes((pointId ?? '').toLowerCase());
// 파트 시작 체류 (v1.1.158). 아크를 켠 자리에서 잠깐 머물러 시작부를 채운다.
// 수평 시작(P4/P10)은 수직 비드와 만나는 지점이라 틈이 남아 수동 보강이 필요했다(2026-09-18 사진).
// 아크 ON 시퀀스 안에 이미 점화 후 500ms 대기가 있으므로 실제 체류는 이 값만큼 더해진다.
// 0으로 두면 체류 없음.
// v1.1.202: 수직 시작점에도 같은 1초 체류를 넣는다(모서리 메꿈, 사용자 요청).
// 체류는 파트 시작점에서만 실행되므로, 수직 양끝(P1·P3, P7·P9)을 모두 등록해 두면
// 파트 순서가 바뀌어도(3-2-1 이든 1-2-3 이든) 실제 시작점 한 곳에서만 걸린다.
// v1.1.204: 수직 시작 체류를 1000 -> 500ms로 줄인다(사용자 요청). 수평은 1000 유지.
// [v1.1.224] 수직 시작 체류를 0으로 둔다(사용자 요청 2026-10-06).
// 0이면 dwellAtPartStart가 바로 반환하므로 제자리 정지도, 기어가기도 하지 않는다.
// 아크를 켜고 곧바로 배치 이동으로 들어간다. 수평(P4/P10) 1000ms는 그대로다.
// 되돌리려면 p1/p3/p7/p9 를 500으로 되돌리면 된다(그때는 제자리 정지).
// 기어가기까지 되살리려면 아래 PART_START_CREEP_ENABLED 도 같이 켤 것.
// [v1.1.228] 모서리 파트 도입으로 수평 시작점이 P4/P10 -> P5/P11 로 옮겨간다.
// P4/P10 은 1000ms 를 그대로 둔다. 이제 모서리 파트의 시작점이고, 그 자리가 바로
// 채우려는 모서리다. 결과적으로 모서리에는 수평 시작 체류 1초 + 모서리 시작 체류
// 1초가 들어간다. 과하게 쌓이면 P4/P10 쪽을 먼저 줄일 것.
// [v1.1.232] 시작 체류를 전부 뺀다(사용자 요청 2026-10-08).
// 이 체류는 모서리를 채우려고 넣었던 것이다(v1.1.158 수평, v1.1.202 수직).
// v1.1.228 에서 모서리를 별도 파트로 떼면서 그 역할이 모서리 파트로 넘어갔다.
// 같은 자리에 체류까지 겹치면 거기 2초를 머물며 쌓기만 한다.
// 전부 0 이면 dwellAtPartStart 가 바로 반환한다. 아크를 켜고 곧바로 배치 이동으로
// 들어간다. 키는 남겨둔다 — 되살릴 때 값만 넣으면 된다.
// (v1.1.224 에서 수직 0, v1.1.232 에서 수평·모서리 0)
const PART_START_DWELL_MS: Record<string, number> = {
  p1: 0, p3: 0, p7: 0, p9: 0,
  p4: 0, p10: 0,
  p5: 0, p11: 0,
};
// v1.1.205: 체류를 '제자리 정지'에서 '아주 짧은 거리를 아주 느리게 이동'으로 바꾼다.
// 위빙은 이동 궤적에 겹쳐서 나오는 기능이라 정지 상태에서는 위빙 모양이 안 나온다
// (2026-09-29 현장 확인). 다음 포인트 방향으로 이 거리만큼 체류 시간에 걸쳐 기어가면
// 위빙 한 주기(2Hz면 500ms)가 그 구간에 들어간다.
// 속도 모델: 실제 이동속도 = 5.795mm/s x 명령% (v1.1.130에서 실측 확인).
// 거리를 키우거나 체류 시간을 줄이면 명령%가 올라간다. 컨트롤러가 저속을 거부하면
// 이 값을 키울 것. 이동이 실패하면 예전처럼 제자리 정지로 대체한다.
// v1.1.211: 거리 3 -> 12mm, 속도를 '체류시간으로 역산'에서 '용접 속도 대비 비율'로 바꾼다.
// 이전 값은 3mm / 500ms = 6.0mm/s 인데 명령 1%가 5.795mm/s 라, 저속 이동이 아니라
// 사실상 용접 속도 그대로였다. 프런트에서 속도를 Math.round 로 정수화하고 1% 하한을
// 걸어둔 탓이다(robot-core의 clampMotionPercent 는 0.1%까지 받는다).
// 아크를 켠 직후 10~15mm 는 모재가 차가워 비드가 얇게 깔린다. 그 구간을 용접 속도의
// 절반으로 지나가 두껍게 채운다. 2026-09-30 모서리 미충전 사진 대응.
// 수평/수직의 CPM 이 다르므로 고정 시간이 아니라 그 파트의 용접 속도에서 계산한다.
// v1.1.213: 12mm/0.5 -> 5mm/0.7. 아크 트래킹 기준 전류 샘플링과 겹치지 않게 줄인다.
// welding_config.arc_tracking_refer_sample_start_ud = 8 은 위빙 8주기 뒤부터
// 기준 전류를 재라는 뜻이고, 2Hz 위빙이면 아크 ON 후 약 4초 지점이다.
// 12mm/0.5 는 수직 기준 0.23%(1.33mm/s)라 9.0초가 걸려 그 4초를 덮는다.
// 기어가기 중에는 절반 속도라 용융지와 전류가 정상 주행과 다른데, 하필 그 값이
// 기준으로 잡히면 남은 용접 내내 그 조건을 쫓게 된다.
// 5mm/0.7 이면 0.32%(1.86mm/s), 2.7초로 샘플링 시작 전에 끝난다.
// 거리를 다시 늘리려면 arc_tracking_refer_sample_start_ud 도 같이 밀어야 한다.
// (2026-09-30 기준 실측 용접 속도: 수직 0.4597%=2.66mm/s, 수평 0.7471%=4.33mm/s)
// [v1.1.224] 기어가기 해제(사용자 요청 2026-10-06).
// 기어가기는 수직에서만 쓰였는데 위에서 수직 체류를 0으로 뒀으므로 어차피
// 도달하지 않는다. 체류만 되살리고 기어가기는 끈 상태로 두고 싶을 때를 위해
// 플래그를 남긴다. 아래 기어가기 코드도 지우지 않고 그대로 둔다.
// 주의: 정지 상태에서는 위빙 궤적이 안 나온다(2026-09-29 현장 확인).
// 시작점 위빙이 필요해지면 이 값을 다시 켜고, 그때는 아크 트래킹의
// arc_tracking_refer_sample_start_ud 와 겹치지 않는지 같이 볼 것.
const PART_START_CREEP_ENABLED = false;
const PART_START_CREEP_MM = 5;
const PART_START_CREEP_SPEED_RATIO = 0.7;
const SPEED_MM_PER_SEC_PER_PCT = 5.795;
// robot-core 의 WeldBatch 가 쓰는 환산과 같은 값 (v1.1.130 실측).
const WELD_BATCH_SPEED_SCALE = 0.431;
async function dwellAtPartStart(
  point: TeachingPoint,
  nextPoint: TeachingPoint | undefined,
  active: boolean,
): Promise<void> {
  if (!active) return;
  const ms = PART_START_DWELL_MS[point.id] ?? 0;
  if (ms <= 0) return;
  const holdStill = async () => {
    await new Promise(resolve => setTimeout(resolve, ms));
  };
  // v1.1.210: 기어가기는 수직에서만 쓴다. 수평(P4/P10)은 v1.1.204처럼 제자리 정지로
  // 되돌린다. 2026-09-30 15:27 사고에서 기어가기가 수평 블렌드 이동과 겹쳐 모션이
  // 물렸다. v1.1.209에서 수평 블렌드를 없애 조건 자체는 사라졌지만, 시작점에 MoveL을
  // 하나 더 얹는 구조를 검증된 쪽(수직)에만 남긴다. 수직은 같은 기어가기로 정상
  // 동작이 확인된 상태다(2026-09-30 현장).
  if (!PART_START_CREEP_ENABLED) {
    log_weldingExecution.info(
      'welding.partStart.dwell',
      `파트 시작 체류: ${point.name} ${ms}ms (제자리 정지 - 기어가기 해제됨)`,
    );
    await holdStill();
    return;
  }
  const pointNum = parseInt((point.id ?? '').replace(/\D/g, ''), 10);
  if (!VERTICAL_POINT_NUMBERS.includes(pointNum)) {
    log_weldingExecution.info(
      'welding.partStart.dwell',
      `파트 시작 체류: ${point.name} ${ms}ms (수평 - 제자리 정지)`,
    );
    await holdStill();
    return;
  }
  // 보정을 빌려 쓴 포인트(자기 touchOffset이 없는 경우)는 여기서 절대좌표를 다시 만들면
  // 도착 때와 다른 자리로 튈 수 있다. 그럴 때는 기어가지 않고 그냥 멈춘다.
  if (!point.tcp || !nextPoint?.tcp || !point.touchOffset) {
    log_weldingExecution.info(
      'welding.partStart.dwell',
      `파트 시작 체류: ${point.name} ${ms}ms (제자리 정지)`,
    );
    await holdStill();
    return;
  }
  const dx = nextPoint.tcp.x - point.tcp.x;
  const dy = nextPoint.tcp.y - point.tcp.y;
  const dz = nextPoint.tcp.z - point.tcp.z;
  const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (!Number.isFinite(dist) || dist < PART_START_CREEP_MM * 2) {
    log_weldingExecution.info(
      'welding.partStart.dwell',
      `파트 시작 체류: ${point.name} ${ms}ms (구간이 짧아 제자리 정지)`,
    );
    await holdStill();
    return;
  }
  const k = PART_START_CREEP_MM / dist;
  const offset = [
    point.touchOffset.dx + dx * k,
    point.touchOffset.dy + dy * k,
    point.touchOffset.dz + dz * k,
    0,
    0,
    0,
  ];
  // 그 파트의 용접 속도(명령%)를 배치와 같은 식으로 구한 뒤 비율을 곱한다.
  // 반올림하지 않는다. 정수로 올리면 1%(=5.795mm/s)로 붙어 용접 속도와 같아진다.
  const rawSpeed = point.moveSpeed ?? 15;
  const weldPct = (point.velMode ?? 1) === 1
    ? (rawSpeed / 15) * WELD_BATCH_SPEED_SCALE
    : rawSpeed;
  const speedPct = Math.min(100, Math.max(0.1, weldPct * PART_START_CREEP_SPEED_RATIO));
  const mmPerSec = speedPct * SPEED_MM_PER_SEC_PER_PCT;
  const creepSec = PART_START_CREEP_MM / mmPerSec;
  log_weldingExecution.info(
    'welding.partStart.dwell',
    `파트 시작 체류: ${point.name} ${PART_START_CREEP_MM}mm 저속 이동 `
    + `(용접 ${weldPct.toFixed(2)}% x ${PART_START_CREEP_SPEED_RATIO} = ${speedPct.toFixed(2)}%, `
    + `${mmPerSec.toFixed(2)}mm/s, 약 ${creepSec.toFixed(1)}초)`,
  );
  try {
    const result = await moveToCartesianPosition(
      point.tcp,
      speedPct,
      100,
      100,
      -1,
      1,
      offset,
      undefined,
      point.toolNum ?? 3,
      point.userNum ?? 0,
      0,
    );
    if (result?.status_code !== 200) {
      log_weldingExecution.warn(
        'welding.partStart.dwell.fallback',
        `파트 시작 저속 이동 실패 (status=${result?.status_code}) - 제자리 정지로 대체`,
      );
      await holdStill();
    }
  } catch (error) {
    log_weldingExecution.warn(
      'welding.partStart.dwell.error',
      `파트 시작 저속 이동 오류 - 제자리 정지로 대체`,
      { error: String(error) },
    );
    await holdStill();
  }
}
// [v1.1.252] 수직 시작점을 내려서 시작했을 때(verticalStartDropZ), 내린 구간만 빠르게 올라온다
// (사용자 요청 2026-10-14). 아크·위빙을 켠 뒤, 내린 자리에서 원래 시작점(교시 + 터치 보정)까지
// 별도 직선 이동(블렌드 -1, 완료까지 기다림)을 VERTICAL_DROP_RISE_CPM 으로 하고, 그다음
// 배치(원래 시작점 -> 끝점)는 파트 용접 속도로 간다. 예: 수직 16cpm 이면 아래 10mm 만 20cpm.
// 기어가기(v1.1.205, 시작 구간 저속 MoveL)와 같은 구조이고 속도만 빠른 쪽이다.
// 2026-09-30 사고(기어가기 MoveL + 블렌드 50 이 모션을 물림)는 블렌드가 있을 때만 났고,
// 지금 용접 이동은 전부 블렌드 -1 이다. 블렌드를 되살릴 때는 이 이동도 같이 볼 것.
// 속도 환산은 배치와 같은 식: 명령% = (cpm / 15) x 0.431.
// 20cpm = 0.575% = 약 3.3mm/s 라 10mm 에 약 3초. 아크 트래킹 보정 시작(위빙 8주기, 약 4초)
// 전에 끝난다. 이동이 실패하면 경고만 남기고 그 자리에서 배치로 넘어간다.
// [v1.1.266] 고정 20cpm -> 수직 첫 포인트(P3/P9, 파트 조건 포인트) 속도의 +30% (사용자 요청 2026-10-19).
// 갭에 따라 파트 속도가 바뀌므로 상승 속도도 따라가게 한다. 속도 값이 없으면 종전 20cpm.
const VERTICAL_DROP_RISE_RATIO = 1.3;
const VERTICAL_DROP_RISE_FALLBACK_CPM = 20;
async function riseFromVerticalDrop(point: TeachingPoint, dropZ: number): Promise<void> {
  if (dropZ === 0 || !point.tcp) return;
  const t = point.touchOffset;
  const offset = t ? [t.dx, t.dy, t.dz, 0, 0, 0] : [0, 0, 0, 0, 0, 0];
  const baseCpm = point.moveSpeed > 0 ? point.moveSpeed : VERTICAL_DROP_RISE_FALLBACK_CPM / VERTICAL_DROP_RISE_RATIO;
  const riseCpm = baseCpm * VERTICAL_DROP_RISE_RATIO;
  const speedPct = Math.min(100, Math.max(0.1, (riseCpm / 15) * WELD_BATCH_SPEED_SCALE));
  const mmPerSec = speedPct * SPEED_MM_PER_SEC_PER_PCT;
  log_weldingExecution.info(
    'welding.partStart.verticalRise',
    `수직 시작 ${point.name}: 아래 ${-dropZ}mm 구간을 ${riseCpm.toFixed(1)}cpm(파트 ${baseCpm}cpm x ${VERTICAL_DROP_RISE_RATIO}) 으로 상승 `
    + `(${speedPct.toFixed(3)}%, ${mmPerSec.toFixed(2)}mm/s, 약 ${(-dropZ / mmPerSec).toFixed(1)}초)`,
  );
  try {
    const result = await moveToCartesianPosition(
      point.tcp,
      speedPct,
      100,
      100,
      -1,
      1,
      offset,
      undefined,
      point.toolNum ?? 3,
      point.userNum ?? 0,
      0,
    );
    if (result?.status_code !== 200) {
      log_weldingExecution.warn(
        'welding.partStart.verticalRise.failed',
        `수직 시작 상승 이동 실패 (status=${result?.status_code}) - 그 자리에서 배치로 진행`,
      );
    }
  } catch (error) {
    log_weldingExecution.warn(
      'welding.partStart.verticalRise.error',
      `수직 시작 상승 이동 오류 - 그 자리에서 배치로 진행`,
      { error: String(error) },
    );
  }
}
// 시작점 확인 터치 (v1.1.164, 드라이런 전용).
// 터치 보정을 적용해 시작점에 도착한 뒤, 접합부까지 실제로 얼마나 남았는지 -X로 한 번 더
// 탐색해서 남긴다. 2026-09-21 세트에서 좌우 점화 시간이 1.29/1.36초(좌) vs 1.60/1.58초(우)로
// 갈렸는데, 그게 보정이 덜 먹어서 생긴 위치 차이인지 다른 원인인지 가리기 위한 진단이다.
// 실제 용접에서는 돌지 않는다(드라이런에서만). 코어가 find-dx COMPLETE: delta=..를 로그에
// 남기므로 좌우 값을 비교하면 된다.
// 탐색이 끝나면 접촉점에서 retract_distance(10mm)만큼 물러난 자리에 서므로,
// 같은 좌표·같은 보정으로 다시 이동해 원위치시킨다.
// v1.1.173: 비활성화. 2026-09-22 드라이런에서 P9 확인 터치가 접촉을 감지하지 못하고
// -X 45mm를 밀고 들어가 U셀을 밀었다(code=185). 진단 목적(점화 지연 원인)은 이미 결론이 났다.
const START_GAP_VERIFY_ENABLED = false;
async function verifyStartGap(
  point: TeachingPoint,
  offsetFlag: number,
  offset: number[],
  active: boolean,
): Promise<void> {
  if (!START_GAP_VERIFY_ENABLED || !active || !point.tcp) return;
  log_weldingExecution.info('welding.startGap.begin', `시작점 확인 터치: ${point.name} (-X)`);
  try {
    const result = await findDx(-1);
    const delta = result?.data?.delta_x;
    if (result?.status_code === 200 && delta !== undefined) {
      log_weldingExecution.info(
        'welding.startGap.result',
        `시작점 확인 터치: ${point.name} 남은 거리 ${Math.abs(delta).toFixed(2)}mm`,
        { deltaX: delta },
      );
    } else {
      log_weldingExecution.warn('welding.startGap.failed', `시작점 확인 터치 실패: ${point.name}`, {
        status: result?.status_code,
      });
    }
  } catch (error) {
    log_weldingExecution.warn('welding.startGap.error', `시작점 확인 터치 오류: ${point.name}`, {
      error: String(error),
    });
  }
  const back = await moveToCartesianPosition(
    point.tcp,
    30,
    100,
    100,
    -1,
    offsetFlag,
    offset,
    undefined,
    point.toolNum ?? 3,
    point.userNum ?? 0,
    0,
  );
  if (back?.status_code !== 200) throw new Error('시작점 확인 터치 후 복귀 이동 실패');
}
// v1.1.212: 횡단 전환 후퇴가 도달 불가로 실패하면 거리를 줄여 다시 시도한다.
//
// 2026-09-30 15:59 로그: P1(좌측 상단, z=554)에서 base +X 100mm 후퇴가
//   MoveL() -> code=112 | 직선이동 실패
// 로 거부됐다. 그 4ms 뒤 홈 MoveJ 가 나가면서, 물러나지 않은 자리에서 팔이 움직여
// 와이어가 모재를 스쳤다. 그리고 여기서 예외를 던지는 바람에 용접 사이클도 중단됐다
// (같은 로그에서 16:01 수동 와이어 작업 -> 16:03 터치센싱 재시작).
//
// 그래서 후퇴 거리를 키우면 안 된다. 닿는 거리까지 단계적으로 줄인다.
// 끝까지 안 되면 경고만 남기고 진행한다. 후퇴 실패가 사이클 중단 사유는 아니다.
const CROSS_RETRACT_RATIOS = [1, 0.7, 0.45, 0.25];
const CROSS_RETRACT_MIN_MM = 15;
// v1.1.214: 한 번 성공한 거리를 포인트별로 기억해 다음 사이클부터 바로 쓴다.
// 도달 가능 여부는 그 포인트의 자세가 정하는 값이라 사이클마다 달라지지 않는다.
// 기억이 없으면 종전처럼 큰 거리부터 시도한다. 성공만 기억하고 실패는 안 남긴다
// (티칭을 고치면 다시 늘어날 수 있어야 한다). 새로고침하면 초기화된다.
const crossRetractLearnedMm = new Map<string, number>();
async function retreatBaseX(
  point: TeachingPoint,
  requestedMm: number,
  speed: number,
): Promise<number> {
  if (!point.tcp || requestedMm <= 0) return 0;
  const key = point.id ?? point.name ?? '';
  const learned = crossRetractLearnedMm.get(key);
  const candidates = CROSS_RETRACT_RATIOS
    .map(ratio => Math.round(requestedMm * ratio))
    .filter(mm => mm >= CROSS_RETRACT_MIN_MM);
  const narrowed = learned === undefined
    ? candidates
    : candidates.filter(mm => mm <= learned);
  const tryList = narrowed.length > 0 ? narrowed : candidates;
  if (learned !== undefined && tryList[0] !== candidates[0]) {
    log_weldingExecution.info(
      'welding.partTransition.retract.learned',
      `${key} 이전에 성공한 후퇴 ${learned}mm 부터 시도`,
    );
  }
  for (const mm of tryList) {
    let status: number | undefined;
    let code: unknown;
    try {
      const res = await moveToCartesianPosition(
        point.tcp,
        speed,
        100,
        100,
        -1,
        1,
        [mm, 0, 0, 0, 0, 0],
        undefined,
        point.toolNum ?? 3,
        point.userNum ?? 0,
        0,
      );
      status = res?.status_code;
      code = res?.result;
    } catch (error) {
      code = String(error);
    }
    if (status === 200) {
      crossRetractLearnedMm.set(key, mm);
      return mm;
    }
    log_weldingExecution.warn(
      'welding.partTransition.retract.retry',
      `후퇴 ${mm}mm 실패 (status=${status ?? '-'} code=${String(code)}) - 거리를 줄여 재시도`,
    );
  }
  return 0;
}
// [v1.1.253] 수직 끝(P1/P7)에서 빠져나오는 경로 (사용자 요청 2026-10-15).
// 실제 현장 U셀은 수직재 위가 가로 판으로 막혀 있다. 종전의 토치축 후퇴(위·바깥)나
// 홈 MoveJ 의 곡선 경로가 그 판에 닿을 수 있다. 위로 올라가지 않고 아래로 빠진다.
//   [v1.1.255] 뒤로 한 번: 뒷판에서 +X 20mm(P7 40mm), U셀 가운데 쪽(P1 +Y / P7 -Y) 20mm,
//              높이 그대로 직선(MoveL, 블렌드 -1) 1회. 그다음 호출한 쪽에서 홈 MoveJ.
//   (v1.1.253~254 의 아래로 -Z 150mm 는 뺐다. 홈이 낮은 자세라 홈 MoveJ 가 시작부터
//    아래·몸쪽으로 내려가는 것을 2026-10-15 드라이런 영상에서 확인. 내려가는 동작이 중복이었다.)
//   (v1.1.254 삭제) 앞으로 +X 150mm - 2026-10-15 드라이런 P7 에서 code=38 로 거부되어 뺐다.
// 기준은 끝점의 실제 자리(교시 + 터치 보정)다. 각 단계가 거부되면 그 단계 거리를
// 75%, 50% 로 줄여 다시 시도하고(v1.1.257), 그래도 안 되면 남은 단계는 건너뛰고 false 를 돌려준다.
// 쓰는 곳: 용접 마지막 종료, 파트 전환(횡단) 후퇴. 터치센싱 끝은 touchSensing.ts 에 같은 경로.
// [v1.1.278] 1.1.274 의 '아래로 150mm' 를 다시 뺀다. 펜던트에서 터치센싱 끝 P7 -> 홈 때 로봇이
// 이리저리 꺾이며 이상하게 움직였다(2026-10-26 현장). 1.1.273 과 같이 뒤로 한 번 -> 홈 직선.
const VERTICAL_END_POINT_IDS = ['p1', 'p7'];
const VERTICAL_EXIT_BACK_MM = 20;
// [v1.1.254] P7 은 뒤로 더 뺀다(2026-10-15 현장 요청).
// [v1.1.256] 40 -> 100mm. 홈 MoveJ 에서 J1 이 약 42도 돌며 토치 끝이 로봇에서 먼 쪽(뒷판 쪽)으로
// 부풀어 지나간다(반경 약 575mm 기준 약 40mm). 40mm 로는 뒷판에 거의 닿았다(2026-10-15 영상).
// [v1.1.257] 100mm 는 code=38 로 거부되고 50mm 재시도로 갔다(2026-10-15 09:24). 80mm 로 하고
// 재시도를 80 -> 60 -> 40 으로 나눈다(비율 1, 0.75, 0.5).
// [v1.1.258] 80 -> 60mm. 80mm 는 code=38 로 거부되고 60mm 로 성공(2026-10-15 09:24, 09:59 두 번).
// 재시도는 45 -> 30mm (P7 재교시·터치 보정으로 60mm 도 거부될 때 대비).
const VERTICAL_EXIT_BACK_MM_P7 = 60;
const VERTICAL_EXIT_CENTER_MM = 20;
const isVerticalEndPointId = (pointId?: string): boolean =>
  VERTICAL_END_POINT_IDS.includes((pointId ?? '').toLowerCase());
async function exitFromVerticalEnd(point: TeachingPoint, speed: number): Promise<boolean> {
  if (!point.tcp) return false;
  const isP7 = (point.id ?? '').toLowerCase() === 'p7';
  const center = isP7 ? -1 : 1;
  const back = isP7 ? VERTICAL_EXIT_BACK_MM_P7 : VERTICAL_EXIT_BACK_MM;
  const t = point.touchOffset;
  const base = t ? [t.dx, t.dy, t.dz] : [0, 0, 0];
  const steps: { label: string; target: number[] }[] = [
    { label: '뒤로', target: [back, center * VERTICAL_EXIT_CENTER_MM, 0] },
  ];
  let reached = [0, 0, 0];
  for (const step of steps) {
    let ok = false;
    for (const ratio of [1, 0.75, 0.5]) {
      const v = reached.map((p, k) => p + (step.target[k] - p) * ratio);
      let status: number | undefined;
      try {
        // [v1.1.394] P7 빠지기는 천천히(moveStopCheck P7_EXIT_SLOW)
        const res = await moveToCartesianPosition(
          point.tcp,
          isP7 ? Math.min(speed, P7_EXIT_SLOW.vel) : speed,
          isP7 ? P7_EXIT_SLOW.acc : 100,
          100,
          -1,
          1,
          [base[0] + v[0], base[1] + v[1], base[2] + v[2], 0, 0, 0],
          undefined,
          point.toolNum ?? 3,
          point.userNum ?? 0,
          0,
        );
        status = res?.status_code;
      } catch {
        status = undefined;
      }
      if (status === 200) {
        reached = v;
        ok = true;
        log_weldingExecution.info(
          'welding.verticalExit.step',
          `${point.name} 빠져나오기 ${step.label}${ratio < 1 ? ` (${Math.round(ratio * 100)}% 거리)` : ''} [${v.map(n => n.toFixed(0)).join(', ')}]`,
        );
        break;
      }
      log_weldingExecution.warn(
        'welding.verticalExit.retry',
        `${point.name} 빠져나오기 ${step.label} 실패 (status=${status ?? '-'})${ratio > 0.5 ? ' - 더 짧게 재시도' : ''}`,
      );
    }
    if (!ok) {
      log_weldingExecution.warn(
        'welding.verticalExit.none',
        `${point.name} 빠져나오기 중단 - 남은 단계를 건너뛰고 홈으로 간다. 주변 간섭을 확인할 것`,
      );
      return false;
    }
  }
  return true;
}
// v1.1.215: 용접 중 화면의 "현재 포인트" 표시를 시간으로 따라가게 한다.
//
// 배치 이동은 블로킹 호출 하나라, 시작할 때 첫 포인트를 찍고 끝난 뒤에 나머지를
// 몰아서 갱신했다. 그래서 수직 200초 내내 중간 포인트로 표시되다가 끝나는 순간
// 끝 포인트로 건너뛰었다. v1.1.209 에서 경유점을 없애며 배치 하나가 용접부 전체가
// 되어 더 두드러졌다.
//
// 실제 좌표를 읽어서 맞추는 방법은 안 된다. 블로킹 이동 중에는 getState() 가
// 캐시값을 돌려주므로 ZMQ 로 나가는 위치도 멈춰 있다([AnalogIn] 이 한 값으로
// 고정되는 것과 같은 이유).
//
// 그래서 명령 속도와 포인트 간 거리로 통과 시각을 계산해 타이머로 넘긴다.
// 표시 전용이고 로봇에 아무것도 보내지 않는다. 추정이므로 트래킹 보정이나
// 감속으로 실제와 조금 어긋날 수 있고, 속도 오버라이드(default_ovl)는 반영하지
// 않는다. 정확한 추종이 필요해지면 getState() 락 분리가 전제다.
function tcpDistanceMm(a: number[], b: number[]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const dz = b[2] - a[2];
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}
function scheduleBatchPointIndex(
  fromTcp: number[] | null,
  batchPoints: BatchMovePoint[],
  batchIndices: number[],
  weldPct: number,
  mark: (index: number) => void,
): () => void {
  const mmPerSec = weldPct * SPEED_MM_PER_SEC_PER_PCT;
  if (!fromTcp || !(mmPerSec > 0) || batchPoints.length < 2) return () => {};
  const timers: ReturnType<typeof setTimeout>[] = [];
  let acc = 0;
  let from = fromTcp;
  for (let k = 0; k < batchPoints.length - 1; k++) {
    const to = batchPoints[k].tcp;
    acc += tcpDistanceMm(from, to);
    from = to;
    const atMs = (acc / mmPerSec) * 1000;
    if (!Number.isFinite(atMs) || atMs <= 0) continue;
    const nextIndex = batchIndices[k + 1];
    timers.push(setTimeout(() => mark(nextIndex), atMs));
  }
  return () => timers.forEach(t => clearTimeout(t));
}
function partWirePlan(point: TeachingPoint): { retractMm: number; feedMm: number } | null {
  const id = (point.id ?? '').toLowerCase();
  const n = parseInt(id.replace(/\D/g, ''), 10);
  if (!Number.isFinite(n)) return null;
  if (VERTICAL_POINT_NUMBERS.includes(n)) return VERTICAL_WIRE_PLAN;
  return HORIZONTAL_WIRE_PLAN[id] ?? HORIZONTAL_WIRE_DEFAULT;
}
// [v1.1.399] 수평 토치 각도 범위 검사(바닥에서 20~85도 밖이면 시작 안 함, 1.1.334) 켜기/끄기.
// 사용자 요청(2026-12-29): 한 번 시험하려고 끔. 끄면 범위 밖이어도 시작하고 경고 로그만 남긴다.
// 시험 뒤 다시 켜려면 true 로.
const HORIZONTAL_ANGLE_RANGE_CHECK = false;
// [v1.1.391] 오른쪽 토치 자세를 왼쪽 좌우 대칭으로(항상, UcellSelect mirrorTorchFromLeft 주석 참고).
// 바꾼 자세마다 관절 계산(IK, 티칭 관절 기준)을 해 보고, 한 포인트라도 안 되면 그 파트는 티칭 자세 그대로 둔다
// (사용자 결정 2026-12-23). 된 파트는 관절도 IK 결과로 바꾼다(관절을 쓰는 전환 이동도 바뀐 자세로 가도록).
// 2패스는 이 결과를 복사해 만들므로 같이 바뀐다. 실행 안 하는 파트는 그대로.
async function applyRightMirror(
  parts: ExecutablePart[],
  teachingPoints: TeachingPoint[],
  toolOffset: ToolOffsetXYZ,
): Promise<ExecutablePart[]> {
  const out: ExecutablePart[] = [];
  for (const part of parts) {
    const isRight = part.savedPoints.some(pt => !!RIGHT_MIRROR_SOURCE[pt.id.toLowerCase()]);
    if (!part.shouldExecute || !isRight) {
      out.push(part);
      continue;
    }
    const changed: TeachingPoint[] = [];
    const info: { point: string; from: string; rotDeg: number; maxJointDeg: number }[] = [];
    let fail: string | null = null;
    for (const pt of part.savedPoints) {
      const src = RIGHT_MIRROR_SOURCE[pt.id.toLowerCase()];
      if (!src) {
        changed.push(pt);
        continue;
      }
      const left = teachingPoints.find(p => p.id.toLowerCase() === src && p.isSaved && p.tcp);
      if (!pt.tcp || !left?.tcp) {
        fail = `${pt.id}: 짝 ${src} 티칭 없음`;
        break;
      }
      const m = mirrorTorchFromLeft(pt.tcp, left.tcp, toolOffset);
      if (!m) {
        fail = `${pt.id}: 토치 방향 계산 안 됨`;
        break;
      }
      const ref = pt.joints && pt.joints.length === 6 ? pt.joints : null;
      const pose = [m.tcp.x, m.tcp.y, m.tcp.z, m.tcp.rx, m.tcp.ry, m.tcp.rz];
      const joints = ref ? await getInverseKin(pose, ref) : null;
      if (!ref || !joints) {
        fail = `${pt.id}: 관절 계산(IK) 안 됨`;
        break;
      }
      const maxJointDeg = Math.max(...joints.map((j, i) => Math.abs(j - ref[i])));
      info.push({ point: pt.id, from: src, rotDeg: +m.rotDeg.toFixed(1), maxJointDeg: +maxJointDeg.toFixed(1) });
      changed.push({ ...pt, tcp: m.tcp, joints });
    }
    if (fail) {
      log_weldingExecution.warn(
        'welding.rightMirror.skip',
        `오른쪽 좌우 대칭 안 함: ${part.name} (${fail}) -> 티칭 자세 그대로`,
      );
      out.push(part);
    } else {
      log_weldingExecution.info(
        'welding.rightMirror',
        `오른쪽 좌우 대칭: ${part.name} ${info.map(a => `${a.point}<-${a.from} 회전 ${a.rotDeg}도, 관절 최대 ${a.maxJointDeg}도`).join(' / ')}`,
        { points: info },
      );
      out.push({ ...part, savedPoints: changed });
    }
  }
  return out;
}
// [v1.1.394] 수평 1패스: 시작점(P4/P10) 토치 자세(rx, ry, rz)를 끝점까지 그대로 쓴다(사용자 결정 2026-12-28).
// 1.1.382 는 작업각만 시작점 값으로 맞춰 진행각·토치 축 돌림은 P5·P6(P11·P12) 티칭 값이었고, 실제 용접은
// 시작점 -> 끝점 단일 MoveL 이라 진행하며 자세가 서서히 바뀌었다. 위치(x, y, z)는 그대로.
// 바꾼 포인트마다 IK(티칭 관절 기준)를 해 보고, 하나라도 안 되면 그 파트는 종전대로(작업각만 맞춤, addSecondPasses).
// 된 파트는 관절도 IK 값으로. 오른쪽은 applyRightMirror 뒤라 대칭으로 바꾼 P10 자세를 쓴다.
// 수평 2패스는 이 결과를 복사해 만들므로 같이 유지된다. 수직·실행 안 하는 파트는 그대로.
async function applyHorizontalHold(
  parts: ExecutablePart[],
  isHorizontal: (part: ExecutablePart) => boolean,
): Promise<ExecutablePart[]> {
  const out: ExecutablePart[] = [];
  for (const part of parts) {
    const start = part.savedPoints.find(pt => pt.tcp);
    if (!part.shouldExecute || !isHorizontal(part) || !start?.tcp) {
      out.push(part);
      continue;
    }
    const s = start.tcp;
    const changed: TeachingPoint[] = [];
    const info: { point: string; from: number[]; maxJointDeg: number }[] = [];
    let fail: string | null = null;
    for (const pt of part.savedPoints) {
      if (pt === start || !pt.tcp) {
        changed.push(pt);
        continue;
      }
      const tcp = { ...pt.tcp, rx: s.rx, ry: s.ry, rz: s.rz };
      const ref = pt.joints && pt.joints.length === 6 ? pt.joints : null;
      const joints = ref ? await getInverseKin([tcp.x, tcp.y, tcp.z, tcp.rx, tcp.ry, tcp.rz], ref) : null;
      if (!ref || !joints) {
        fail = `${pt.id}: 관절 계산(IK) 안 됨`;
        break;
      }
      const maxJointDeg = Math.max(...joints.map((j, i) => Math.abs(j - ref[i])));
      info.push({
        point: pt.id,
        from: [pt.tcp.rx, pt.tcp.ry, pt.tcp.rz].map(n => +n.toFixed(1)),
        maxJointDeg: +maxJointDeg.toFixed(1),
      });
      changed.push({ ...pt, tcp, joints });
    }
    if (fail) {
      log_weldingExecution.warn(
        'welding.horizontalHold.skip',
        `수평 시작 자세 유지 안 함: ${part.name} (${fail}) -> 작업각만 맞춤`,
      );
      out.push(part);
    } else {
      const to = [s.rx, s.ry, s.rz].map(n => n.toFixed(1)).join(', ');
      log_weldingExecution.info(
        'welding.horizontalHold',
        `수평 시작 자세 유지: ${part.name} [${to}] <- ${info.map(a => `${a.point} [${a.from.join(', ')}], 관절 최대 ${a.maxJointDeg}도`).join(' / ')}`,
        { start: start.id, to: [s.rx, s.ry, s.rz], points: info },
      );
      out.push({ ...part, savedPoints: changed });
    }
  }
  return out;
}
async function runWirePulse(
  direction: WireDirection,
  amountMm: number,
  tag: string,
  detail: string,
): Promise<void> {
  const ms = wireFeedDurationMs(amountMm, direction);
  if (ms <= 0) return;
  log_weldingExecution.info(tag, `${detail} ${direction} ${amountMm}mm (${ms}ms)`);
  const result = await pulseWireFeedMs(direction, ms);
  if (!result.stopped) throw new Error('와이어 송급 정지 실패 - 비상정지로 즉시 멈추세요');
  if (!result.ok) log_weldingExecution.warn(`${tag}.fail`, `와이어 보정 실패: ${result.error ?? ''}`);
}
// ① 후퇴 위치에서 당기기 (이동 중 간섭 방지)
async function retractWireBeforeTransition(point: TeachingPoint): Promise<void> {
  const plan = partWirePlan(point);
  if (!plan || plan.retractMm <= 0) return;
  await runWirePulse('reverse', plan.retractMm, 'welding.partTransition.wireRetract',
    `파트 전환 와이어 당기기: ${point.name}`);
}
// ② 시작점 도착 후 밀기 (아크 ON 직전)
async function feedWireAtPartStart(point: TeachingPoint): Promise<void> {
  const plan = partWirePlan(point);
  if (!plan || plan.feedMm <= 0) return;
  await runWirePulse('forward', plan.feedMm, 'welding.partStart.wireFeed',
    `파트 시작 와이어 밀기: ${point.name}`);
}
export interface WeldingExecutionContext {
  stopRef: React.MutableRefObject<boolean>;
  setCurrentPointIndex: (index: number) => void;
  showAlert: (
    message: string,
    options?: { type?: 'error' | 'warning' | 'info' | 'success'; title?: string },
  ) => void;
  setLastWeldingResult: (result: WeldingResult | null) => void;
  setArcActive?: (active: boolean) => void;
  // [v1.1.371] 진행 중 포인트 id·실행 순서 개수를 화면에 알린다(하이라이트·진행률용)
  setCurrentPointInfo?: (id: string | null, total: number) => void;
}
export async function executeWelding(
  teachingPoints: TeachingPoint[],
  robotState: RealtimeRobotStatus | null,
  simMode: boolean,
  context: WeldingExecutionContext,
  jobId?: number,
  jobName?: string,
  options?: WeldingStartOptions,
): Promise<WeldingResult | null> {
  const { stopRef, setCurrentPointIndex, showAlert, setLastWeldingResult, setArcActive: setArcActiveRaw } = context;
  // [v1.1.288] Blackfly 촬영: 아크 표시가 켜지고 꺼질 때 촬영 시작/정지 신호를 보낸다.
  // 실제 용접(아크 ON)일 때만 blackflyRunId 가 생긴다. Dry Run·시뮬레이션·용접 테스트는 보내지 않는다.
  // 신호는 응답을 기다리지 않으므로 용접 흐름에 영향이 없다.
  let blackflyRunId: string | null = null;
  const setArcActive = (active: boolean) => {
    setArcActiveRaw?.(active);
    if (!blackflyRunId) return;
    if (active) {
      const part = executableParts[partBoundaryInfo.pointPartIndices[Math.max(0, lastPointIndex)]]?.name ?? 'part';
      blackflyStart(blackflyRunId, part, jobName);
    } else {
      blackflyStop();
    }
  };
  // setCurrentPointIndex는 React state 갱신이라 이 함수 안에서 즉시 읽을 수 없다.
  // v1.1.133까지는 context.currentPointIndex(호출 시점에 복사된 숫자)를 읽어서,
  // 중단/실패 로그의 completedPoints가 항상 '용접 시작 직전 값'으로 기록됐다.
  // 로컬 변수로 직접 추적한다 (v1.1.134 수정).
  let lastPointIndex = -1;
  const markPointIndex = (index: number) => {
    lastPointIndex = index;
    setCurrentPointIndex(index);
    // [v1.1.371] 화면 포인트 목록 index 와 실행 순서 index 가 달라 id 로 넘긴다
    context.setCurrentPointInfo?.(weldingPoints[index]?.id ?? null, weldingPoints.length);
  };
  const startFromClosest = options?.startFromClosest ?? false;
  const currentTcp = options?.currentTcp;
  const isDryRun = options?.isDryRun ?? false;
  const isWeldingTest = options?.isWeldingTest ?? false;
  const totalTimer = log_weldingExecution.startTimer();
  const startedAt = new Date();
  log_weldingExecution.info('welding.start', simMode ? '시뮬레이션 시작' : '용접 시작', {
    simMode,
    startFromClosest,
    hasTcp: !!currentTcp,
  });
  try {
    const partOrder = await getWeldingPartOrder();
    if (partOrder.length > 0) {
      setWeldingPartOrder(partOrder.map(p => ({ part_name: p.part_name, points: p.points })));
      log_weldingExecution.info('welding.partOrder', '용접 파트 순서 로드', {
        order: partOrder.map(p => `${p.execution_order}:${p.part_name}`),
      });
    }
  } catch {
  }
  const homePoint = teachingPoints.find(
    pt => pt.id === 'home' && pt.isSaved && pt.joints && pt.joints.length > 0,
  );
  if (!homePoint && !startFromClosest) {
    showAlert('Home 포인트가 저장되어 있지 않습니다.', { type: 'warning', title: '포인트 없음' });
    return null;
  }
  // [v1.1.323] 시작 전 J1 확인. 뒤집힌 자세에서 홈 MoveJ 를 보내면 J1 이 크게 돈다.
  // moveStopCheck.ts checkStartJ1 참고.
  const j1Check = await checkStartJ1(teachingPoints);
  if (!j1Check.ok) {
    showAlert(j1Check.message ?? '로봇 자세 확인 필요', { type: 'error', title: '용접 시작 안 함' });
    return null;
  }
  const partWeldEnabled = options?.partWeldEnabled;
  const twoPassHorizontal = options?.twoPassHorizontal ?? false;
  const twoPassSettings = options?.twoPassSettings ?? DEFAULT_SECOND_PASS_SETTINGS;
  // [v1.1.379] 수직 2패스(gap 큰 블록 시험용). UcellSelect addSecondPasses 주석 참고.
  const twoPassVertical = !!twoPassSettings.vertical?.enabled;
  // [v1.1.380] 수평 1패스 위치·뒤로(2패스 조건 창에서 넣음, 2패스를 안 켜도 적용)
  const firstPassShift = hasFirstPassShift(twoPassSettings);
  const isHorizontalPart = (part: { pointIds: readonly string[] }) =>
    part.pointIds.some(id => ['p4', 'p5', 'p6', 'p10', 'p11', 'p12'].includes(id.toLowerCase()));
  // [v1.1.334] 2패스 위치·뒤로 방향을 포인트마다 계산하려고 툴 좌표를 아크 켜기 전에 읽는다.
  // 3번 시도해도 실패하면 1패스도 시작하지 않는다(1패스만 끝나고 2패스를 못 하는 상황을 막음).
  let secondPassToolOffset: ToolOffsetXYZ | null = null;
  // [v1.1.382] 수평 1패스 각도 맞추기(시작점 P4/P10 각도)를 늘 하므로 수평 파트가 있으면 툴 좌표를 읽는다
  const hasHorizontalExec = getExecutableParts(teachingPoints, partWeldEnabled).some(p => p.shouldExecute && isHorizontalPart(p));
  // [v1.1.391] 오른쪽 좌우 대칭(applyRightMirror)도 툴 좌표가 필요하다
  const hasRightExec = getExecutableParts(teachingPoints, partWeldEnabled)
    .some(p => p.shouldExecute && p.pointIds.some(id => !!RIGHT_MIRROR_SOURCE[id.toLowerCase()]));
  if (twoPassHorizontal || twoPassVertical || firstPassShift || hasHorizontalExec || hasRightExec) {
    const toolId = teachingPoints.find(p => (p.id === 'p4' || p.id === 'p3') && p.isSaved)?.toolNum ?? 3;
    for (let attempt = 1; attempt <= 3 && !secondPassToolOffset; attempt++) {
      try {
        const tc = await getToolCoordWithID(toolId);
        const c = tc?.coord;
        if (Array.isArray(c) && c.length >= 3 && c.slice(0, 3).every(v => Number.isFinite(v)) && Math.hypot(c[0], c[1], c[2]) > 1) {
          secondPassToolOffset = { x: c[0], y: c[1], z: c[2] };
          log_weldingExecution.info('welding.twoPassTool', `2패스 방향 계산용 툴 ${toolId} 좌표 읽음`, { coord: c, attempt });
        } else {
          log_weldingExecution.warn('welding.twoPassTool', `툴 ${toolId} 좌표 값 이상`, { coord: c, attempt });
        }
      } catch (error) {
        log_weldingExecution.warn('welding.twoPassTool', `툴 ${toolId} 좌표 읽기 실패`, { attempt, error: String(error) });
      }
      if (!secondPassToolOffset && attempt < 3) await new Promise(resolve => setTimeout(resolve, 300));
    }
    if (!secondPassToolOffset) {
      showAlert(
        `툴 ${toolId} 좌표를 로봇에서 읽지 못해 시작하지 않습니다.\n로봇 연결을 확인한 뒤 다시 시작하세요.`,
        { type: 'error', title: '용접 시작 안 함' },
      );
      return null;
    }
  }
  // [v1.1.285] 수평 2패스. [v1.1.379] 수직 2패스도 같이. addSecondPasses 주석 참고.
  // [v1.1.391] 오른쪽 토치 자세를 왼쪽 좌우 대칭으로 바꾼 뒤 2패스·수평 각도 맞추기를 한다
  const mirroredParts = secondPassToolOffset
    ? await applyRightMirror(getExecutableParts(teachingPoints, partWeldEnabled), teachingPoints, secondPassToolOffset)
    : getExecutableParts(teachingPoints, partWeldEnabled);
  // [v1.1.394] 수평 1패스 시작 자세를 끝까지 유지(applyHorizontalHold), 그 뒤 2패스·작업각 맞추기
  const baseParts = secondPassToolOffset
    ? await applyHorizontalHold(mirroredParts, isHorizontalPart)
    : mirroredParts;
  const executableParts = addSecondPasses(
    baseParts,
    twoPassHorizontal,
    twoPassSettings,
    secondPassToolOffset,
  );
  if (firstPassShift) {
    const l = twoPassSettings.left, r = twoPassSettings.right;
    log_weldingExecution.info(
      'welding.firstPassShift',
      `수평 1패스 위치 조정: 왼쪽 ${l.firstOffsetZ ?? 0}mm / 오른쪽 ${r.firstOffsetZ ?? 0}mm`,
      { left: { offsetZ: l.firstOffsetZ ?? 0 }, right: { offsetZ: r.firstOffsetZ ?? 0 } },
    );
  }
  if (hasHorizontalExec) {
    // [v1.1.382] 수평 각도 맞추기 기록: 티칭 각도(포인트별). 1패스·2패스 모두 시작점(P4/P10) 각도로 맞춘다
    const taught = teachingPoints
      .filter(p => ['p4', 'p5', 'p6', 'p10', 'p11', 'p12'].includes(p.id) && p.isSaved && p.tcp)
      .map(p => ({ point: p.id, deg: Number(torchBackDirXZ(p.tcp!, secondPassToolOffset).deg.toFixed(1)) }));
    log_weldingExecution.info(
      'welding.horizontalAngle',
      `수평 각도: 티칭 ${taught.map(a => `${a.point} ${a.deg}도`).join(', ')} -> 시작점(P4/P10) 각도로 맞춤`,
      { taught },
    );
  }
  if (hasHorizontalExec) {
    // [v1.1.334] 포인트별 토치 각도 기록 + 이상하면(바닥에서 20~85도 밖) 시작 안 함
    // [v1.1.380] 수평 1패스 위치 조정 중이면 1패스 포인트도 같이 본다(같은 토치 방향 계산을 씀)
    const angles: { point: string; deg: number }[] = [];
    for (const part of executableParts) {
      if (!part.shouldExecute || !isHorizontalPart(part)) continue;
      for (const pt of part.savedPoints) {
        if (!pt.tcp) continue;
        angles.push({ point: pt.id, deg: Number(torchBackDirXZ(pt.tcp, secondPassToolOffset).deg.toFixed(1)) });
      }
    }
    log_weldingExecution.info(
      'welding.twoPassAngle',
      `수평 포인트별 토치 각도(바닥에서, 맞춘 뒤): ${angles.map(a => `${a.point} ${a.deg}도`).join(', ')}`,
      { angles, toolOffset: secondPassToolOffset },
    );
    const bad = angles.filter(a => !(a.deg >= 20 && a.deg <= 85));
    if (bad.length > 0 && !HORIZONTAL_ANGLE_RANGE_CHECK) {
      log_weldingExecution.warn(
        'welding.twoPassAngle',
        `수평 토치 각도 20~85도 밖(범위 검사 꺼짐, 그대로 진행): ${bad.map(a => `${a.point} ${a.deg}도`).join(', ')}`,
        { bad },
      );
    } else if (bad.length > 0) {
      showAlert(
        `수평 토치 각도 계산값이 이상해 시작하지 않습니다: ${bad.map(a => `${a.point} ${a.deg}도`).join(', ')}\n`
        + '툴 좌표(툴 번호·값)를 확인하세요.',
        { type: 'error', title: '용접 시작 안 함' },
      );
      return null;
    }
  }
  if (twoPassVertical) {
    // [v1.1.379] 수직 2패스 포인트별 토치 각도(수평면, 앞판 법선 +X 에서) 기록 + 이상하면(10~80도 밖) 시작 안 함
    const vAngles: { point: string; deg: number }[] = [];
    for (const part of executableParts) {
      if (!part.shouldExecute || !part.name.endsWith(' 2패스') || isHorizontalPart(part)) continue;
      const side: 'L' | 'R' = part.pointIds.some(id => id.toLowerCase() === 'p9') ? 'R' : 'L';
      for (const pt of part.savedPoints) {
        if (!pt.tcp) continue;
        vAngles.push({ point: pt.id, deg: Number(torchBackDirXY(pt.tcp, secondPassToolOffset, side).deg.toFixed(1)) });
      }
    }
    log_weldingExecution.info(
      'welding.twoPassVerticalAngle',
      `수직 2패스 포인트별 토치 각도(앞판 법선에서): ${vAngles.map(a => `${a.point} ${a.deg}도`).join(', ')}`,
      { angles: vAngles, toolOffset: secondPassToolOffset },
    );
    const vBad = vAngles.filter(a => !(a.deg >= 10 && a.deg <= 80));
    if (vBad.length > 0) {
      showAlert(
        `수직 2패스 토치 각도 계산값이 이상해 시작하지 않습니다: ${vBad.map(a => `${a.point} ${a.deg}도`).join(', ')}\n`
        + '툴 좌표(툴 번호·값)를 확인하세요.',
        { type: 'error', title: '용접 시작 안 함' },
      );
      return null;
    }
  }
  // [v1.1.339] 2패스만(사용자 요청 2026-12-02).
  // [v1.1.341] 한쪽 제한 없앰(사용자 요청 2026-12-03): 체크된 수평 파트 2패스를 모두 진행.
  // 양쪽이면 왼쪽 2패스 끝(가운데) -> 오른쪽 2패스 시작(P10)은 기존 횡단 전환(+X 후퇴 -> 홈 -> P10).
  // 1.1.340 일반 순서의 '왼 2패스 끝 -> 오른 수평 1패스 시작'과 같은 경로.
  // [v1.1.379] 수직 2패스만도 같이 본다. 체크된 쪽(수평/수직)의 2패스만 하고 나머지는 모두 건너뜀.
  const hOnlyRun = twoPassHorizontal && !!twoPassSettings.secondPassOnly;
  const vOnlyRun = twoPassVertical && !!twoPassSettings.vertical?.secondPassOnly;
  if (hOnlyRun || vOnlyRun) {
    const onlyParts = executableParts.filter(p => p.shouldExecute && p.name.endsWith(' 2패스'));
    const kindLabel = hOnlyRun && vOnlyRun ? '수평·수직' : hOnlyRun ? '수평' : '수직';
    if (onlyParts.length === 0) {
      showAlert(`2패스만: 실행할 ${kindLabel} 파트가 없습니다. 왼쪽 또는 오른쪽 ${kindLabel} 파트를 체크하세요.`, { type: 'warning', title: '용접 시작 안 함' });
      return null;
    }
    const partName = onlyParts.map(p => p.name.replace(/ 2패스$/, '')).join(', ');
    if (!window.confirm(`2패스만 진행합니다: ${partName}\n${kindLabel} 2패스 말고는 용접하지 않습니다. 계속할까요?`)) {
      log_weldingExecution.info('welding.twoPassOnly', `2패스만 확인창 취소 (${partName})`);
      return null;
    }
    log_weldingExecution.info('welding.twoPassOnly', `2패스만 진행: ${partName} (${kindLabel} 2패스 외 건너뜀)`, { startFromClosest, hOnlyRun, vOnlyRun });
  }
  if (twoPassHorizontal) {
    // [v1.1.320] 왼쪽/오른쪽 수평 2패스 조건을 따로 받는다.
    const same = '1패스와 같음';
    const describe = (tp: typeof twoPassSettings.left) =>
      `위치(토치 직각) ${tp.offsetZ}mm, 뒤로(토치 방향) ${tp.liftZ ?? 0}mm, 전류 ${tp.current ?? same}, 전압 ${tp.voltage ?? same}, `
      + `속도 ${tp.speed ?? same}, 위빙 ${tp.weavingType ?? same}, 폭 ${tp.weaveRange ?? same}, `
      + `주파수 ${tp.weaveFreq ?? same}, 체류 ${tp.weaveLeftStay ?? same}/${tp.weaveRightStay ?? same}`;
    log_weldingExecution.info(
      'welding.twoPass',
      `수평 2패스 ON: 왼쪽 ${horizontalSideOn(twoPassSettings, 'left') ? `[${describe(twoPassSettings.left)}]` : '안 함'} / 오른쪽 ${horizontalSideOn(twoPassSettings, 'right') ? `[${describe(twoPassSettings.right)}]` : '안 함'}`,
      { parts: executableParts.filter(p => p.shouldExecute).map(p => p.name), settings: twoPassSettings },
    );
  }
  if (twoPassVertical && twoPassSettings.vertical) {
    const same = '1패스와 같음';
    const describeV = (tp: typeof twoPassSettings.left) =>
      `위치(+앞판/-옆판) ${tp.offsetZ}mm, 뒤로 ${tp.liftZ ?? 0}mm, 전류 ${tp.current ?? same}, 전압 ${tp.voltage ?? same}, `
      + `속도 ${tp.speed ?? same}, 위빙 ${tp.weavingType ?? same}, 폭 ${tp.weaveRange ?? same}, `
      + `주파수 ${tp.weaveFreq ?? same}, 체류 ${tp.weaveLeftStay ?? same}/${tp.weaveRightStay ?? same}`;
    log_weldingExecution.info(
      'welding.twoPassVertical',
      `수직 2패스 ON: 왼쪽 ${verticalSideOn(twoPassSettings.vertical, 'left') ? `[${describeV(twoPassSettings.vertical.left)}]` : '안 함'} / 오른쪽 ${verticalSideOn(twoPassSettings.vertical, 'right') ? `[${describeV(twoPassSettings.vertical.right)}]` : '안 함'}`,
      { parts: executableParts.filter(p => p.shouldExecute).map(p => p.name), settings: twoPassSettings.vertical },
    );
  }
  const weldingPoints = flattenExecutableParts(executableParts);
  const partBoundaryInfo = getPartBoundaryInfo(executableParts);
  // [v1.1.237] idx 포인트가 속한 파트의 조건(전류·전압·위빙·속도·트래킹)을 읽을 포인트.
  // 모서리 파트([P3,P4] / [P9,P10])만 P4/P10 을 돌려주고, 그 외에는 idx 포인트 그대로다.
  // 모서리를 위->아래로 돌리면서 시작점 P3/P9 가 수직 파트의 시작점과 같아졌다.
  // 첫 포인트에서 읽으면 모서리가 수직 조건으로 돈다. getPartConditionPointId 참고.
  const conditionPointAt = (idx: number): TeachingPoint | undefined => {
    const pt = weldingPoints[idx];
    const part = executableParts[partBoundaryInfo.pointPartIndices[idx]];
    if (!pt || !part) return pt;
    const condId = getPartConditionPointId(part.pointIds);
    if (!condId || condId === part.pointIds[0]) return pt;
    return part.savedPoints.find(p => p.id === condId) ?? pt;
  };
  // [v1.1.241] 수직 파트 시작점(P3/P9)을 교시 좌표보다 Base -Z 로 내려서 시작한다
  // (사용자 요청 2026-10-12). 수직 비드가 모서리 비드 위에 겹쳐 시작되게 해서
  // 이어지는 자리를 메운다. 모서리 파트([P3,P4] / [P9,P10])도 P3/P9 에서 시작하지만
  // 그쪽은 조건 포인트가 P4/P10 이라 conditionPointAt 으로 걸러져 내리지 않는다.
  // 시작점 이동에만 붙인다. 끝점(P1/P7)과 터치 결과는 그대로다. "용접 계속"은
  // 멈춘 자리에서 이어가므로 적용하지 않는다.
  const VERTICAL_START_DROP_MM = 10;
  // [v1.1.246] 4파트도 내린다. 거리는 3mm (사용자 요청 2026-10-13).
  // P3/P9 가 모서리 바닥이라 10mm 는 바닥판으로 들어가므로 따로 둔다.
  // [v1.1.252] 3 -> 10mm (사용자 요청 2026-10-14). 아래 내린 구간은 riseFromVerticalDrop 이
  // 빠른 속도로 올라온다.
  // [v1.1.261] 10 -> 7mm (사용자 요청 2026-10-15). 20cpm 상승 구간도 내린 거리만큼이라 7mm 가 된다.
  // [v1.1.266] 7 -> 10mm (사용자 요청 2026-10-19). 상승 속도는 파트 속도 x 1.3.
  // [v1.1.363] 10 -> 8mm (사용자 요청 2026-12-11).
  const VERTICAL_START_DROP_MM_4PART = 8;
  const VERTICAL_START_POINT_IDS = ['p3', 'p9'];
  // [v1.1.243] 모서리 파트가 있을 때만. 4파트(227 구성)에서는 P3/P9 가 모서리 바닥이라
  // 10mm 내리면 바닥판으로 들어간다.
  const hasCornerPartsInRun = executableParts.some(part => isCornerPartPoints(part.pointIds));
  const verticalStartDropZ = (idx: number): number => {
    const dropMm = hasCornerPartsInRun ? VERTICAL_START_DROP_MM : VERTICAL_START_DROP_MM_4PART;
    const pt = weldingPoints[idx];
    if (!pt || !VERTICAL_START_POINT_IDS.includes(pt.id.toLowerCase())) return 0;
    if (!partBoundaryInfo.partStartIndices.includes(idx)) return 0;
    if (conditionPointAt(idx) !== pt) return 0;
    // [v1.1.384] 같은 쪽 수직 2패스도 하는 회차면 1패스는 원래 자리에서 시작하고 2패스만 내린다(사용자 요청 2026-12-22).
    // 2패스를 안 켰거나 '2패스만'(1패스 안 함)이면 지금처럼 내린다
    const part = executableParts[partBoundaryInfo.pointPartIndices[idx]];
    if (part && !part.name.endsWith(' 2패스')
      && executableParts.some(p => p.shouldExecute && p.name === `${part.name} 2패스`)) return 0;
    return -dropMm;
  };
  if (weldingPoints.length === 0) {
    showAlert('저장된 용접 포인트가 없습니다. (각 파트에 2개 이상 포인트 필요)', {
      type: 'warning',
      title: '포인트 없음',
    });
    return null;
  }
  let startPointIndex = 0;
  let paramPointIndex = 0;
  let closestCenterlineResult: ClosestCenterlineResult | null = null;
  if (startFromClosest && currentTcp) {
    closestCenterlineResult = findClosestCenterlinePoint(
      teachingPoints,
      currentTcp,
      partWeldEnabled,
      twoPassHorizontal,
      twoPassSettings,
    );
    if (closestCenterlineResult) {
      startPointIndex = closestCenterlineResult.segmentStartIndex;
      paramPointIndex = closestCenterlineResult.closestTeachingPointIndex;
    }
  }
  markPointIndex(startPointIndex);
  let totalPathDistance = 0;
  // 용접 구간만의 거리(파트 전환 이동 제외).
  let weldPathDistance = 0;
  let representativeCpm = 0;
  let totalExpectedDurationSec = 0;
  let segments: WeldingLogSegment[] = [];
  let firstWeldPoint = conditionPointAt(paramPointIndex) || weldingPoints[0];
  // 아크가 켜져 있을 가능성. 중단/실패 경로에서 아크를 끄기 위한 플래그다.
  // v1.1.143까지 handleStopped()는 로그만 저장했다. 2026-09-15에 용접 중 MoveL이
  // code=-4로 실패했을 때 아크가 66초 동안 켜진 채 남아 모재가 손상됐다. (v1.1.144)
  let arcMayBeOn = false;
  const handleStopped = async (completedPtIdx: number) => {
    if (blackflyRunId) blackflyStop();
    if (arcMayBeOn) {
      arcMayBeOn = false;
      log_weldingExecution.warn('welding.stopped.shutdown', '중단 감지 — 아크/위빙 즉시 종료');
      try {
        const { emergencyWeldingShutdown } = await import('../../../../utils');
        await emergencyWeldingShutdown();
      } catch {
        await safeEndWeave();
        await safeArcOff(500);
        await arcTraceControl({ flag: 0 }).catch(() => {});
      }
      setArcActive?.(false);
    }
    const result = await saveStoppedLog({
      startedAt,
      segments,
      weldingPoints,
      firstWeldPoint,
      completedPointIndex: completedPtIdx,
      jobId,
      jobName,
      simMode,
      isDryRun,
      startFromClosest,
      representativeCpm,
      totalExpectedDurationSec,
    });
    if (result) setLastWeldingResult(result);
    return result;
  };
  try {
    // 이전 비상정지/정지의 래치를 해제한다. 해제하지 않으면 robot-core가
    // 아크 ON을 거부한다. (v1.1.145)
    await clearStopLatch().catch(() => {});
    if (!robotState?.servo_enabled) await enableRobot();
    await endWeave().catch(() => {});
    if (!startFromClosest && !simMode) {
      const homeResult = await moveToJointWithStopCheck(
        homePoint!.joints!,
        homePoint!.moveSpeed,
        homePoint!.toolNum ?? 3,
        homePoint!.userNum ?? 0,
        stopRef,
      );
      if (homeResult.stopped) return await handleStopped(0);
      if (!homeResult.success) throw new Error('Home 이동 실패');
    }
    let configuredMinWeavingDistance = 50;
    try {
      const rs = await getRobotSettings();
      configuredMinWeavingDistance = rs.min_weaving_distance || 50;
    } catch {
    }
    firstWeldPoint = conditionPointAt(startPointIndex) ?? weldingPoints[startPointIndex];
    const hasWelding = isWeldingTest
      ? false
      : !!(firstWeldPoint.weldVoltage && firstWeldPoint.weldCurrent);
    if (hasWelding && !simMode) blackflyRunId = newBlackflyRunId();
    const hasWeaving = !!(firstWeldPoint.weavingType && firstWeldPoint.weavingType !== 'none');
    const weaveTypeCode = getWeaveTypeCode(firstWeldPoint.weavingType);
    // [v1.1.320] 위빙은 파트마다 그 파트 조건 포인트의 위빙 종류로 정한다.
    // 1.1.319 까지는 첫 파트(위 hasWeaving) 하나로 실행 전체를 정해서, 첫 파트에 위빙이
    // 없으면 뒤 파트에 위빙을 설정해 둬도 위빙·아크 트래킹이 모두 꺼졌다
    // (2026-11-25 15:53 오른쪽 2패스 실행, P10 위빙 없음).
    // 조건 포인트에 종류가 비어 있으면 예전처럼 첫 파트 값을 쓴다(startPartWelding 과 같은 순서).
    const partWeave = (pt?: TeachingPoint) => {
      const type = pt?.weavingType || firstWeldPoint.weavingType || null;
      const code = getWeaveTypeCode(type);
      return { has: !!type && type !== 'none' && code >= 0, code };
    };
    const runHasWeaving = (hasWeaving && weaveTypeCode >= 0) || partBoundaryInfo.partStartIndices
      .filter(idx => idx > startPointIndex)
      .some(idx => partWeave(conditionPointAt(idx) ?? weldingPoints[idx]).has);
    // v1.1.131: 1.0으로 복원(=보정 없음). 거리 x 6 / cpm 은 mm와 cm/min 사이의
    // 물리적으로 정확한 소요시간 계산이다. 0.68은 CPM 설정값이 실제 이동속도와
    // 어긋나 있던 시절(설정의 41~70%만 실제로 나감) 팝업 숫자를 억지로 맞추려고
    // 넣었던 값으로, v1.1.130에서 WELD_BATCH_SPEED_SCALE을 0.431로 바로잡아
    // CPM이 실제 cm/min과 일치하게 된 지금은 불필요하다.
    // 실측 대조(v1.1.130 DryRun): 수직 예상 117.7초/실제 122.2초, 수평 158.2초/159.7초.
    // 남는 2~4초 차이는 홈 복귀·접근 이동 등 고정 오버헤드.
    const CPM_CORRECTION_FACTOR = 1.0;
    let minSegmentDistance = Infinity;
    segments = [];
    // v1.1.137: 파트 전환 구간(다른 파트로 건너가는 이동)은 용접이 아니라 30% 속도로
    // 몇 초 만에 지나가는데, 예전에는 이 구간까지 용접 속도(cpm)로 환산해 예상 시간에
    // 더하고 있었다. 실측 예: 전환 1506.6mm가 예상에 479초를 얹어 1026.5초로 부풀려짐
    // (실제 546.5초). isSamePart은 이미 계산해두고 최소 위빙 거리 판정에만 쓰고 있었음.
    // 전환 구간은 expected_sec=0으로 두고 is_transition으로 표시한다.
    for (let i = 0; i < weldingPoints.length - 1; i++) {
      const dist = calculateDistance(weldingPoints[i].tcp, weldingPoints[i + 1].tcp);
      totalPathDistance += dist;
      const isSamePart =
        partBoundaryInfo.pointPartIndices[i] === partBoundaryInfo.pointPartIndices[i + 1];
      if (isSamePart && dist < minSegmentDistance) minSegmentDistance = dist;
      if (isSamePart) weldPathDistance += dist;
      const segmentCpm = weldingPoints[i + 1].moveSpeed || 50;
      const toPoint = weldingPoints[i + 1];
      // [v1.1.364] 생산 요약(이음 길이·2패스 길이)용 패스 구분. 2패스 포인트는 id 가 1패스와 같아 파트 이름으로 가린다.
      const segPartName = executableParts[partBoundaryInfo.pointPartIndices[i + 1]]?.name ?? '';
      segments.push({
        from: weldingPoints[i].id,
        to: toPoint.id,
        distance_mm: dist,
        cpm: segmentCpm,
        is_transition: !isSamePart,
        ...(isSamePart ? { pass: segPartName.endsWith(' 2패스') ? 2 : 1 } : {}),
        expected_sec: isSamePart ? ((dist * 6) / segmentCpm) * CPM_CORRECTION_FACTOR : 0,
        gap: toPoint.gap,
        weld_voltage: toPoint.weldVoltage,
        weld_current: toPoint.weldCurrent,
        weaving_type: toPoint.weavingType,
        weave_params: toPoint.weaveParams as unknown as Record<string, unknown>,
        touch_offset: toPoint.touchOffset,
      });
    }
    totalExpectedDurationSec = segments.reduce((sum, seg) => sum + seg.expected_sec, 0);
    representativeCpm = firstWeldPoint.moveSpeed || 50;
    if (hasWeaving) {
      const minWeavingDist = getMinimumWeavingDistance(
        firstWeldPoint.weaveParams.weaveRange,
        configuredMinWeavingDistance,
      );
      if (minSegmentDistance < minWeavingDist) {
        log_weldingExecution.warn(
          'welding.weaving.shortSegment',
          '포인트 간 거리가 위빙 권장 거리보다 짧음 (위빙 계속 진행)',
          {
            minSegmentDistance: minSegmentDistance.toFixed(1),
            minWeavingDist: minWeavingDist.toFixed(1),
          },
        );
      }
    }
    const { sequence: sequenceSettings, safety: safetySettings } = await loadWeldingSettings();
    // 아크 트래킹은 파트마다 다시 걸어야 한다 (v1.1.139).
    // 기준 전류를 아크 점화 직후 실측으로 잡는 설정(reference_type=0)에서, 파트마다
    // arcOn을 다시 하는데 트래킹을 용접 시작 때 한 번만 켜두면 첫 파트(수직 260A)에서
    // 잡은 기준이 다음 파트(수평 300A)에도 그대로 쓰여 반대 방향으로 보정할 수 있다.
    // 세부 계수는 robot-core가 DB(welding_config)에서 읽으므로 여기서는 flag만 넘긴다.
    // 매뉴얼(FAIRINO 사용설명서 5.7.8.6, p.218)의 아크 추적 파라미터는 보상 시간 단위가
    // cyc(위빙 주기)이고 상하 좌표계 선택지에 '스윙'이 있다. 위빙을 전제로 한 기능으로
    // 보이므로 위빙이 없는 구간에는 걸지 않는다. (v1.1.148)
    // 위빙 없이도 동작하는지는 아직 실측으로 확인되지 않았다. 확인되면 이 조건을 완화할 것.
    const arcTrackingActive =
      sequenceSettings.arcTrackingEnabled && hasWelding && runHasWeaving &&
      !simMode && !isWeldingTest;
    if (sequenceSettings.arcTrackingEnabled && hasWelding && !simMode && !isWeldingTest &&
        !runHasWeaving) {
      log_weldingExecution.warn(
        'welding.arcTrace.skipped',
        '아크 트래킹이 켜져 있지만 위빙이 없어 적용하지 않습니다',
        { hasWeaving, weaveTypeCode, runHasWeaving },
      );
      showAlert('위빙이 없어 아크 트래킹을 적용하지 않습니다.', {
        type: 'warning',
        title: '아크 트래킹 미적용',
      });
    }
    let arcTrackingWarned = false;
    // 아크 트래킹은 수직 위빙 파트에만 건다. (v1.1.196)
    // 벤더 Lua(Ucell0)는 수직 용접(vl/vr)에만 ArcWeldTraceControl(1)을 걸고
    // 수평(hl/hr)에는 아예 걸지 않는다. 상하 보정이 위빙 궤적을 기준으로 전류를
    // 샘플링하므로 위빙 평면이 다르면 보정 방향이 달라진다.
    // v1.1.169로 파트 순서가 수평 먼저가 되면서 트래킹이 수평 첫 파트에 걸렸고,
    // 그 시작점에서 아크만 켜진 채 정지하는 증상이 났다.
    // 수평 파트에서는 0을 보내 직전 파트의 트래킹을 명시적으로 끈다.
    // [v1.1.247] 수직 판정을 위빙 종류(수직 계열 코드 1, 5, 6, 7)에서 파트 종류로 바꾼다
    // (사용자 요청 2026-10-13). 245 부터 수직도 평면 삼각파(코드 0)로 용접하면서
    // 위빙 코드로 판정하면 수직에서도 트래킹이 꺼졌다. 벤더 문서 1.3.4 기준 좌우 보정은
    // 대칭 평면 삼각파/사인파에서만 적용되므로 평면 삼각파가 오히려 조건에 맞는다.
    // 수직 파트 = 조건 포인트가 P1~P3/P7~P9 인 파트. 6파트 구성에서는 모서리 파트
    // (조건 포인트 P4/P10)도 수직선을 타므로 종전처럼 켠다. 수평은 계속 끈다.
    // 위빙이 없는 파트(코드 -1)는 종전처럼 끈다.
    const VERTICAL_PART_POINT_IDS = ['p1', 'p2', 'p3', 'p7', 'p8', 'p9'];
    const CORNER_CONDITION_POINT_IDS = ['p4', 'p10'];
    const isVerticalPartPoint = (pointId?: string): boolean => {
      const id = (pointId ?? '').toLowerCase();
      return VERTICAL_PART_POINT_IDS.includes(id) || (hasCornerPartsInRun && CORNER_CONDITION_POINT_IDS.includes(id));
    };
    const armArcTracking = async (point: TeachingPoint) => {
      if (!arcTrackingActive) return;
      const weaveCode = getWeaveTypeCode(point.weavingType ?? firstWeldPoint.weavingType);
      const isVertical = weaveCode >= 0 && isVerticalPartPoint(point.id);
      try {
        await arcTraceControl({ flag: isVertical ? 1 : 0 });
        log_weldingExecution.info(
          'welding.arcTrace.set',
          `아크 트래킹 ${isVertical ? 'ON' : 'OFF'}: ${point.name} (위빙 코드 ${weaveCode})`,
        );
      } catch (arcTraceError) {
        log_weldingExecution.error(
          'welding.arcTrace.failed',
          '아크 트래킹을 켜지 못했습니다 — 토치 높이 보정 없이 용접합니다',
          { error: String(arcTraceError) },
        );
        // 보정을 못 켰다고 용접을 중단시킬 이유는 없다. 다만 조용히 넘어가면
        // '켜져 있다'고 오인하므로 한 번은 사용자에게 알린다.
        if (!arcTrackingWarned) {
          arcTrackingWarned = true;
          showAlert('아크 트래킹을 켜지 못했습니다. 토치 높이 보정 없이 진행합니다.', {
            type: 'warning',
            title: '아크 트래킹 미적용',
          });
        }
      }
    };
    const hasStoredTouchOffsets = weldingPoints.some(pt => pt.touchOffset !== null);
    const approachOffset = sequenceSettings.touchApproachOffset;
    // p9/p10: 같은 위치(우측 수평 코너)에 티칭되어 있고, U셀 구조물과의 간섭으로
    // base +X 접근 시 충돌(code=185) 확인됨 (터치센싱에서 확인, 시작점으로 선택될 때도 동일 적용).
    // [v1.1.397] 6파트(1.1.228) 때 넣은 p11 은 뺐다. 4파트에서 p11 은 파트 시작점이 아니다.
    // p9 는 모서리에서 20mm 위로 올라가 -Y 가 꼭 필요하진 않으나 그대로 둔다.
    const NEAR_UCELL_CORNER = ['p9', 'p10'];
    const getStartApproachOffsetPos = (pointId: string, offset: number): number[] =>
      NEAR_UCELL_CORNER.includes(pointId.toLowerCase()) ? [0, -offset, 0, 0, 0, 0] : [offset, 0, 0, 0, 0, 0];
    // [v1.1.248] 수평 시작점(P4/P10) 접근 자리를 '터치로 잡힌 구석' 기준으로 계산한다
    // (사용자 요청 2026-10-14).
    // 종전에는 접근 자리 = 교시 좌표 + 접근 거리였다(터치 보정 없음). 최종 하강은
    // 교시 좌표 + 터치 보정이라, 교시를 어디에 찍었느냐에 따라 마지막 직선 이동의
    // 방향이 달라졌다. 227 시절 P4 는 옆벽에 붙여 높게 찍혀 있어 옆벽을 따라 비스듬히
    // 내려갔는데, 10-13 재교시 후에는 구석 가까이 낮게 찍혀 옆 17mm·아래 11mm 를
    // 한 번에 꺾어 구석에 꽂히면서 와이어가 휘었다(2026-10-14 08:13 로그).
    // 이제 접근 자리 = 교시 + 터치 보정 + 접근 방향 거리 + 바닥 위 LIFT + 반대쪽 벽에서 CLEAR.
    // 교시 위치와 상관없이 매번 구석에서 같은 거리·높이에서 같은 방향으로 들어간다.
    // 최종 하강(교시 + 터치 보정)은 그대로라 도착 위치는 종전과 같다.
    //   P4 : 접근 +X(뒷벽에서 멀어지는 쪽), 옆벽(-Y)에서 +Y 로 CLEAR
    //   P10: 접근 -Y(종전과 같은 방향, +X 는 code=185), 뒷벽(-X)에서 +X 로 CLEAR
    // [v1.1.249] P4 도 P10 과 같은 방식으로 들어간다(사용자 요청 2026-10-14).
    //   P4 : 접근 +Y(용접선 P5 쪽에서 옆벽 -Y 를 향해), 뒷벽(-X)에서 +X 로 CLEAR
    //   P10: 접근 -Y(용접선 P11 쪽에서 옆벽 +Y 를 향해), 뒷벽(-X)에서 +X 로 CLEAR
    // 둘 다 뒷벽에서 3mm 떨어진 채 용접선을 따라 바닥 위 15mm 에서 비스듬히 내려가
    // 옆벽 구석으로 들어간다. 좌우 대칭이다.
    // 접근 자리까지 가는 이동 방식은 그대로다(P4 는 IK 관절 이동, P10 은 직선).
    // [v1.1.250] P4 를 정면 진입으로 되돌리고, 접근 자리를 227 처럼 바깥에 둔다.
    // 249 의 P4 접근 자리(구석 +Y 접근거리, 뒷벽 3mm, 바닥 15mm)는 U셀 안쪽 깊고 낮은
    // 자리라, 홈에서 IK 관절 이동(곡선)으로 가는 도중 U셀 판을 쳐 와이어가 꺾였다
    // (2026-10-14 현장). 227 시절 P4 는 뒷벽 앞 약 45mm·옆벽 3mm·바닥 위 21mm 로
    // 교시돼 있어 접근 자리가 뒷벽 앞 약 95mm 였고, 그 동작이 오래 문제없이 돌았다.
    //   P4 : 구석 기준 +X 95mm(뒷벽 앞), 옆벽(-Y)에서 +Y 3mm, 바닥 위 20mm
    //        -> 직선으로 비스듬히 구석까지
    //   P10: 249 그대로(구석 기준 -Y 접근거리, 뒷벽에서 +X 3mm, 바닥 위 15mm, 홈에서 직선)
    // 4파트 구성에서만, 터치 보정이 있을 때만 쓴다. 없으면 종전 방식.
    const HORIZONTAL_START_POINT_IDS = ['p4', 'p10'];
    const HORIZONTAL_START_LIFT_MM = 15;
    const HORIZONTAL_START_CLEAR_MM = 3;
    // [v1.1.259] P4 는 토치 축 방향으로 위에서 들어간다.
    //   홈 -> (직선 MoveL) 터치 보정된 P4 자세에서 툴 -Z 60mm 자리(구석 위 약 58mm)
    //      -> (직선 MoveL) 토치 축 따라 P4.
    //   258 의 P4·P5 사이 자리(P4 에서 Y 약 138mm, 바닥 위 30mm)는 터치 보정이 붙으면 마지막
    //   138mm 를 낮게 비스듬히 구석으로 들어가 와이어가 걸려 꺾였다(2026-10-15 14:08 실용접).
    //   P4 토치는 거의 아래를 향한다(약 15도). 축 방향 진입은 와이어가 옆으로 끌리지 않고,
    //   토치 몸체는 P4 자세에서 이미 차지하는 공간만 지난다.
    //   이력: 250 정면 +X 95(IK MoveJ), 253~255 축 경유(앞 MoveJ 곡선이 문제), 256 정면 바깥(IK MoveJ),
    //   257~258 P4·P5 사이. MoveJ 는 쓰지 않는다. 직선 이동이 거부되면 오류로 멈춘다.
    const P4_AXIS_BACK_STEPS_MM = [60, 40];
    const getTouchedStartApproachOffset = (point: TeachingPoint, offset: number): number[] | null => {
      if (hasCornerPartsInRun) return null;
      const id = (point.id ?? '').toLowerCase();
      if (!HORIZONTAL_START_POINT_IDS.includes(id)) return null;
      // [v1.1.254] P4 는 터치 보정이 없어도(드라이런 등) 교시 좌표 기준으로 같은 경로를 쓴다.
      // 2026-10-15 드라이런: 보정 없이 종전 방식(+X 접근거리 자리로 IK MoveJ)으로 가서
      // 곡선 경로가 U셀 안쪽을 지나 와이어가 닿을 뻔했다.
      if (id !== 'p4' && !point.touchOffset) return null;
      const t = point.touchOffset ?? { dx: 0, dy: 0, dz: 0 };
      if (id === 'p4') {
        // [v1.1.259] 터치 보정된 P4 자리 자체. 실제 접근은 여기서 툴 -Z 로 뺀 자리. 위 주석 참고.
        return [t.dx, t.dy, t.dz, 0, 0, 0];
      }
      // P10: 옆벽이 +Y 라 -Y 쪽(P11 쪽)에서 들어간다.
      return [
        t.dx + HORIZONTAL_START_CLEAR_MM,
        t.dy - offset,
        t.dz + HORIZONTAL_START_LIFT_MM,
        0,
        0,
        0,
      ];
    };
    markPointIndex(startPointIndex);
    const startPoint = weldingPoints[startPointIndex];
    const paramPoint = weldingPoints[paramPointIndex];
    if (startFromClosest && closestCenterlineResult) {
      const centerlineTcp = closestCenterlineResult.centerlineTcp;
      const closestTeachingPt = weldingPoints[closestCenterlineResult.closestTeachingPointIndex];
      // [v1.1.225] 교시 원좌표가 아니라 터치 보정이 적용된 실제 위치와 비교한다.
      // currentTcp 는 보정된 경로 위에 있으므로 원좌표와 비교하면 보정량만큼
      // 거리가 부풀어, 바로 그 포인트에 서 있어도 5mm 분기에 안 걸린다.
      const closestPtOff = closestTeachingPt?.touchOffset;
      const distToTeachingPoint = closestTeachingPt?.tcp
        ? Math.sqrt(
            Math.pow(currentTcp![0] - (closestTeachingPt.tcp.x + (closestPtOff?.dx ?? 0)), 2) +
              Math.pow(currentTcp![1] - (closestTeachingPt.tcp.y + (closestPtOff?.dy ?? 0)), 2) +
              Math.pow(currentTcp![2] - (closestTeachingPt.tcp.z + (closestPtOff?.dz ?? 0)), 2),
          )
        : Infinity;
      if (distToTeachingPoint < 5) {
        startPointIndex = closestCenterlineResult.closestTeachingPointIndex;
        paramPointIndex = closestCenterlineResult.closestTeachingPointIndex;
        markPointIndex(startPointIndex);
        firstWeldPoint = conditionPointAt(startPointIndex) ?? weldingPoints[startPointIndex];
      } else {
        const approachSpeed = options?.manualMoveSpeed || 10;
        const { rx, ry, rz } = centerlineTcp;
        // [v1.1.225] 복귀 이동에도 용접 본체와 같은 터치 보정을 적용한다.
        // 이전에는 offsetFlag=0, 오프셋 0으로 교시 원좌표에 복귀한 뒤 아크를 켰다.
        // 용접 배치는 offsetFlag=1 로 보정을 적용하므로, 보정이 큰 작업에서는
        // 보정량만큼 떨어진 자리에서 아크가 붙어 비드가 비스듬히 들어갔다.
        // (2026-10-06 현장: 보정 [-12.7, -15.8, 0], 약 20mm 어긋나 불량)
        const cOff = closestCenterlineResult.centerlineOffset;
        const hasCenterlineOffset = cOff.dx !== 0 || cOff.dy !== 0 || cOff.dz !== 0;
        log_weldingExecution.info(
          'welding.continue.approach',
          `센터라인 복귀 이동 (보정 ${hasCenterlineOffset ? `[${cOff.dx.toFixed(1)}, ${cOff.dy.toFixed(1)}, ${cOff.dz.toFixed(1)}]` : '없음'})`,
        );
        const moveLResult = await moveToCartesianPosition(
          { x: centerlineTcp.x, y: centerlineTcp.y, z: centerlineTcp.z, rx, ry, rz },
          approachSpeed,
          100,
          100,
          -1,
          hasCenterlineOffset ? 1 : 0,
          [cOff.dx, cOff.dy, cOff.dz, 0, 0, 0],
          undefined,
          paramPoint.toolNum ?? 3,
          paramPoint.userNum ?? 0,
          0,
        );
        if (moveLResult?.status_code !== 200) throw new Error('센터라인 포인트 접근 실패');
      }
    } else {
      if (startPoint.tcp && !stopRef.current) {
        const touchedStartApproach = getTouchedStartApproachOffset(startPoint, approachOffset);
        const startOffsetDir = touchedStartApproach ?? getStartApproachOffsetPos(startPoint.id, approachOffset);
        if (touchedStartApproach) {
          log_weldingExecution.info(
            'welding.start.approachTouched',
            `시작점 ${startPoint.name} 접근 자리를 ${startPoint.touchOffset ? '터치 보정' : '교시 좌표(보정 없음)'} 기준으로 계산 [${touchedStartApproach.slice(0, 3).map(v => v.toFixed(1)).join(', ')}]`,
          );
        }
        const startOffsetPose = [
          startPoint.tcp.x + startOffsetDir[0],
          startPoint.tcp.y + startOffsetDir[1],
          startPoint.tcp.z + startOffsetDir[2],
          startPoint.tcp.rx,
          startPoint.tcp.ry,
          startPoint.tcp.rz,
        ];
        // [v1.1.259] P4 는 홈에서 직선(MoveL)으로 토치 축 -Z 자리까지 간다.
        const isP4Axis = !!touchedStartApproach && startPoint.id.toLowerCase() === 'p4';
        const isNearUcellCorner = NEAR_UCELL_CORNER.includes(startPoint.id.toLowerCase());
        const useStraightApproach = isNearUcellCorner || isP4Axis;
        const startOffsetLabel = isP4Axis
          ? '토치 축'
          : touchedStartApproach
            ? (isNearUcellCorner ? '-Y(구석 기준)' : '+X(구석 기준)')
            : (isNearUcellCorner ? '-Y' : '+X');
        let startApproachJoints: number[] | null = null;
        // p9/p10은 U셀 구조물과 가까워 MoveJ의 곡선 경로가 U셀에 닿을 수 있음 (2026-09-14 실제 발생).
        // 따라서 이 두 포인트는 IK 관절 이동을 쓰지 않고 항상 직선(MoveL)으로 접근한다. P4 도 같다(v1.1.257~).
        if (!useStraightApproach && startPoint.joints && startPoint.joints.length === 6) {
          startApproachJoints = await getInverseKin(startOffsetPose, startPoint.joints);
        }
        if (startApproachJoints) {
          log_weldingExecution.info(
            'welding.start.approachJoint',
            `시작점 ${startOffsetLabel} ${approachOffset}mm 접근 (IK 관절 이동, 특이점 회피)`,
          );
          const jointResult = await moveToJointWithStopCheck(
            startApproachJoints,
            30,
            startPoint.toolNum ?? 3,
            startPoint.userNum ?? 0,
            stopRef,
          );
          if (jointResult.stopped) stopRef.current = true;
          else if (!jointResult.success) throw new Error('시작점 접근 이동 실패');
        } else if (isP4Axis) {
          const touchedPose = {
            ...startPoint.tcp,
            x: startPoint.tcp.x + startOffsetDir[0],
            y: startPoint.tcp.y + startOffsetDir[1],
            z: startPoint.tcp.z + startOffsetDir[2],
          };
          let axisOk = false;
          for (const mm of P4_AXIS_BACK_STEPS_MM) {
            log_weldingExecution.info(
              'welding.start.approach',
              `시작점 ${startPoint.name} 토치 축 -Z ${mm}mm 자리로 직선 이동 (P4 축 방향 진입 준비)`,
            );
            const axisResult = await moveToCartesianPosition(
              touchedPose,
              30,
              100,
              100,
              -1,
              2,
              [0, 0, -mm, 0, 0, 0],
              undefined,
              startPoint.toolNum ?? 3,
              startPoint.userNum ?? 0,
              0,
            );
            if (axisResult?.status_code === 200) {
              axisOk = true;
              break;
            }
            log_weldingExecution.warn(
              'welding.start.approach.p4Failed',
              `토치 축 -Z ${mm}mm 자리 직선 이동 거부 (status=${axisResult?.status_code})`,
            );
          }
          if (!axisOk) {
            log_weldingExecution.warn(
              'welding.start.approach.p4None',
              'P4 토치 축 자리 직선 이동 전부 거부 - 곡선 이동으로 대신 가지 않고 중단',
            );
            throw new Error('시작점 접근 이동 실패 (P4 토치 축)');
          }
        } else {
          log_weldingExecution.info(
            'welding.start.approach',
            `시작점 ${startOffsetLabel} ${approachOffset}mm 접근${isNearUcellCorner ? ' (U셀 간섭 회피, 직선 이동)' : ''}`,
          );
          const approachResult = await moveToCartesianPosition(
            startPoint.tcp,
            30,
            100,
            100,
            -1,
            1,
            startOffsetDir,
            undefined,
            startPoint.toolNum ?? 3,
            startPoint.userNum ?? 0,
            0,
          );
          if (approachResult?.status_code !== 200) throw new Error('시작점 접근 이동 실패');
        }
      }
    }
    if (stopRef.current) return await handleStopped(0);
    if (!startFromClosest && startPoint.tcp && !stopRef.current) {
      let startTouchOffset: number[] = [0, 0, 0, 0, 0, 0];
      let useStartOffset = false;
      if (startPoint.touchOffset) {
        startTouchOffset = [
          startPoint.touchOffset.dx,
          startPoint.touchOffset.dy,
          startPoint.touchOffset.dz,
          0,
          0,
          0,
        ];
        useStartOffset = true;
      }
      const firstStartDropZ = verticalStartDropZ(startPointIndex);
      if (firstStartDropZ !== 0) {
        startTouchOffset[2] += firstStartDropZ;
        useStartOffset = true;
        log_weldingExecution.info(
          'welding.partStart.verticalDrop',
          `수직 시작점 ${startPoint.name} 을 ${-firstStartDropZ}mm 아래에서 시작 (보정 Z ${startTouchOffset[2].toFixed(1)})`,
        );
      }
      log_weldingExecution.info('welding.finalDescent', '최종 하강', { useOffset: useStartOffset });
      const descentResult = await moveToCartesianPosition(
        startPoint.tcp,
        30,
        100,
        100,
        -1,
        useStartOffset ? 1 : 0,
        startTouchOffset,
        undefined,
        startPoint.toolNum ?? 3,
        startPoint.userNum ?? 0,
        0,
      );
      if (descentResult?.status_code !== 200) throw new Error('최종 하강 이동 실패');
      await verifyStartGap(
        startPoint,
        useStartOffset ? 1 : 0,
        startTouchOffset,
        isDryRun && !stopRef.current,
      );
    }
    if (stopRef.current) return await handleStopped(0);
    const isStartAtPartEnd = partBoundaryInfo.partEndIndices.includes(startPointIndex);
    // v1.1.200: 순서를 벤더 문서(FR Robot-Welder Arc Tracking User Guide 4.3.1)에 맞춘다.
    // 예제 프로그램이 ArcWeldTraceControl(1) -> ARCStart -> WeaveStart -> Lin 순이다.
    // v1.1.198에서 아크 뒤로 미뤘던 것을 되돌린다. 근거는 추정이었고 문서가 반대였다.
    // 시작점 도착 후, 아크 ON 직전에 건다.
    await armArcTracking(firstWeldPoint);
    if (hasWelding && !simMode && !isStartAtPartEnd && !isWeldingTest) {
      const arcOnOk = await safeArcOn(
        firstWeldPoint.weldCurrent!,
        firstWeldPoint.weldVoltage!,
        safetySettings.gasPreFlowTime,
      );
      if (!arcOnOk) throw new Error('아크 ON 실패로 용접을 중단합니다');
      arcMayBeOn = true;
    }
    if (hasWeaving && weaveTypeCode >= 0 && !isStartAtPartEnd)
      await setupAndStartWeave(firstWeldPoint, firstWeldPoint);
    if (!isStartAtPartEnd) setArcActive?.(true);
    await dwellAtPartStart(
      firstWeldPoint,
      weldingPoints[startPointIndex + 1],
      hasWelding && !simMode && !isStartAtPartEnd && !isWeldingTest,
    );
    // [v1.1.252] 수직 시작점을 내려서 시작했으면 그 구간만 빠르게 올라온다.
    // '용접 계속'은 내림을 적용하지 않으므로 상승도 없다.
    if (!startFromClosest && !stopRef.current)
      await riseFromVerticalDrop(weldingPoints[startPointIndex], verticalStartDropZ(startPointIndex));
    const loopStartIndex = startPointIndex + 1;
    let segmentStartTime = Date.now();
    let i = loopStartIndex;
    while (i < weldingPoints.length) {
      if (stopRef.current) break;
      const point = weldingPoints[i];
      markPointIndex(i);
      const isPartStart = partBoundaryInfo.partStartIndices.includes(i);
      const currentPartIndex = partBoundaryInfo.pointPartIndices[i];
      const prevPartIndex = partBoundaryInfo.pointPartIndices[i - 1];
      if (isPartStart && currentPartIndex !== prevPartIndex) {
        setArcActive?.(false);
        // v1.1.219: 방금 끝낸 파트의 용접 조건으로 크레이터를 채운다.
        // [v1.1.228] 비드가 끊기는 자리(P1/P7)에서만. 그 외는 전류를 안 넘겨 끈다.
        const endedPt = weldingPoints[i - 1];
        const craterOnPartEnd = isCraterEndPointId(endedPt?.id);
        // [v1.1.319] 크레이터 시작 전류·전압은 그 파트를 켤 때 쓴 조건 포인트에서 읽는다.
        // 끝점(P6/P12)은 네 점 방식에서 조건을 따로 갖고 있어 켤 때 값과 다를 수 있다.
        const endedStarts = partBoundaryInfo.partStartIndices.filter(s => s <= i - 1);
        const endedStartIdx = endedStarts.length ? Math.max(...endedStarts) : 0;
        const endedCond = conditionPointAt(endedStartIdx) ?? endedPt;
        log_weldingExecution.info(
          'welding.partEnd.crater',
          `파트 종료: ${endedPt?.id ?? '?'} 크레이터 ${craterOnPartEnd ? '적용' : '생략(이어짐)'}`,
        );
        const endedWeave = partWeave(endedCond);
        await endPartWelding(
          endedWeave.has,
          hasWelding,
          simMode && !isWeldingTest,
          safetySettings.gasPostFlowTime,
          endedWeave.code,
          craterOnPartEnd ? (endedCond?.weldCurrent ?? firstWeldPoint?.weldCurrent) : undefined,
          craterOnPartEnd ? (endedCond?.weldVoltage ?? firstWeldPoint?.weldVoltage) : undefined,
        );
        arcMayBeOn = false;
        // v1.1.201: 파트 종료 직후 트래킹을 끈다. 문서 4.3.1 예제와 예전 Lua 모두
        // ARCEnd 바로 뒤에 ArcWeldTraceControl(0)을 건다. 지금까지는 다음 파트를
        // 시작할 때 다시 걸면서 정리해, 파트 사이 이동 구간에는 아크가 없는데도
        // 트래킹이 켜진 채로 남았다. v1.1.195에서 로봇이 멈췄던 조건이 그것이다.
        if (arcTrackingActive) await arcTraceControl({ flag: 0 }).catch(() => {});
        const prevPoint = weldingPoints[i - 1];
        const transitionSpeed = 30;
        if (prevPoint?.id === 'p6' && point?.id === 'p9' && point.joints && point.joints.length === 6) {
          const P6P9_RETRACT_DIST = 30;
          if (prevPoint.tcp && !stopRef.current) {
            log_weldingExecution.info(
              'welding.partTransition.retract',
              `파트 전환(p6→p9): base +X +${P6P9_RETRACT_DIST}mm 후퇴 (시험 적용)`,
            );
            const retractResult = await moveToCartesianPosition(
              prevPoint.tcp,
              transitionSpeed,
              100,
              100,
              -1,
              1,
              [P6P9_RETRACT_DIST, 0, 0, 0, 0, 0],
              undefined,
              prevPoint.toolNum ?? 3,
              prevPoint.userNum ?? 0,
              0,
            );
            if (retractResult?.status_code !== 200) throw new Error('파트 전환(p6→p9) 후퇴 이동 실패');
          }
          if (hasWelding && !(simMode && !isWeldingTest) && !stopRef.current)
            await retractWireBeforeTransition(point);
          if (point.tcp && !stopRef.current) {
            // v1.1.154: 다른 파트 전환 ③과 같이 P9 터치 보정값을 적용한다.
            const p9Offset = point.touchOffset
              ? [point.touchOffset.dx, point.touchOffset.dy, point.touchOffset.dz, 0, 0, 0]
              : [0, 0, 0, 0, 0, 0];
            const useP9Offset = !!point.touchOffset;
            log_weldingExecution.info(
              'welding.partTransition.lin',
              `파트 전환(p6→p9): 후퇴 후 직선(MoveL)으로 ${point.name} 이동${useP9Offset ? ` (touchOffset 적용 ${p9Offset.slice(0, 3).map(v => v.toFixed(1)).join(',')})` : ''}`,
            );
            const linResult = await moveToCartesianPosition(
              point.tcp,
              transitionSpeed,
              100,
              100,
              -1,
              useP9Offset ? 1 : 0,
              p9Offset,
              undefined,
              point.toolNum ?? 3,
              point.userNum ?? 0,
              0,
            );
            if (linResult?.status_code !== 200) throw new Error('파트 전환(p6→p9) 직선 이동 실패');
            await verifyStartGap(point, useP9Offset ? 1 : 0, p9Offset, isDryRun && !stopRef.current);
          }
          if (hasWelding && !(simMode && !isWeldingTest) && !stopRef.current)
            await feedWireAtPartStart(point);
          if (!stopRef.current) {
            const condPoint = conditionPointAt(i) ?? point;
            await armArcTracking(condPoint);
            await startPartWelding(
              condPoint,
              firstWeldPoint,
              partWeave(condPoint).has,
              hasWelding,
              simMode && !isWeldingTest,
              safetySettings.gasPreFlowTime,
              partWeave(condPoint).code,
            );
            setArcActive?.(true);
            if (hasWelding && !(simMode && !isWeldingTest)) arcMayBeOn = true;
            await dwellAtPartStart(point, weldingPoints[i + 1], hasWelding && !(simMode && !isWeldingTest));
          }
          const ptSegIdx = i - 1;
          if (ptSegIdx >= 0 && ptSegIdx < segments.length)
            segments[ptSegIdx].actual_sec = (Date.now() - segmentStartTime) / 1000;
          segmentStartTime = Date.now();
          i++;
          continue;
        }
        const pointSide = (id: string): 'L' | 'R' => {
          const n = parseInt(id.replace(/\D/g, ''), 10);
          return n >= 1 && n <= 6 ? 'L' : 'R';
        };
        // [v1.1.230] 목표가 U셀 코너 포인트면 '같은 쪽 전환'으로 치지 않는다.
        // 아래 ②에서 isSameSide 분기가 NEAR_UCELL_CORNER 분기보다 먼저 걸리기 때문에,
        // 같은 쪽 전환이면 코너여도 base +X 로 진입한다. 227 까지는 p10 진입이
        // p1->p10 횡단뿐이라 그 경로를 안 탔는데, v1.1.228 에서 수평을 앞으로 빼면서
        // p12->p10 이 같은 쪽 전환이 됐다. 703행 주석대로 p10 의 +X 진입은 code=185 다.
        // 여기서 빼면 p12->p10 과 p9->p9 가 '후퇴 -> 홈 경유 -> -Y 직선 진입'으로 가는데,
        // 둘 다 227 에서 실제로 돌던 경로다(p10 은 횡단 진입, p9 는 시작점 진입).
        // 홈을 두 번 더 들르므로 셀당 사이클이 조금 늘어난다.
        // [v1.1.232] 앞 파트가 끝난 자리에서 다음 파트가 바로 시작하면 전환 이동이
        // 필요 없다. 로봇이 이미 그 자리에 있다.
        // v1.1.228 의 모서리 파트는 끝점(P3/P9)이 수직 파트의 시작점이라 좌표가 같다.
        // 그런데 230 에서 코너 목표를 '같은 쪽 전환'에서 빼면서, P9->P9 가 횡단 경로로
        // 떨어져 후퇴 -> 홈 -> -Y 재진입까지 돌았다. 제자리에서 홈을 갔다 오는 꼴이다.
        // (P3->P9 가 아니라 P3->P3 인 좌측은 코너 목록에 없어서 같은 쪽 전환으로
        //  짧게 끝났다. 그래서 우측만 홈을 들렀다.)
        // 좌표가 같으면 ①후퇴와 ②접근을 둘 다 건너뛴다. 아크만 끄고 다시 켠다.
        const SAME_SPOT_TOLERANCE_MM = 1.0;
        const isSameSpotTransition =
          !!prevPoint?.tcp && !!point?.tcp
          && Math.abs(prevPoint.tcp.x - point.tcp.x) < SAME_SPOT_TOLERANCE_MM
          && Math.abs(prevPoint.tcp.y - point.tcp.y) < SAME_SPOT_TOLERANCE_MM
          && Math.abs(prevPoint.tcp.z - point.tcp.z) < SAME_SPOT_TOLERANCE_MM;
        if (isSameSpotTransition) {
          log_weldingExecution.info(
            'welding.partTransition.sameSpot',
            `파트 전환 생략: ${prevPoint?.name ?? '?'} -> ${point.name} 같은 자리라 이동 없이 이어간다`,
          );
        }
        const targetNeedsCornerApproach =
          NEAR_UCELL_CORNER.includes((point?.id ?? '').toLowerCase());
        // [v1.1.240] 우측 파트 전환에서 홈 경유를 없앤다(사용자 요청 2026-10-12).
        // 015 이후 우측 순서는 [P11,P12] -> [P9,P10] -> [P9,P8,P7] 이고, 두 전환
        // P12->P9, P10->P9 가 모두 목표 P9 가 코너 목록에 있어 홈을 들렀다.
        // 좌측(P6->P3, P4->P3)은 목록에 없어 같은 쪽 전환으로 짧게 끝난다.
        //   P12->P9 : 같은 쪽 전환(+X 후퇴 -> +X 접근)으로 돌린다. P9 는 228 부터
        //             모서리에서 20mm 위라 +X 접근이 꼭 막히는 자리가 아니고(위 703행
        //             주석), 227 의 P12->P9 가 같은 경로로 현장에서 문제없이 돌았다.
        //   P10->P9 : 후퇴·접근 없이 P9 로 바로 간다. 방금 용접한 모서리 20mm 를
        //             거꾸로 올라가는 경로라 주변 구조물에 닿을 일이 없다. P10 에서
        //             +X 로 물러나는 것은 code=185 가 났던 통로라 쓰지 않는다.
        // 목표가 P10 인 전환(015 롤백 시 P12->P10)은 종전대로 홈을 경유한다.
        const prevIdLower = (prevPoint?.id ?? '').toLowerCase();
        const pointIdLower = (point?.id ?? '').toLowerCase();
        const isRightToP9SameSide = prevIdLower === 'p12' && pointIdLower === 'p9';
        const isCornerReverse = prevIdLower === 'p10' && pointIdLower === 'p9';
        const isSameSide =
          !!prevPoint?.id && !!point?.id
          && pointSide(prevPoint.id) === pointSide(point.id)
          && (!targetNeedsCornerApproach || isRightToP9SameSide);
        if (isCornerReverse) {
          log_weldingExecution.info(
            'welding.partTransition.cornerReverse',
            `파트 전환: ${prevPoint?.name ?? '?'} -> ${point.name} 모서리를 거꾸로 올라가 바로 이동 (후퇴·홈 경유 없음)`,
          );
        }
        const skipRetractApproach = isSameSpotTransition || isCornerReverse;
        // [v1.1.340] 수직 끝(P1/P7) -> 같은 쪽 수평 2패스 시작(P4/P10): 홈을 거친다(사용자 요청 2026-12-02).
        // 직접 가면 수직 자세에서 수평 자세로 돌며 코너로 내려가는 새 경로라 쓰지 않는다.
        // 홈까지는 용접 끝에서 쓰는 경로(뒤로 빠지기 -> P1: moveHomeFromVerticalEnd / P7: P8 높이 경유),
        // 홈에서는 용접 시작 진입과 같은 경로(P4: 토치 축 -Z, P10: 구석 기준 직선)로 간다.
        const viaHomeToSecondPass =
          !!prevPoint?.tcp && isVerticalEndPointId(prevPoint.id)
          && partBoundaryInfo.partStartIndices.includes(i)
          && !!executableParts[partBoundaryInfo.pointPartIndices[i]]?.name.endsWith(' 2패스');
        // v1.1.174: 횡단 전환 정면 이격 approachOffset -> 100mm 고정. approachOffset(현장 25mm)은 홈에서 MoveJ로 들어가기엔 가까워 쓰지 않는다.
        const CROSS_CLEARANCE_X = 100;
        const CROSS_LIFT_Z = 100;
        if (viaHomeToSecondPass && prevPoint?.tcp && !stopRef.current) {
          log_weldingExecution.info(
            'welding.partTransition.secondPassViaHome',
            `파트 전환 ①(2패스): ${prevPoint.name} 뒤로 빠진 뒤 홈 경유 -> ${point.name}`,
          );
          await exitFromVerticalEnd(prevPoint, transitionSpeed);
          if (homePoint?.joints && !stopRef.current) {
            let homeResult: { success: boolean; stopped: boolean };
            if (prevIdLower === 'p7') {
              const p8 = teachingPoints.find(pt => pt.id.toLowerCase() === 'p8' && pt.isSaved && pt.tcp);
              homeResult = await moveHomeFromP7ViaP8(prevPoint.tcp, p8, homePoint, stopRef, VERTICAL_END_HOME_LIN);
            } else {
              homeResult = await moveHomeFromVerticalEnd(homePoint, stopRef, VERTICAL_END_HOME_LIN);
            }
            if (homeResult.stopped) stopRef.current = true;
            else if (!homeResult.success) throw new Error('파트 전환(2패스) 홈 경유 실패');
          }
        } else if (prevPoint?.tcp && !stopRef.current && !skipRetractApproach && isSameSide) {
          log_weldingExecution.info(
            'welding.partTransition.retract',
            `파트 전환 ①: base +X +${approachOffset}mm 후퇴`,
          );
          const retractResult = await moveToCartesianPosition(
            prevPoint.tcp,
            transitionSpeed,
            100,
            100,
            -1,
            1,
            [approachOffset, 0, 0, 0, 0, 0],
            undefined,
            prevPoint.toolNum ?? 3,
            prevPoint.userNum ?? 0,
            0,
          );
          if (retractResult?.status_code !== 200) throw new Error('파트 전환 후퇴 이동 실패');
        } else if (prevPoint?.tcp && !stopRef.current && !skipRetractApproach) {
          // v1.1.171: 횡단 전환(좌 <-> 우) 후퇴를 바꾼다.
          // 1.1.170까지는 이전 점에서 base +X150 / +Z100 으로 물러났다. 옛 순서의 횡단은
          // 바닥 높이(P6->P9, 전용 분기)뿐이라 문제가 없었는데, 수평 우선 순서(4-5-6, 3-2-1,
          // 10-11-12, 9-8-7)에서는 P1(좌측 상단, 높이 약 554mm) -> P10 이 횡단이 된다.
          // P1에서 위로 100mm 더 올린 자리는 도달 불가라 code=112로 거부됐다(2026-09-21 드라이런).
          // v1.1.172: 1.1.171의 토치 축 -Z 100mm 후퇴도 P1에서 code=112(도달 불가)로 거부됐다
          // (2026-09-22). 용접 종료 후퇴는 옛 순서에서 P12(바닥)에서만 쓰였고 상단에서는 검증된 적이 없었다.
          // 상단에서 실제로 동작이 확인된 것은 터치센싱 종료 시 P7(우측 상단)의
          //   base +X touchHomeRetractOffset 후퇴 -> 홈 MoveJ
          // 이고, P1도 터치센싱 접근 때 base +X 오프셋 자리에 매번 도달한다. 그 방식을 그대로 쓴다.
          //   base +X 후퇴 -> 홈 MoveJ -> (아래 ②) 목표 앞 상공 IK MoveJ -> 하강 -> ③ 진입.
          // 홈을 거치므로 팔이 U셀 안을 가로지르지 않는다.
          // [v1.1.361] 후퇴한 자리가 홈보다 로봇 쪽(base +X)으로 더 들어가지 않게 거리를 줄인다 (사용자 요청 2026-12-11).
          // 2026-12-11 08:48: U셀이 전보다 로봇 쪽으로 약 73mm 가깝게 놓여(P12 X -457, 12-02/04 는 -529)
          // P12 에서 +X 100mm 후퇴한 자리가 X -357(홈 X -435 보다 78mm 안쪽)이 됐다. J1 은 오른쪽 끝(P10)에서
          // 시작해 홈과 약 68도 차이. 거기서 자세 오류가 나고 홈 MoveJ 가 실행되지 않아 2패스 전환이 멈췄다.
          // 이동 자체는 거부되지 않아 아래 retreatBaseX 의 거리 줄이기가 걸리지 않았다.
          // 홈 X 까지만 빠지고, 그 거리가 최소(CROSS_RETRACT_MIN_MM)보다 작으면 최소 거리로 빠진다
          // (아예 안 빠지면 그 자리에서 홈으로 가며 와이어가 모재를 스친다, v1.1.212 주석).
          // 수직 끝(P1/P7)에서 빠지는 경로(exitFromVerticalEnd)는 이 값을 쓰지 않는다.
          let crossRetract = sequenceSettings.touchHomeRetractOffset;
          if (homePoint?.tcp && prevPoint.tcp && !isVerticalEndPointId(prevPoint.id)) {
            const roomToHomeX = Math.floor(homePoint.tcp.x - prevPoint.tcp.x);
            if (roomToHomeX < crossRetract) {
              const capped = Math.max(roomToHomeX, CROSS_RETRACT_MIN_MM);
              log_weldingExecution.info(
                'welding.partTransition.retract.capped',
                `파트 전환(횡단): ${prevPoint.name} 후퇴 ${crossRetract}mm -> ${capped}mm (홈 X ${homePoint.tcp.x.toFixed(1)} 까지만)`,
                { prevX: prevPoint.tcp.x, homeX: homePoint.tcp.x, roomToHomeX },
              );
              crossRetract = capped;
            }
          }
          // [v1.1.253] 수직 끝(P1/P7)에서는 아래로 빠져나오는 경로를 쓴다. exitFromVerticalEnd 참고.
          const useVerticalExit = isVerticalEndPointId(prevPoint.id);
          log_weldingExecution.info(
            'welding.partTransition.retract',
            useVerticalExit
              ? `파트 전환 ①(횡단): ${prevPoint.name} 뒤로 빠진 뒤 홈 경유`
              : `파트 전환 ①(횡단): ${prevPoint.name} base +X ${crossRetract}mm 후퇴 -> 홈 경유`,
          );
          // v1.1.212: 도달 불가면 거리를 줄여 재시도한다. 위 retreatBaseX 주석 참고.
          const retractedMm = useVerticalExit
            ? ((await exitFromVerticalEnd(prevPoint, transitionSpeed)) ? crossRetract : -1)
            : await retreatBaseX(prevPoint, crossRetract, transitionSpeed);
          if (retractedMm === -1) {
            // 빠져나오기 경고는 exitFromVerticalEnd 에서 이미 남겼다.
          } else if (retractedMm === 0) {
            log_weldingExecution.warn(
              'welding.partTransition.retract.none',
              `파트 전환(횡단): ${prevPoint.name} 후퇴 실패 - 그 자리에서 홈으로 간다. `
              + `와이어가 모재에 닿을 수 있으니 티칭 자세를 확인할 것`,
            );
          } else if (retractedMm !== crossRetract) {
            log_weldingExecution.info(
              'welding.partTransition.retract.reduced',
              `파트 전환(횡단): ${prevPoint.name} 후퇴 ${crossRetract}mm -> ${retractedMm}mm 로 축소 적용`,
            );
          }
          if (homePoint?.joints && !stopRef.current) {
            // [v1.1.261] 수직 끝(P1)에서는 직선 -> (거부 시) 팔 접기 -> 회전. moveHomeFromVerticalEnd 참고.
            const homeResult = useVerticalExit
              ? await moveHomeFromVerticalEnd(homePoint, stopRef, VERTICAL_END_HOME_LIN)
              : await moveToJointWithStopCheck(
                  homePoint.joints,
                  homePoint.moveSpeed || 50,
                  homePoint.toolNum ?? 3,
                  homePoint.userNum ?? 0,
                  stopRef,
                );
            if (homeResult.stopped) stopRef.current = true;
            else if (!homeResult.success) throw new Error('파트 전환(횡단) 홈 경유 실패');
          }
        }
        if (hasWelding && !(simMode && !isWeldingTest) && !stopRef.current)
          await retractWireBeforeTransition(point);
        if (!stopRef.current && !skipRetractApproach) {
          if (viaHomeToSecondPass && point.tcp) {
            // [v1.1.340] 홈 -> 2패스 시작: 용접 시작 진입과 같은 방식
            const touchedApproach = getTouchedStartApproachOffset(point, approachOffset);
            const approachDir = touchedApproach ?? getStartApproachOffsetPos(point.id, approachOffset);
            if (touchedApproach && pointIdLower === 'p4') {
              const touchedPose = {
                ...point.tcp,
                x: point.tcp.x + approachDir[0],
                y: point.tcp.y + approachDir[1],
                z: point.tcp.z + approachDir[2],
              };
              let axisOk = false;
              for (const mm of P4_AXIS_BACK_STEPS_MM) {
                log_weldingExecution.info(
                  'welding.partTransition.secondPassApproach',
                  `파트 전환 ②(2패스): ${point.name} 토치 축 -Z ${mm}mm 자리로 직선 이동 (시작 진입과 같음)`,
                );
                const axisResult = await moveToCartesianPosition(
                  touchedPose,
                  transitionSpeed,
                  100,
                  100,
                  -1,
                  2,
                  [0, 0, -mm, 0, 0, 0],
                  undefined,
                  point.toolNum ?? 3,
                  point.userNum ?? 0,
                  0,
                );
                if (axisResult?.status_code === 200) {
                  axisOk = true;
                  break;
                }
                log_weldingExecution.warn(
                  'welding.partTransition.secondPassApproach.failed',
                  `토치 축 -Z ${mm}mm 자리 직선 이동 거부 (status=${axisResult?.status_code})`,
                );
              }
              if (!axisOk) throw new Error('파트 전환(2패스) P4 토치 축 접근 실패');
            } else {
              log_weldingExecution.info(
                'welding.partTransition.secondPassApproach',
                `파트 전환 ②(2패스): ${point.name} 접근 자리로 직선 이동 [${approachDir.slice(0, 3).map(v => v.toFixed(1)).join(', ')}] (시작 진입과 같음)`,
              );
              const approachResult = await moveToCartesianPosition(
                point.tcp,
                transitionSpeed,
                100,
                100,
                -1,
                1,
                approachDir,
                undefined,
                point.toolNum ?? 3,
                point.userNum ?? 0,
                0,
              );
              if (approachResult?.status_code !== 200) throw new Error('파트 전환(2패스) 시작점 접근 실패');
            }
          } else if (isSameSide && point.tcp) {
            log_weldingExecution.info(
              'welding.partTransition.approachSameSide',
              `파트 전환 ②: ${point.name} 같은 쪽 → +X +${approachOffset}mm 정면 이격 (③ 직선 진입)`,
            );
            const sameSideResult = await moveToCartesianPosition(
              point.tcp,
              transitionSpeed,
              100,
              100,
              -1,
              1,
              [approachOffset, 0, 0, 0, 0, 0],
              undefined,
              point.toolNum ?? 3,
              point.userNum ?? 0,
              0,
            );
            if (sameSideResult?.status_code !== 200) throw new Error('파트 전환(같은 쪽) 접근 이동 실패');
          } else if (point.tcp && NEAR_UCELL_CORNER.includes((point.id ?? '').toLowerCase())) {
            // v1.1.175: 횡단 전환 목표가 P9/P10(우측 바닥 코너)이면 시작점 접근과 같은 방식을 쓴다.
            // 홈에서 -Y approachOffset 자리로 직선(MoveL) 이동 -> ③ 정위치 진입.
            // 1.1.174의 IK 상공 MoveJ + 하강 두 단계를 없앤다. (+X 접근은 code=185, MoveJ 곡선은 U셀 접촉 이력)
            // [v1.1.248] 수평 시작점(P10)이면 터치로 잡힌 구석 기준 접근 자리. 위 getTouchedStartApproachOffset 참고.
            const touchedCornerApproach = getTouchedStartApproachOffset(point, approachOffset);
            const cornerOffset = touchedCornerApproach ?? getStartApproachOffsetPos(point.id, approachOffset);
            if (touchedCornerApproach) {
              log_weldingExecution.info(
                'welding.partTransition.approachTouched',
                `파트 전환 ②: ${point.name} 접근 자리를 터치 보정 기준으로 계산 [${touchedCornerApproach.slice(0, 3).map(v => v.toFixed(1)).join(', ')}]`,
              );
            }
            log_weldingExecution.info(
              'welding.partTransition.approachCorner',
              `파트 전환 ②(횡단): ${point.name} -Y ${approachOffset}mm 직선 접근 (U셀 코너, 시작점 접근 방식)`,
            );
            const cornerResult = await moveToCartesianPosition(
              point.tcp,
              transitionSpeed,
              100,
              100,
              -1,
              1,
              cornerOffset,
              undefined,
              point.toolNum ?? 3,
              point.userNum ?? 0,
              0,
            );
            if (cornerResult?.status_code !== 200) throw new Error('파트 전환(횡단, U셀 코너) 접근 이동 실패');
          } else if (point.joints && point.joints.length === 6) {
            let liftedJoints: number[] | null = null;
            if (point.tcp) {
              const liftedPose = [
                point.tcp.x + CROSS_CLEARANCE_X,
                point.tcp.y,
                point.tcp.z + CROSS_LIFT_Z,
                point.tcp.rx,
                point.tcp.ry,
                point.tcp.rz,
              ];
              liftedJoints = await getInverseKin(liftedPose, point.joints);
            }
            if (liftedJoints) {
              log_weldingExecution.info(
                'welding.partTransition.approachJ.ik',
                `파트 전환 ②(횡단): ${point.name} IK 정면+상승(+X${CROSS_CLEARANCE_X}/+Z${CROSS_LIFT_Z}) 관절로 MoveJ`,
              );
              const mjResult = await moveToJointWithStopCheck(
                liftedJoints,
                transitionSpeed,
                point.toolNum ?? 3,
                point.userNum ?? 0,
                stopRef,
              );
              if (mjResult.stopped) stopRef.current = true;
              else if (!mjResult.success) throw new Error('파트 전환(횡단) IK 접근 이동 실패');
              if (point.tcp && !stopRef.current) {
                log_weldingExecution.info(
                  'welding.partTransition.descend',
                  `파트 전환 ②.5(횡단): ${point.name} 정면 이격면(+X${CROSS_CLEARANCE_X})으로 하강`,
                );
                const descendResult = await moveToCartesianPosition(
                  point.tcp,
                  transitionSpeed,
                  100,
                  100,
                  -1,
                  1,
                  [CROSS_CLEARANCE_X, 0, 0, 0, 0, 0],
                  undefined,
                  point.toolNum ?? 3,
                  point.userNum ?? 0,
                  0,
                );
                if (descendResult?.status_code !== 200) throw new Error('파트 전환(횡단) 하강 이동 실패');
              }
            } else {
              log_weldingExecution.warn(
                'welding.partTransition.approachJ.fallback',
                `파트 전환 ②: ${point.name} 횡단 IK 실패 → 기존 MoveJ 정위치 폴백`,
              );
              const mjResult = await moveToJointWithStopCheck(
                point.joints,
                transitionSpeed,
                point.toolNum ?? 3,
                point.userNum ?? 0,
                stopRef,
              );
              if (mjResult.stopped) stopRef.current = true;
              else if (!mjResult.success) throw new Error('파트 전환(횡단) MoveJ 폴백 이동 실패');
            }
          } else if (point.tcp) {
            log_weldingExecution.info(
              'welding.partTransition.approach',
              `파트 전환 ②: ${point.name} 목표 +X +${approachOffset}mm 접근 (joints 없음 → MoveL 폴백)`,
            );
            const fallbackResult = await moveToCartesianPosition(
              point.tcp,
              transitionSpeed,
              100,
              100,
              -1,
              1,
              [approachOffset, 0, 0, 0, 0, 0],
              undefined,
              point.toolNum ?? 3,
              point.userNum ?? 0,
              0,
            );
            if (fallbackResult?.status_code !== 200) throw new Error('파트 전환(MoveL 폴백) 접근 이동 실패');
          }
        }
        if (point.tcp && !stopRef.current) {
          let pointTouchOffset: number[] = [0, 0, 0, 0, 0, 0];
          let usePointOffset = false;
          if (point.touchOffset) {
            pointTouchOffset = [
              point.touchOffset.dx,
              point.touchOffset.dy,
              point.touchOffset.dz,
              0,
              0,
              0,
            ];
            usePointOffset = true;
          }
          const startDropZ = verticalStartDropZ(i);
          if (startDropZ !== 0) {
            pointTouchOffset[2] += startDropZ;
            usePointOffset = true;
            log_weldingExecution.info(
              'welding.partStart.verticalDrop',
              `수직 시작점 ${point.name} 을 ${-startDropZ}mm 아래에서 시작 (보정 Z ${pointTouchOffset[2].toFixed(1)})`,
            );
          }
          log_weldingExecution.info(
            'welding.partTransition.final',
            `파트 전환 ③: ${point.name} 정위치${usePointOffset ? ' (touchOffset 적용)' : ''}`,
          );
          const finalResult = await moveToCartesianPosition(
            point.tcp,
            transitionSpeed,
            100,
            100,
            -1,
            usePointOffset ? 1 : 0,
            pointTouchOffset,
            undefined,
            point.toolNum ?? 3,
            point.userNum ?? 0,
            0,
          );
          if (finalResult?.status_code !== 200) throw new Error('파트 전환 정위치 이동 실패');
          await verifyStartGap(
            point,
            usePointOffset ? 1 : 0,
            pointTouchOffset,
            isDryRun && !stopRef.current,
          );
        }
        if (hasWelding && !(simMode && !isWeldingTest) && !stopRef.current)
          await feedWireAtPartStart(point);
        // [v1.1.237] 아크 조건과 트래킹은 파트의 조건 포인트에서 읽는다(모서리는 P4/P10).
        const condPoint = conditionPointAt(i) ?? point;
        if (condPoint !== point) {
          log_weldingExecution.info(
            'welding.partStart.conditionPoint',
            `파트 조건을 ${condPoint.name} 에서 읽는다 (시작점 ${point.name})`,
          );
        }
        await armArcTracking(condPoint);
        await startPartWelding(
          condPoint,
          firstWeldPoint,
          partWeave(condPoint).has,
          hasWelding,
          simMode && !isWeldingTest,
          safetySettings.gasPreFlowTime,
          partWeave(condPoint).code,
        );
        setArcActive?.(true);
        if (hasWelding && !(simMode && !isWeldingTest)) arcMayBeOn = true;
        await dwellAtPartStart(point, weldingPoints[i + 1], hasWelding && !(simMode && !isWeldingTest));
        // [v1.1.252] 수직 시작점을 내려서 시작했으면 그 구간만 빠르게 올라온다.
        if (!stopRef.current) await riseFromVerticalDrop(point, verticalStartDropZ(i));
        const ptSegIdx = i - 1;
        if (ptSegIdx >= 0 && ptSegIdx < segments.length)
          segments[ptSegIdx].actual_sec = (Date.now() - segmentStartTime) / 1000;
        segmentStartTime = Date.now();
        i++;
        continue;
      }
      const batchPoints: BatchMovePoint[] = [];
      const batchIndices: number[] = [];
      for (let j = i; j < weldingPoints.length; j++) {
        if (
          j > i &&
          partBoundaryInfo.partStartIndices.includes(j) &&
          partBoundaryInfo.pointPartIndices[j] !== partBoundaryInfo.pointPartIndices[j - 1]
        )
          break;
        const pt = weldingPoints[j];
        if (!pt.tcp) throw new Error(`${pt.name}: TCP 좌표가 없습니다.`);
        const { offset, useOffset } = determinePointTouchOffset(
          pt,
          j,
          weldingPoints,
          hasStoredTouchOffsets,
        );
        // robot-core는 배치 첫 포인트의 weaving_type만 읽어 WELD_BATCH_SPEED_SCALE의
        // 수직(0.30)/수평(0.175)을 결정한다. 지금까지 이 필드를 보내지 않아 core가
        // 항상 "" → 수평 계수로 판정, 수직 용접이 의도 대비 1.71배 느렸음 (v1.1.129 수정).
        // 실제 위빙은 startPartWelding이 point.weavingType || firstWeldPoint.weavingType
        // 순서로 거는 것과 동일하게 맞춘다.
        const ptWeavingType = pt.weavingType || firstWeldPoint.weavingType || undefined;
        batchPoints.push({
          joints: pt.joints && pt.joints.length === 6 ? pt.joints : undefined,
          tcp: [pt.tcp.x, pt.tcp.y, pt.tcp.z, pt.tcp.rx, pt.tcp.ry, pt.tcp.rz],
          speed: pt.moveSpeed,
          tool: pt.toolNum ?? 3,
          user: pt.userNum ?? 0,
          vel_mode: pt.velMode ?? 1,
          offset_flag: useOffset ? 1 : 0,
          offset,
          weaving_type: ptWeavingType,
        });
        batchIndices.push(j);
      }
      if (batchPoints.length === 0) {
        i++;
        continue;
      }
      // [v1.1.230] 배치 첫 포인트의 speed/vel_mode 를 '그 파트의 첫 포인트' 값으로 맞춘다.
      // robot-core 의 WeldBatch 는 배치 첫 포인트의 speed 만 읽는다(robot_core_all.cpp
      // 의 `float speedRaw = firstPt.value("speed", ...)`). 그런데 파트 시작점은 위쪽
      // 전환 분기에서 따로 처리하고 i++ 하므로, 배치는 항상 파트의 '두 번째' 포인트부터
      // 만들어진다. 즉 아크 조건(전류·전압·위빙)은 파트 첫 포인트에서, 이동 속도는
      // 두 번째 포인트에서 읽히고 있었다.
      // 파트 안의 포인트가 모두 같은 속도면(갭 조회가 파트 단위로 넣으므로 보통 그렇다)
      // 아무것도 바뀌지 않는다. 다를 때만 의도대로 돈다.
      //
      // v1.1.228 의 모서리 파트([P4,P3])에서 이게 드러났다. 배치가 [P3] 하나뿐인데
      // P3 는 수직 파트의 시작점이기도 해서 갭 조회가 수직 파라미터를 넣는다. 그래서
      // P4 에 모서리용 느린 속도를 넣어도 안 먹고 모서리 20mm 가 수직 속도로 돌았다.
      //
      // weaving_type 은 건드리지 않는다. robot-core 가 그걸로 고르는 두 계수
      // (WELD_BATCH_SPEED_SCALE_VERTICAL / _HORIZONTAL)가 지금 둘 다 0.431 로 같다.
      let partStartIdx = i;
      while (
        partStartIdx > 0 &&
        partBoundaryInfo.pointPartIndices[partStartIdx - 1] === partBoundaryInfo.pointPartIndices[i]
      ) {
        partStartIdx--;
      }
      // [v1.1.237] 파트 첫 포인트 -> 파트 조건 포인트. 모서리([P3,P4])는 배치 첫
      // 포인트가 곧 조건 포인트 P4 라 교정이 일어나지 않는다. 첫 포인트(P3)로
      // 덮으면 모서리가 수직 속도로 돈다.
      const partFirstPoint = conditionPointAt(partStartIdx) ?? weldingPoints[partStartIdx];
      if (partFirstPoint && weldingPoints[batchIndices[0]]?.id !== partFirstPoint.id) {
        const prevSpeed = batchPoints[0].speed;
        batchPoints[0].speed = partFirstPoint.moveSpeed;
        batchPoints[0].vel_mode = partFirstPoint.velMode ?? 1;
        if (prevSpeed !== partFirstPoint.moveSpeed) {
          log_weldingExecution.info(
            'welding.batch.speedFromPartStart',
            `배치 속도를 파트 시작점 기준으로 교정: ${weldingPoints[batchIndices[0]]?.id ?? '?'} `
            + `${prevSpeed} -> ${partFirstPoint.id} ${partFirstPoint.moveSpeed}`,
          );
        }
      }
      // v1.1.156: 설정에서 스플라인 이동을 켜면 티칭점을 모두 지나가는 경로로 바꾼다.
      // v1.1.167: 끄면 실제 용접도 드라이런과 같은 경유점 방식(per_point, 블렌드 10mm)으로 간다.
      // 1.1.149~166은 실제 용접만 끝점 보정 단일 MoveL이라 중간점 보정이 빠졌다.
      // 모재가 휘면 양 끝만 맞고 가운데는 직선으로 지나가 비드가 휘어 보였다
      // (2026-09-21 좌측 수직: 직선 보간 dx -0.05 vs P2 실측 dx -6.5, 6.5mm 차이).
      // 경유점 방식은 드라이런에서 매번 돌던 경로라 속도·위빙 조합은 확인된 상태다.
      // v1.1.170: 블렌드 10 -> 50mm. 10mm에서는 경유점(P8)에서 방향이 바뀌는 게 비드에 각지게
      // 드러났다(2026-09-21 사진). 휜 각도 1~2도 기준 경유점에서 벗어나는 거리는 0.2~0.4mm 수준이고,
      // 꺾이는 구간이 약 100mm로 늘어나 완만해진다. 가장 짧은 구간(P5->P6 약 186mm)의 절반 이하.
      // v1.1.199: 아크 트래킹이 걸리는 배치에서만 블렌드를 끈다(-1).
      // 2026-09-29 v1.1.198 실측: 트래킹 ON + blendR=50에서 로봇이 시작점에 멈춘 채
      // 10.7초 뒤 MoveL code=-4(XMLRPC 실행 실패)가 나고 컨트롤러 연결이 끊겼다.
      // 그 시점에는 비상정지도 닿지 않는데, 큐에 이미 들어간 블렌드 이동은 컨트롤러가
      // 계속 실행하므로 로봇이 혼자 움직였다. 예전 펜던트 Lua는 용접 이동을 전부
      // blend -1로 돌렸다. 트래킹 검증 동안만 같은 조건으로 맞춘다.
      // 트래킹을 끈 평소 운전은 50을 그대로 쓴다(v1.1.170의 경유점 각짐 대책).
      // v1.1.209: 수평도 블렌드를 끈다(-1). 2026-09-30 15:27 현장 사고.
      // v1.1.205의 시작점 기어가기(별도 MoveL) 직후 블렌드 이동이 겹쳐 들어가면서
      // 모션 파이프라인이 물렸다. 로봇은 끝점까지 정상 이동했는데 마지막 MoveL이
      // 반환되지 않아 아크 OFF가 나가지 못했고, 2분 넘게 제자리 용접했다.
      // 그 뒤 emergencyStop()=-1 / stopMotion()=-2 로 컨트롤러 연결이 끊겨
      // 화면 비상정지가 닿지 않았다.
      // 블렌드 이동만 완료를 기다리지 않고 바로 반환하므로, 앞 이동이 아직
      // 안 끝난 상태에서 다음 명령이 겹칠 수 있는 경로는 블렌드뿐이다.
      // 블렌드 -1인 수직(트래킹 ON)은 같은 기어가기로 정상 동작했다.
      const batchWeaveCode = getWeaveTypeCode(batchPoints[0].weaving_type ?? null);
      // [v1.1.247] 로그 표시용. armArcTracking 과 같은 파트 기준으로 판정한다.
      const batchCondPoint = conditionPointAt(batchIndices[0]) ?? weldingPoints[batchIndices[0]];
      const batchArcTracking = arcTrackingActive && batchWeaveCode >= 0 && isVerticalPartPoint(batchCondPoint?.id);
      const WAYPOINT_BLEND_MM = -1;
      // v1.1.203: 아크 트래킹이 걸리는 배치는 중간 경유점을 지나지 않고
      // 끝점까지 단일 MoveL로 간다(per_point=false). 중간점에서 방향이 꺾여
      // 비드 모양이 바뀌던 문제를 없앤다. 모재가 휘어 생기는 편차는 트래킹이 잡는다.
      // v1.1.149~166이 쓰던 경로와 같다. 끝점의 터치 보정만 적용된다.
      // v1.1.209: 수평도 끝점 단일 이동으로 통일한다.
      // 블렌드를 -1로 두고 경유점을 유지하면 경유점마다 정지·출발이라 열이 몰린다.
      // 수평 U셀의 휨은 2026-09-30 15:26 터치 실측으로 약 1.1mm였다
      // (426mm 구간, contact 절대좌표 기준 x 0.81mm / z 0.72mm). 위빙 폭 안이다.
      // 수평은 위빙이 평면 삼각파(코드 0)라 좌우 보정 조건에 안 맞아 트래킹을 못 켠다.
      // 즉 중간 편차를 잡아주는 것이 없으므로, 휨이 커지면 이 판단을 다시 봐야 한다.
      const useWaypoints = false;
      const useSpline = sequenceSettings.splineMoveEnabled && batchPoints.length >= 2;
      // [v1.1.362] 1.1.348 수직 중간 조건 변경(gap 위 박스)은 뺐다 (사용자 결정 2026-12-11). 속도를 못 바꿔 의미가 적음.
      log_weldingExecution.info(
        'welding.batch',
        useSpline
          ? `Spline move: ${batchPoints.length}포인트 (type=${sequenceSettings.splineType}, avgTime=${sequenceSettings.splineAverageTime}ms)`
          : useWaypoints
            ? `Batch MoveL: ${batchPoints.length}포인트 → 경유점 방식 (블렌드 ${WAYPOINT_BLEND_MM}mm)`
            : `Batch MoveL: ${batchPoints.length}포인트 → 끝점 단일 이동 (아크 트래킹 ${batchArcTracking ? 'ON' : 'OFF'})`,
        {
          indices: batchIndices.map(idx => weldingPoints[idx].id),
        },
      );
      // v1.1.215: 배치가 도는 동안 화면 표시를 시간으로 넘긴다. 표시 전용이다.
      const batchFromPoint = i > 0 ? weldingPoints[i - 1] : undefined;
      const batchFromTcp = batchFromPoint?.tcp
        ? [batchFromPoint.tcp.x, batchFromPoint.tcp.y, batchFromPoint.tcp.z]
        : null;
      const batchRawSpeed = batchPoints[0].speed ?? 15;
      const batchWeldPct = (batchPoints[0].vel_mode ?? 1) === 1
        ? (batchRawSpeed / 15) * WELD_BATCH_SPEED_SCALE
        : batchRawSpeed;
      const cancelBatchIndexTimers = scheduleBatchPointIndex(
        batchFromTcp,
        batchPoints,
        batchIndices,
        batchWeldPct,
        markPointIndex,
      );
      try {
        const batchResult = useSpline
          ? await splineMove(batchPoints, {
              splineType: sequenceSettings.splineType,
              averageTime: sequenceSettings.splineAverageTime,
            })
          : await batchMoveL(batchPoints, { perPoint: useWaypoints, blendR: WAYPOINT_BLEND_MM });
        // 배치는 블로킹 호출 1번이라 구간별 실측이 불가능하다. v1.1.133까지는 반환 후
        // 루프를 돌며 경과시간을 넣어, 첫 구간이 배치 전체 시간을 먹고 나머지는 0이 됐다.
        // 배치 안에서는 명령 속도가 동일하므로 거리 비율로 배분한다 (v1.1.134 수정).
        // 실측이 아니라 배분값이므로 구간 단위 정밀 비교에는 쓰지 말 것.
        const batchElapsedSec = (Date.now() - segmentStartTime) / 1000;
        const batchSegIdxs = batchIndices
          .map(idx => idx - 1)
          .filter(segIdx => segIdx >= 0 && segIdx < segments.length);
        const batchDistance = batchSegIdxs.reduce(
          (sum, segIdx) => sum + (segments[segIdx].distance_mm || 0), 0);
        for (const segIdx of batchSegIdxs) {
          segments[segIdx].actual_sec = batchDistance > 0
            ? batchElapsedSec * ((segments[segIdx].distance_mm || 0) / batchDistance)
            : batchElapsedSec / batchSegIdxs.length;
        }
        segmentStartTime = Date.now();
        for (const idx of batchIndices) markPointIndex(idx);
        if (batchResult.data?.stopped || batchResult.status_code !== 200) {
          log_weldingExecution.warn('welding.batch.stopped', 'Batch 중단', batchResult.data);
          stopRef.current = true;
          break;
        }
      } catch (batchError) {
        log_weldingExecution.error('welding.batch.error', 'Batch MoveL 실패', { error: String(batchError) });
        throw batchError;
      } finally {
        cancelBatchIndexTimers();
      }
      i += batchPoints.length;
    }
    if (stopRef.current) {
      const stoppedResult = await handleStopped(lastPointIndex);
      const opName = simMode ? (isDryRun ? 'DryRun' : '시뮬레이션') : '용접';
      showAlert(`${opName}이(가) 중단되었습니다.`, { type: 'warning', title: `${opName} 중단` });
      return stoppedResult;
    }
    setArcActive?.(false);
    if (runHasWeaving) {
      await endWeave();
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    if (hasWelding && !simMode && !isWeldingTest) {
      // v1.1.219: 마지막 파트도 전류 다운슬로프로 크레이터를 채운다.
      // [v1.1.228] 비드가 끊기는 자리(P1/P7)에서만.
      const lastPt = weldingPoints[weldingPoints.length - 1];
      const craterOnFinal = isCraterEndPointId(lastPt?.id);
      // [v1.1.319] 파트 끝과 같게 마지막 파트의 조건 포인트에서 읽는다.
      const lastStarts = partBoundaryInfo.partStartIndices.filter(s => s <= weldingPoints.length - 1);
      const lastStartIdx = lastStarts.length ? Math.max(...lastStarts) : 0;
      const lastCond = conditionPointAt(lastStartIdx) ?? lastPt;
      log_weldingExecution.info(
        'welding.final.crater',
        `전체 종료: ${lastPt?.id ?? '?'} 크레이터 ${craterOnFinal ? '적용' : '생략(이어짐)'}`,
      );
      await arcOff(
        0,
        0,
        1000,
        safetySettings.gasPostFlowTime,
        craterOnFinal
          ? buildCraterFill(
              lastCond?.weldCurrent ?? firstWeldPoint?.weldCurrent,
              lastCond?.weldVoltage ?? firstWeldPoint?.weldVoltage,
            )
          : undefined,
      );
      markArcOff();  // v1.1.218: 수동 송급 프로파일 선택용 시각
    }
    arcMayBeOn = false;
    if (arcTrackingActive) await arcTraceControl({ flag: 0 }).catch(() => {});
    if (!stopRef.current) {
      const lastWeldPoint = weldingPoints[weldingPoints.length - 1];
      if (lastWeldPoint?.tcp && isVerticalEndPointId(lastWeldPoint.id)) {
        // [v1.1.253] 수직 끝(P1/P7)에서 끝나면 토치축 후퇴(위·바깥) 대신 아래로 빠져나온다.
        log_weldingExecution.info('welding.retract', `${lastWeldPoint.name} 뒤로 빠져나오기`);
        await exitFromVerticalEnd(lastWeldPoint, 30);
      } else if (lastWeldPoint?.tcp) {
        log_weldingExecution.info('welding.retract', 'TCP Z -100mm 후퇴');
        const retreatResult = await moveToCartesianPosition(
          lastWeldPoint.tcp,
          30,
          100,
          100,
          -1,
          2,
          [0, 0, -100, 0, 0, 0],
          undefined,
          lastWeldPoint.toolNum ?? 3,
          lastWeldPoint.userNum ?? 0,
          0,
        );
        // v1.1.217: 토치축 -Z 100mm 가 거부되면 base +X 로 거리를 줄여가며 다시 시도한다.
        //
        // 2026-10-01 15:03 로그: 수직 끝점(P1, z=539.7)에서
        //   MoveL() -> code=112 | 직선이동 실패
        // 가 나고 경고만 남긴 채 홈으로 MoveJ 했다. 물러나지 않은 자리에서 팔이
        // 움직이니 와이어가 모재를 스친다(현장 확인).
        // 토치축 -Z 100mm 는 2026-09-22 에도 P1 에서 같은 112 로 거부된 방향이다.
        // P1 에서 실제로 도달하는 것은 base +X 쪽이고, 터치센싱 접근이 매 사이클
        // 그 자리를 쓴다. v1.1.212 의 파트 전환 후퇴와 같은 사다리를 여기에도 쓴다.
        //
        // 토치축 -Z 가 되는 끝점(P7/P12 등)은 종전대로 그쪽을 쓴다. 실패했을 때만
        // 대체 경로로 넘어간다.
        if (retreatResult?.status_code !== 200) {
          log_weldingExecution.warn(
            'welding.retract.failed',
            `최종 후퇴(토치축 -Z 100mm) 실패 (status=${retreatResult?.status_code}) - base +X 로 재시도`,
          );
          const fallbackMm = await retreatBaseX(
            lastWeldPoint,
            sequenceSettings.touchHomeRetractOffset,
            30,
          );
          if (fallbackMm === 0) {
            log_weldingExecution.warn(
              'welding.retract.none',
              `최종 후퇴 실패 - 그 자리에서 홈으로 간다. 와이어가 모재에 닿을 수 있다`,
            );
          } else {
            log_weldingExecution.info(
              'welding.retract.fallback',
              `최종 후퇴: base +X ${fallbackMm}mm 적용`,
            );
          }
        }
      }
    }
    if (!stopRef.current && homePoint?.joints) {
      log_weldingExecution.info('welding.homeReturn', 'Home으로 복귀');
      const lastPointForHome = weldingPoints[weldingPoints.length - 1];
      if ((lastPointForHome?.id ?? '').toLowerCase() === 'p7') {
        // [v1.1.279] P7 은 P8 높이까지 내려간 뒤 홈. moveStopCheck.ts moveHomeFromP7ViaP8 참고.
        const p8 = teachingPoints.find(pt => pt.id.toLowerCase() === 'p8' && pt.isSaved && pt.tcp);
        await moveHomeFromP7ViaP8(lastPointForHome?.tcp, p8, homePoint, stopRef, VERTICAL_END_HOME_LIN);
      } else if (isVerticalEndPointId(lastPointForHome?.id)) {
        // [v1.1.261] 수직 끝(P1/P7)에서는 직선 -> (거부 시) 팔 접기 -> 회전.
        await moveHomeFromVerticalEnd(homePoint, stopRef, VERTICAL_END_HOME_LIN);
      } else {
        await moveToJointWithStopCheck(
          homePoint.joints,
          homePoint.moveSpeed || 50,
          homePoint.toolNum ?? 3,
          homePoint.userNum ?? 0,
          stopRef,
        );
      }
    }
    const completedAt = new Date();
    const actualDurationSec = (completedAt.getTime() - startedAt.getTime()) / 1000;
    const timeDifferenceSec = actualDurationSec - totalExpectedDurationSec;
    const timeDifferencePercent =
      totalExpectedDurationSec > 0 ? (timeDifferenceSec / totalExpectedDurationSec) * 100 : 0;
    const operationType: 'welding' | 'dryrun' | 'simulation' = simMode
      ? isDryRun
        ? 'dryrun'
        : 'simulation'
      : 'welding';
    const result: WeldingResult = {
      operationType,
      jobId,
      jobName,
      startedAt,
      completedAt,
      totalDistanceMm: totalPathDistance,
      cpm: representativeCpm,
      expectedDurationSec: totalExpectedDurationSec,
      actualDurationSec,
      timeDifferenceSec,
      timeDifferencePercent,
      segments,
      totalPoints: weldingPoints.length,
      completedPoints: weldingPoints.length,
      resultStatus: 'success',
    };
    const logId = await saveWeldingLog({
      jobId,
      jobName,
      operationType,
      startType: startFromClosest ? 'continue' : 'start',
      startedAt,
      completedAt,
      totalDistanceMm: totalPathDistance,
      cpm: representativeCpm,
      expectedDurationSec: totalExpectedDurationSec,
      actualDurationSec,
      segments,
      totalPoints: weldingPoints.length,
      completedPoints: weldingPoints.length,
      weldingPoints,
      firstWeldPoint,
      resultStatus: 'success',
    });
    if (logId) result.logId = logId;
    setLastWeldingResult(result);
    totalTimer.end('welding.complete', '용접 완료');
    const operationName =
      operationType === 'welding' ? '용접' : operationType === 'dryrun' ? 'DryRun' : '시뮬레이션';
    showAlert(
      [
        `${operationName} 완료`,
        ``,
        `용접 거리: ${weldPathDistance.toFixed(1)} mm (전환 이동 ${(totalPathDistance - weldPathDistance).toFixed(1)} mm 별도)`,
        `속도(CPM): ${representativeCpm} cm/min`,
        `예상: ${totalExpectedDurationSec.toFixed(1)}초 / 실제: ${actualDurationSec.toFixed(1)}초`,
        `차이: ${timeDifferenceSec >= 0 ? '+' : ''}${timeDifferenceSec.toFixed(1)}초 (${timeDifferencePercent >= 0 ? '+' : ''}${timeDifferencePercent.toFixed(1)}%)`,
      ].join('\n'),
      { type: 'success', title: `${operationName} 완료` },
    );
    return result;
  } catch (error) {
    log_weldingExecution.error('welding.error', '용접 오류', { error: String(error) });
    const failedAt = new Date();
    const failedDuration = (failedAt.getTime() - startedAt.getTime()) / 1000;
    const failedOpType: 'welding' | 'dryrun' | 'simulation' = simMode
      ? isDryRun
        ? 'dryrun'
        : 'simulation'
      : 'welding';
    await saveWeldingLog({
      jobId,
      jobName,
      operationType: failedOpType,
      startType: startFromClosest ? 'continue' : 'start',
      startedAt,
      completedAt: failedAt,
      totalDistanceMm: totalPathDistance || 0,
      cpm: representativeCpm || 0,
      expectedDurationSec: totalExpectedDurationSec || 0,
      actualDurationSec: failedDuration,
      segments: segments || [],
      totalPoints: weldingPoints?.length || 0,
      completedPoints: lastPointIndex >= 0 ? lastPointIndex : 0,
      weldingPoints: weldingPoints || [],
      firstWeldPoint,
      resultStatus: 'failed',
      errorMessage: String(error),
    }).catch(() => {});
    showAlert('용접 중 오류가 발생했습니다: ' + String(error), {
      type: 'error',
      title: '용접 오류',
    });
    try {
      if (
        typeof window !== 'undefined' &&
        localStorage.getItem('vot.diagnosticLogs.autoSendOnError') === '1'
      ) {
        const recipient =
          localStorage.getItem('vot.diagnosticLogs.recipient') || 'coddak2@gmail.com';
        const { sendDiagnosticLogsEmail } = await import('../../../../lib/robotApi');
        sendDiagnosticLogsEmail(
          recipient,
          1,
          `자동발송 — 용접 오류: ${String(error).slice(0, 200)} | 단계: ${lastPointIndex}`,
          1,
        )
          .then(r => log_weldingExecution.info('welding.autoLogSend', '진단 로그 자동 발송', { ok: r.ok }))
          .catch(() => {});
      }
    } catch {
    }
    if (blackflyRunId) blackflyStop();
    try {
      const { emergencyWeldingShutdown } = await import('../../../../utils');
      await emergencyWeldingShutdown();
      log_weldingExecution.info('welding.emergencyShutdown', '서버 비상 종료 API 호출 성공');
    } catch {
      log_weldingExecution.warn('welding.emergencyShutdown.fallback', '서버 비상 종료 실패, 개별 호출로 폴백');
      await safeEndWeave();
      await safeArcOff(500);
      await arcTraceControl({ flag: 0 }).catch(() => {});
    }
    return null;
  }
}
