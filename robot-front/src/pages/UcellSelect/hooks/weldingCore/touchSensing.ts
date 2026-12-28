import { TeachingPoint, getExecutableParts, flattenExecutableParts } from '../..';
import { enableRobot, RealtimeRobotStatus, findDx, findDy, findDz } from '../../../../lib';
import { createLogger } from '../../../../lib';
import React from 'react';
import { WeldingSequenceSettings, TouchSensingOptions, TouchSensingResult } from './weldingCoreTypes';
import { PointTouchResult, performDryRunForPoint } from './touchDryRun';
import { getTouchDirections } from './touchDirections';
import { loadWeldingSettings } from './sequenceSettings';
import { moveToCartesianWithStopCheck, moveToJointWithStopCheck, moveHomeFromVerticalEnd, moveHomeFromP7ViaP8, VERTICAL_END_HOME_LIN, checkStartJ1, P7_EXIT_SLOW } from './moveStopCheck';
import { getUcellShiftForTouch, applyUcellShift } from '../../../../lib/cameraApi';

const log_touchSensing = createLogger('weldingCore.touchSensing');
export interface TouchSensingContext {
  stopRef: React.MutableRefObject<boolean>;
  setCurrentPointIndex: (index: number) => void;
  showAlert: (
    message: string,
    options?: { type?: 'error' | 'warning' | 'info' | 'success'; title?: string },
  ) => void;
}
async function performRealTouchSensing(
  point: TeachingPoint,
  sequenceSettings: WeldingSequenceSettings,
  depthOffset: number,
  zOffset: number,
  touchBottom: boolean,
  stopRef: React.MutableRefObject<boolean>,
): Promise<PointTouchResult> {
  const pointIdLower = point.id.toLowerCase();
  const directions = getTouchDirections(
    pointIdLower,
    sequenceSettings,
    touchBottom,
    point.touchBottom,
  );
  const {
    hasCenter,
    hasLeft,
    hasRight,
    hasTop,
    hasBottomDir,
    hasSide,
    sideDirection,
    isHorizontal,
    applyDepthOffset,
  } = directions;
  let dx = 0,
    dy = 0,
    dz = 0;
  // v1.1.150: 탐색이 실패(미접촉 포함)하면 이 포인트 결과를 쓰지 않고 실패로 돌려준다.
  // 이전에는 실패한 방향만 0으로 두고 다음으로 넘어갔다.
  // [v1.1.370] 실패를 움직인 거리로 나눠 작업자에게 할 일을 다르게 알린다(사용자 요청 2026-12-15).
  // 코어는 실패해도 data.delta_x|y|z(움직인 거리)와 search_dis(탐색 거리)를 돌려준다.
  // - 1mm 미만: 출발 전에 거부(12-15 P11 하단 0.04mm) -> 포인트 자세·탐색 거리 문제
  // - 탐색 거리 -2mm 이상: 끝까지 가도 안 닿음(12-15 P4 앞판 80.1mm) -> 와이어 길이·U셀 위치 문제
  // - 그 사이: 가다가 멈춤 -> 간섭·알람 확인
  const searchFailure = (
    label: string,
    res: { status_code?: number; message?: string; data?: unknown } | null | undefined,
  ): PointTouchResult => {
    const reason = res?.message ?? `status=${res?.status_code ?? 'none'}`;
    const d = (res?.data ?? {}) as Record<string, unknown>;
    const deltaKey = Object.keys(d).find(k => k.startsWith('delta_'));
    const deltaRaw = deltaKey ? Number(d[deltaKey]) : NaN;
    const searchDis = Number(d.search_dis);
    const moved = Math.abs(deltaRaw);
    let kind: 'notMoved' | 'noContact' | 'midStop' | 'unknown' = 'unknown';
    let guide = '';
    if (Number.isFinite(moved)) {
      if (moved < 1) {
        kind = 'notMoved';
        guide = `로봇이 탐색을 시작하지 못했습니다(움직인 거리 ${moved.toFixed(1)}mm).\n` +
          '이 포인트의 토치 자세나 탐색 끝 위치가 로봇이 갈 수 없는 자세일 수 있습니다.\n' +
          '이 포인트를 다시 찍거나, 설정에서 터치 탐색 거리를 줄여 보세요.';
      } else if (Number.isFinite(searchDis) && searchDis > 0 && moved >= searchDis - 2) {
        kind = 'noContact';
        guide = `탐색 거리 ${searchDis.toFixed(0)}mm 를 다 가도록 닿지 않았습니다.\n` +
          '와이어 길이(25mm)와 U셀 위치를 확인하세요.';
      } else {
        kind = 'midStop';
        guide = `${moved.toFixed(1)}mm 가다가 멈췄습니다.\n` +
          '주변에 부딪힌 곳이 없는지, 로봇 알람을 확인하세요.';
      }
    }
    log_touchSensing.error('touchSensing.search.failed', `${point.name} ${label} 탐색 실패`, {
      status: res?.status_code,
      reason,
      kind,
      moved: Number.isFinite(moved) ? moved : null,
      searchDis: Number.isFinite(searchDis) ? searchDis : null,
    });
    const error = guide
      ? `${point.name} ${label} 탐색 실패\n${guide}`
      : `${point.name} ${label} 탐색 실패: ${reason}`;
    return { dx, dy, dz, stopped: false, error };
  };
  try {
    if (hasCenter && !stopRef.current) {
      // [v1.1.235] depthOffset 적용 여부는 applyDepthOffset 이 정한다.
      // 가로로 분류된 포인트 중 모서리 시작점(P4/P10)은 세로와 같이 5mm 를 붙인다.
      // 사유는 touchDirections.ts 의 CORNER_START_POINTS 주석에 적었다.
      if (isHorizontal && !applyDepthOffset) {
        log_touchSensing.info('touchSensing.findDx.center', `${point.name} 중앙 터치 시작 (가로용접 Base -X)`);
        const dxResult = await findDx(-1);
        if (!(dxResult?.status_code === 200 && dxResult.data?.delta_x !== undefined)) return searchFailure('중앙(X)', dxResult);
        if (dxResult?.status_code === 200 && dxResult.data?.delta_x !== undefined) {
          dx = dxResult.data.delta_x;
          log_touchSensing.info(
            'touchSensing.findDx.center.result',
            `중앙 터치 완료 (가로: depthOffset 미적용)`,
            { rawDx: dxResult.data.delta_x, dx },
          );
        }
      } else {
        log_touchSensing.info('touchSensing.findDx', `${point.name} 중앙 터치 시작 (세로용접 -X방향)`);
        const dxResult = await findDx(-1);
        if (!(dxResult?.status_code === 200 && dxResult.data?.delta_x !== undefined)) return searchFailure('중앙(X)', dxResult);
        if (dxResult?.status_code === 200 && dxResult.data?.delta_x !== undefined) {
          dx = dxResult.data.delta_x + depthOffset;
          log_touchSensing.info('touchSensing.findDx.result', `중앙 터치 완료`, {
            rawDx: dxResult.data.delta_x,
            depthOffset,
            dx,
          });
        }
      }
    }
    if (stopRef.current) return { dx, dy, dz, stopped: true };
    if (!isHorizontal) {
      if (hasLeft && !stopRef.current) {
        log_touchSensing.info('touchSensing.findDy.left', `${point.name} 좌측 터치 시작 (-Y방향)`);
        const dyLeftResult = await findDy(-1);
        if (!(dyLeftResult?.status_code === 200 && dyLeftResult.data?.delta_y !== undefined)) return searchFailure('좌측(Y)', dyLeftResult);
        if (dyLeftResult?.status_code === 200 && dyLeftResult.data?.delta_y !== undefined) {
          dy = dyLeftResult.data.delta_y + depthOffset;
          log_touchSensing.info('touchSensing.findDy.left.result', `좌측 터치 완료`, {
            rawDy: dyLeftResult.data.delta_y,
            depthOffset,
            dy,
          });
        }
      }
      if (stopRef.current) return { dx, dy, dz, stopped: true };
      if (hasRight && !stopRef.current) {
        log_touchSensing.info('touchSensing.findDy.right', `${point.name} 우측 터치 시작 (+Y방향)`);
        const dyRightResult = await findDy(1);
        if (!(dyRightResult?.status_code === 200 && dyRightResult.data?.delta_y !== undefined)) return searchFailure('우측(Y)', dyRightResult);
        if (dyRightResult?.status_code === 200 && dyRightResult.data?.delta_y !== undefined) {
          const rightDy = dyRightResult.data.delta_y - depthOffset;
          dy = hasLeft ? (dy + rightDy) / 2 : rightDy;
          log_touchSensing.info('touchSensing.findDy.right.result', `우측 터치 완료`, {
            rawDy: dyRightResult.data.delta_y,
            depthOffset,
            dy,
            averaged: hasLeft,
          });
        }
      }
    } else if (hasSide) {
      const sideLabel = sideDirection === -1 ? '좌측(Base -Y)' : '우측(Base +Y)';
      if (!stopRef.current) {
        log_touchSensing.info('touchSensing.findDy.side', `${point.name} ${sideLabel} 터치 시작`);
        const dyResult = await findDy(sideDirection);
        if (!(dyResult?.status_code === 200 && dyResult.data?.delta_y !== undefined)) return searchFailure('측면(Y)', dyResult);
        if (dyResult?.status_code === 200 && dyResult.data?.delta_y !== undefined) {
          // [v1.1.235] 측면 Y 도 depthOffset 을 탐침 방향의 반대로 붙인다.
          // 세로 쪽과 같은 규칙이다. 좌측(dir=-1)은 +depthOffset, 우측(dir=+1)은
          // -depthOffset 이라 `- sideDirection * depthOffset` 한 줄로 맞는다.
          const sideOffset = applyDepthOffset ? -sideDirection * depthOffset : 0;
          dy = dyResult.data.delta_y + sideOffset;
          log_touchSensing.info(
            'touchSensing.findDy.side.result',
            `${sideLabel} 터치 완료`,
            { rawDy: dyResult.data.delta_y, depthOffset: sideOffset, dy },
          );
        }
      }
    }
    if (stopRef.current) return { dx, dy, dz, stopped: true };
    if (hasTop && !stopRef.current) {
      log_touchSensing.info('touchSensing.findDz.top', `${point.name} 상단 터치 시작 (Base +Z)`);
      const dzResult = await findDz(1);
      if (!(dzResult?.status_code === 200 && dzResult.data?.delta_z !== undefined)) return searchFailure('상단(Z)', dzResult);
      if (dzResult?.status_code === 200 && dzResult.data?.delta_z !== undefined) {
        dz = dzResult.data.delta_z;
        log_touchSensing.info('touchSensing.findDz.top.result', `상단 터치 완료`, { dz });
      }
    }
    if (stopRef.current) return { dx, dy, dz, stopped: true };
    if (hasBottomDir && !stopRef.current) {
      log_touchSensing.info('touchSensing.findDz.bottom', `${point.name} 하단 터치 시작 (Base -Z)`);
      const dzResult = await findDz(-1);
      if (!(dzResult?.status_code === 200 && dzResult.data?.delta_z !== undefined)) return searchFailure('하단(Z)', dzResult);
      if (dzResult?.status_code === 200 && dzResult.data?.delta_z !== undefined) {
        dz = hasTop ? (dz + dzResult.data.delta_z) / 2 : dzResult.data.delta_z;
        log_touchSensing.info('touchSensing.findDz.bottom.result', `하단 터치 완료`, { dz, averaged: hasTop });
      }
    }
  } catch (error) {
    log_touchSensing.error('touchSensing.point.error', `${point.name} 터치 센싱 오류`, { error: String(error) });
    return { dx, dy, dz, stopped: false, error: String(error) };
  }
  // [v1.1.232] Z 전용 여유값. depthOffset 은 X/Y 에만 붙어서 토치가 '와이어 끝이
  // 모재에 닿던 높이'에 그대로 섰다. 그래서 CTWD 가 터치 당시 와이어 길이에
  // 그대로 끌려다녔고, 와이어가 1mm 짧으면 스틱아웃도 1mm 짧아졌다.
  // 여기서 dz 를 양수 방향으로 밀면 토치만 그만큼 높이 서고 스틱아웃이 길어진다.
  // Z 탐색을 실제로 한 포인트에만 적용한다. 안 한 포인트는 dz 가 0 이고,
  // 거기에 여유값을 더하면 없던 보정이 생긴다.
  if ((hasTop || hasBottomDir) && zOffset !== 0) {
    const beforeZ = dz;
    dz += zOffset;
    log_touchSensing.info('touchSensing.findDz.zOffset', `Z 여유값 적용`, {
      rawDz: beforeZ,
      zOffset,
      dz,
    });
  }
  return { dx, dy, dz, stopped: stopRef.current };
}
export async function executeTouchSensing(
  teachingPoints: TeachingPoint[],
  robotState: RealtimeRobotStatus | null,
  options: TouchSensingOptions | undefined,
  context: TouchSensingContext,
): Promise<TouchSensingResult[]> {
  const { stopRef, setCurrentPointIndex, showAlert } = context;
  stopRef.current = false;
  const totalTimer = log_touchSensing.startTimer();
  const isDryRun = options?.isDryRun ?? false;
  const modeLabel = isDryRun ? '터치 테스트' : '터치 센싱';
  log_touchSensing.info('touchSensing.start', `${modeLabel} 시작`, { isDryRun });
  const touchBottom = options?.touchBottom ?? false;
  const suppressAlerts = options?.suppressAlerts ?? false;
  const onUpdatePoint = options?.onUpdatePoint;
  const { sequence: sequenceSettings } = await loadWeldingSettings();
  const depthOffset = options?.depthOffset ?? sequenceSettings.touchOffsetDepth;
  // [v1.1.232] 0~30mm 로 막는다. 오타로 큰 값이 들어가면 토치가 그만큼 떠서
  // 아크가 안 붙는다.
  const Z_OFFSET_MAX = 30;
  const rawZOffset = sequenceSettings.touchOffsetDepthZ ?? 0;
  const zOffset = Math.min(Z_OFFSET_MAX, Math.max(0, rawZOffset));
  if (rawZOffset !== zOffset) {
    log_touchSensing.warn('touchSensing.zOffset.clamped', 'Z 여유값이 0~30mm 범위를 벗어나 제한했습니다', {
      rawZOffset,
      zOffset,
    });
  }
  log_touchSensing.info('touchSensing.settings', '설정 로드 완료', {
    touchSensingEnabled: sequenceSettings.touchSensingEnabled,
    touchSpeed: sequenceSettings.touchSpeed,
    touchDistance: sequenceSettings.touchDistance,
    touchApproachOffset: sequenceSettings.touchApproachOffset,
    touchBottom,
    depthOffset,
    zOffset,
  });
  const partWeldEnabled = options?.partWeldEnabled;
  const executableParts = getExecutableParts(teachingPoints, partWeldEnabled);
  const TOUCH_SENSING_ORDER = [
    'p1',
    'p2',
    'p3',
    'p4',
    'p5',
    'p6',
    'p12',
    'p11',
    'p10',
    'p9',
    'p8',
    'p7',
  ];
  const touchRank = (id: string) => {
    const i = TOUCH_SENSING_ORDER.indexOf(id.toLowerCase());
    return i === -1 ? Number.MAX_SAFE_INTEGER : i;
  };
  // [v1.1.232] 중복 포인트를 거른다.
  // flattenExecutableParts 는 파트를 그대로 이어붙인다. v1.1.228 에서 모서리를
  // 별도 파트로 떼면서 P3 와 P9 가 두 파트에 들어갔다(모서리 파트의 끝점이자
  // 수직 파트의 시작점이라 좌표를 공유한다). 그대로 두면 그 두 포인트를 두 번
  // 터치한다. 시간도 두 배고, 와이어가 탐침이라 접촉이 늘수록 소모된다.
  // 두 번째 측정이 첫 번째를 덮어쓰기만 하므로 결과는 같다. 횟수만 낭비였다.
  const seenPointIds = new Set<string>();
  const savedPoints = flattenExecutableParts(executableParts)
    .filter(pt => {
      const id = pt.id.toLowerCase();
      if (seenPointIds.has(id)) return false;
      seenPointIds.add(id);
      return true;
    })
    .sort((a, b) => touchRank(a.id) - touchRank(b.id));
  if (savedPoints.length === 0) {
    log_touchSensing.warn('touchSensing.noPoints', '저장된 티칭 포인트가 없음');
    showAlert('저장된 티칭 포인트가 없습니다. (각 파트에 2개 이상 포인트 필요)', {
      type: 'warning',
      title: '포인트 없음',
    });
    return [];
  }
  // [v1.1.323] 시작 전 J1 확인. moveStopCheck.ts checkStartJ1 참고.
  const j1Check = await checkStartJ1(teachingPoints);
  if (!j1Check.ok) {
    showAlert(j1Check.message ?? '로봇 자세 확인 필요', { type: 'error', title: `${modeLabel} 시작 안 함` });
    return [];
  }
  // [v1.1.310] Gemini U셀 위치 대략 보정. 카메라 연결 + 기준 등록돼 있을 때만.
  // 티칭 포인트를 U셀이 움직인 만큼 옮겨서 터치를 시작하고, 저장하는 보정값은 '카메라 이동 + 터치 측정'이다
  // (용접은 종전처럼 교시 좌표 + 보정값). 카메라가 없거나 기준이 없으면 shift 가 null 이라 종전과 같다.
  // 보정을 못 쓰는 경우(홈이 아님, 판정 실패)도 종전처럼 교시 좌표로 진행하고 완료 알림에 사유를 붙인다.
  // 토치 자세(rx,ry,rz)는 그대로 둔다(회전 3도 이내만 씀).
  const camera = await getUcellShiftForTouch();
  if (stopRef.current) return [];
  const camShift = camera.shift;
  const camOffsets = new Map<string, number[]>();
  const shiftPoint = (pt: TeachingPoint): TeachingPoint => {
    if (!camShift || !pt.tcp) return pt;
    const tcp = applyUcellShift(pt.tcp, camShift);
    camOffsets.set(pt.id, [tcp.x - pt.tcp.x, tcp.y - pt.tcp.y, tcp.z - pt.tcp.z]);
    return { ...pt, tcp };
  };
  const camOffsetOf = (id: string) => camOffsets.get(id) ?? [0, 0, 0];
  setCurrentPointIndex(0);
  const touchResults: TouchSensingResult[] = [];
  const Z_APPROACH_OFFSET = sequenceSettings.touchApproachOffset;
  // p9/p10: 같은 위치(우측 수평 코너)에 티칭되어 있고, U셀 구조물과의 간섭으로
  // 로컬 +X 접근 시 충돌(code=185) 반복 확인됨. 로컬 -Y로 접근.
  const NEAR_UCELL_CORNER = ['p9', 'p10'];
  const getApproachOffsetPos = (pointId: string, offset: number): number[] =>
    NEAR_UCELL_CORNER.includes(pointId.toLowerCase()) ? [0, -offset, 0, 0, 0, 0] : [offset, 0, 0, 0, 0, 0];
  // 접근 오프셋은 탐색 거리(touch_distance) 안에 들어와야 하므로 짧다.
  // 반면 홈 복귀 직전 후퇴는 U셀과의 간섭을 피해야 해서 길어야 한다.
  // 두 값을 한 설정으로 묶으면 한쪽이 반드시 망가지므로 분리한다. (v1.1.141)
  const HOME_RETRACT_OFFSET = sequenceSettings.touchHomeRetractOffset;
  try {
    if (!robotState?.servo_enabled) {
      log_touchSensing.info('touchSensing.setup', '서보 활성화 중...');
      await enableRobot();
    }
    let lastPoint: TeachingPoint | null = null;
    // 같은 용접선의 연속 포인트는 어프로치 경유점 없이 바로 이동한다 (v1.1.152, 시험 적용).
    // 탐색 후 각 축에서 10mm 후퇴해 있으므로 벽에서 떨어진 채 용접선과 나란히 이동한다.
    // 이전 Lua 프로그램도 그룹 첫 포인트만 떨어져서 접근하고 나머지는 바로 Lin으로 이동했다.
    // P9/P10(우측 코너)은 +X 접근 충돌(code=185) 이력이 있어 도착점일 때는 기존 어프로치를 유지한다.
    // 문제가 생기면 이 조건(sameSeamAsPrev)만 빼면 이전 동작으로 돌아간다.
    const TOUCH_SEAM_GROUPS: string[][] = [
      ['p1', 'p2', 'p3'],
      ['p4', 'p5', 'p6'],
      ['p12', 'p11', 'p10'],
      ['p9', 'p8', 'p7'],
    ];
    const isSameSeam = (prev: TeachingPoint | null, cur: TeachingPoint): boolean => {
      if (!prev) return false;
      const a = prev.id.toLowerCase();
      const b = cur.id.toLowerCase();
      if (NEAR_UCELL_CORNER.includes(b)) return false;
      return TOUCH_SEAM_GROUPS.some(g => g.includes(a) && g.includes(b));
    };
    // 실패 사유. 하나라도 실패하면 즉시 중단한다 (v1.1.150).
    // 실패 후에는 로봇이 에러 상태라 이후 명령이 전부 거부되고, 건너뛰고 진행하면
    // 측정값이 없는 포인트가 보간값으로 용접되기 때문이다.
    let failure: string | null = null;
    // 보정값은 전체가 끝난 뒤 한꺼번에 저장한다. 실패하면 저장하지 않는다.
    const pendingUpdates: TouchSensingResult[] = [];
    const isSameTcpPosition = (a: TeachingPoint | null, b: TeachingPoint): boolean => {
      if (!a?.tcp || !b.tcp) return false;
      return (
        a.tcp.x === b.tcp.x &&
        a.tcp.y === b.tcp.y &&
        a.tcp.z === b.tcp.z &&
        a.tcp.rx === b.tcp.rx &&
        a.tcp.ry === b.tcp.ry &&
        a.tcp.rz === b.tcp.rz &&
        (a.toolNum ?? 0) === (b.toolNum ?? 0) &&
        (a.userNum ?? 0) === (b.userNum ?? 0)
      );
    };
    for (let i = 0; i < savedPoints.length; i++) {
      if (stopRef.current) break;
      const point = shiftPoint(savedPoints[i]);
      setCurrentPointIndex(i);
      log_touchSensing.info('touchSensing.point', `[${i + 1}/${savedPoints.length}] ${point.name} 터치 센싱`);
      const pointIdLower = point.id.toLowerCase();
      const directions = getTouchDirections(
        pointIdLower,
        sequenceSettings,
        touchBottom,
        point.touchBottom,
      );
      const { hasCenter, hasLeft, hasRight, hasTop, hasBottomDir, hasSide } = directions;
      log_touchSensing.info('touchSensing.directions', `${point.name} 터치 방향`, {
        pointId: pointIdLower,
        hasCenter,
        hasLeft,
        hasRight,
        hasTop,
        hasBottomDir,
        hasSide,
      });
      const hasAnyDirection = hasCenter || hasLeft || hasRight || hasTop || hasBottomDir || hasSide;
      if (!hasAnyDirection) {
        log_touchSensing.info('touchSensing.skipPoint', `${point.name} 테스트할 면 없음 - 포인트 건너뜀`);
        continue;
      }
      const samePositionAsPrev = isSameTcpPosition(lastPoint, point);
      const sameSeamAsPrev = isSameSeam(lastPoint, point);
      lastPoint = point;
      if (point.tcp) {
        const { x: px, y: py, z: pz, rx: prx, ry: pry, rz: prz } = point.tcp;
        const toolNum = point.toolNum ?? 0;
        const userNum = point.userNum ?? 0;
        if (!samePositionAsPrev && !sameSeamAsPrev) {
          const approachOffsetPos = getApproachOffsetPos(point.id, Z_APPROACH_OFFSET);
          log_touchSensing.info(
            'touchSensing.approach',
            `${point.name} ${NEAR_UCELL_CORNER.includes(pointIdLower) ? '-Y' : '+X'} 오프셋 위치로 이동`,
          );
          const approachResult = await moveToCartesianWithStopCheck(
            { x: px, y: py, z: pz, rx: prx, ry: pry, rz: prz },
            sequenceSettings.touchSensingPointSpeed,
            100,
            100,
            -1,
            1,
            approachOffsetPos,
            undefined,
            toolNum,
            userNum,
            stopRef,
          );
          if (approachResult.stopped) {
            log_touchSensing.info('touchSensing.approach.stopped', '접근 중 정지됨');
            break;
          }
          if (!approachResult.success) {
            log_touchSensing.error('touchSensing.approach.failed', `${point.name} 접근 실패`);
            failure = `${point.name} 접근 이동 실패 (로봇 에러 상태일 수 있음)`;
            break;
          }
        } else if (sameSeamAsPrev && !samePositionAsPrev) {
          log_touchSensing.info(
            'touchSensing.sameSeam',
            `${point.name} 이전 포인트와 같은 용접선 - 오프셋 접근 생략, 바로 이동`,
          );
        } else {
          // 이전 포인트와 같은 좌표라도, 터치센싱 탐색+후퇴로 실제 위치가 티칭 좌표에서
          // 미세하게 벗어나 있을 수 있으므로 오프셋 접근(왕복)만 생략하고 정확 위치 이동은 항상 실행한다.
          log_touchSensing.info(
            'touchSensing.samePosition',
            `${point.name} 이전 포인트와 동일 좌표 - 오프셋 접근 생략 (정확 위치 이동은 실행)`,
          );
        }
        // [v1.1.328] 이전 포인트와 같은 좌표(네 점 방식 P3 -> P4)면 이 이동은 터치 후퇴 자리에서
        // 티칭 위치까지 몇 mm 라, 포인트 이동 속도(노트북 80)로는 출발하자마자 멈추며 움찔한다(사용자 2026-11-27).
        // 이동은 그대로 하고(2026-09-11 충돌 이후 필수) 속도만 최대 20 으로.
        const SAME_POSITION_MOVE_MAX_SPEED = 20;
        const exactMoveSpeed = samePositionAsPrev
          ? Math.min(sequenceSettings.touchSensingPointSpeed, SAME_POSITION_MOVE_MAX_SPEED)
          : sequenceSettings.touchSensingPointSpeed;
        log_touchSensing.info('touchSensing.move', `${point.name} 정확한 위치로 이동 (속도 ${exactMoveSpeed})`);
        const moveResult = await moveToCartesianWithStopCheck(
          { x: px, y: py, z: pz, rx: prx, ry: pry, rz: prz },
          exactMoveSpeed,
          100,
          100,
          -1,
          0,
          [0, 0, 0, 0, 0, 0],
          undefined,
          toolNum,
          userNum,
          stopRef,
        );
        if (moveResult.stopped) {
          log_touchSensing.info('touchSensing.move.stopped', '이동 중 정지됨');
          break;
        }
        if (!moveResult.success) {
          log_touchSensing.error('touchSensing.move.failed', `${point.name} 이동 실패`);
          failure = `${point.name} 티칭 위치 이동 실패 (로봇 에러 상태일 수 있음)`;
          break;
        }
      }
      let touchResult: PointTouchResult;
      if (isDryRun) {
        touchResult = await performDryRunForPoint(point, sequenceSettings, touchBottom, stopRef);
      } else {
        touchResult = await performRealTouchSensing(
          point,
          sequenceSettings,
          depthOffset,
          zOffset,
          touchBottom,
          stopRef,
        );
      }
      if (touchResult.stopped) {
        log_touchSensing.info('touchSensing.stopped', '터치 센싱 정지됨');
        break;
      }
      if (touchResult.error) {
        failure = touchResult.error;
        break;
      }
      const camOff = camOffsetOf(point.id);
      const result: TouchSensingResult = {
        pointId: point.id,
        dx: touchResult.dx + camOff[0],
        dy: touchResult.dy + camOff[1],
        dz: touchResult.dz + camOff[2],
      };
      touchResults.push(result);
      pendingUpdates.push(result);
    }
    if (failure) {
      totalTimer.end('touchSensing.failed', `${modeLabel} 실패`);
      log_touchSensing.error('touchSensing.failed', `${modeLabel} 중단`, {
        failure,
        measured: touchResults.length,
      });
      showAlert(
        `${failure}\n\n터치센싱을 중단했습니다. 이번 측정값은 저장하지 않았습니다.\n` +
          '로봇 에러가 표시되면 [에러 초기화] 후 토치 위치와 와이어를 확인하고 다시 실행하십시오.',
        { type: 'error', title: '터치 센싱 실패' },
      );
      return [];
    }
    if (onUpdatePoint) {
      for (const r of pendingUpdates) {
        onUpdatePoint(r.pointId, { dx: r.dx, dy: r.dy, dz: r.dz });
        log_touchSensing.info('touchSensing.updatePoint', `${r.pointId} 터치 오프셋 저장`, r);
      }
    }
    log_touchSensing.info('touchSensing.complete', `${modeLabel} 완료`, { results: touchResults, isDryRun });
    // 터치센싱 완료 후 홈 복귀 (정지 상태 아니고 home 저장돼 있을 때만)
    if (!stopRef.current && !options?.skipHomeReturn) {
      const homePoint = teachingPoints.find(
        pt => pt.id === 'home' && pt.isSaved && pt.joints && pt.joints.length > 0,
      );
      if (homePoint?.joints) {
        try {
          if (lastPoint?.tcp) {
            // [v1.1.249] 홈 복귀 전 후퇴를 용접 종료 후퇴(weldingExecution v1.1.217)와 같은
            // 순서로 한다: 토치축 -Z 100mm -> 실패하면 base +X(P9/P10 은 -Y)를 거리 줄여가며.
            // 종전에는 base +X HOME_RETRACT_OFFSET 한 번만 시도했다. P7(우측 상단)에서는 이게
            // 매번 code=38(특이 자세)로 거부됐고(2026-10-13 09:12/09:15/09:50 로그), 후퇴 없이
            // 터치 직후 자리(벽에서 약 10mm)에서 홈 MoveJ 가 나가 와이어가 모재를 스쳤다.
            // P7 의 토치축 -Z 100mm 는 용접 종료 때 매번 성공하는 동작이다.
            // [v1.1.251] 100mm -> 40mm. P7 은 우측 수직 맨 위(Z 약 553)에 토치가 비스듬히
            // 서 있어 토치축 100mm 후퇴가 위 약 65mm·바깥 약 75mm 가 되고, 작업 범위 위쪽 끝으로
            // 팔을 뻗으며 팔꿈치·손목이 크게 꺾였다(2026-10-14 현장). 터치 직후에는 벽에서 약
            // 10mm 떨어져 있고 와이어가 25mm 라 40mm 면 와이어가 판에서 빠진다.
            const TOUCH_HOME_TOOL_RETRACT_MM = 40;
            const { x: lx, y: ly, z: lz, rx: lrx, ry: lry, rz: lrz } = lastPoint.tcp;
            const lastPose = { x: lx, y: ly, z: lz, rx: lrx, ry: lry, rz: lrz };
            // [v1.1.394] P7 빠지기는 천천히(moveStopCheck P7_EXIT_SLOW). 종전 터치 이동 속도(80)·가속 100
            const p7Slow = lastPoint.id.toLowerCase() === 'p7';
            const retractTo = (flag: number, offset: number[]) =>
              moveToCartesianWithStopCheck(
                lastPose,
                p7Slow ? Math.min(sequenceSettings.touchSensingPointSpeed, P7_EXIT_SLOW.vel) : sequenceSettings.touchSensingPointSpeed,
                p7Slow ? P7_EXIT_SLOW.acc : 100,
                100,
                -1,
                flag,
                offset,
                undefined,
                lastPoint!.toolNum ?? 0,
                lastPoint!.userNum ?? 0,
                stopRef,
              );
            // [v1.1.253] 마지막이 수직 끝(P1/P7)이면 위로 올라가지 않고 아래로 빠져나온다.
            // weldingExecution.ts exitFromVerticalEnd 와 같은 경로(뒤로 20·가운데 20 -> 아래 150).
            // v1.1.254: '앞으로 150' 단계 삭제(드라이런 P7 code=38 거부).
            // v1.1.255: 아래로 150mm 삭제. 뒤로·가운데 직선 1회 후 홈(홈 MoveJ 가 처음부터 내려간다).
            // 막힌 U셀(수직재 위 가로 판)에서 토치축 후퇴가 판 쪽으로 올라가는 것을 피한다.
            const lastIdLower = lastPoint.id.toLowerCase();
            let retract: { success: boolean; stopped: boolean } = { success: false, stopped: false };
            if (lastIdLower === 'p1' || lastIdLower === 'p7') {
              const center = lastIdLower === 'p7' ? -1 : 1;
              // [v1.1.258] P7 은 뒤로 60mm, 거부 시 45 -> 30 (weldingExecution.ts VERTICAL_EXIT_BACK_MM_P7 과 같게).
              const back = lastIdLower === 'p7' ? 60 : 20;
              // [v1.1.278] 1.1.274 의 '아래로 150mm' 삭제(weldingExecution.ts 같은 이유). 1.1.273 과 같음.
              const exitSteps: { label: string; target: number[] }[] = [
                { label: '뒤로', target: [back, center * 20, 0] },
              ];
              // [v1.1.263] 빠져나오기 기준을 용접 끝(weldingExecution.ts exitFromVerticalEnd)과 같게
              // '교시 + 방금 잰 터치 보정'으로 한다. 종전에는 교시 위치 기준이라 출발점이 터치 보정만큼
              // (2026-10-19 P7 약 24mm) 달라, 같은 P7 자세에서 용접 끝 홈 직선은 되고 터치센싱 끝 홈 직선만
              // J1 지령속도 초과(1-23)·J1 충돌(4-1)로 멈춰 팔 접기로 넘어갔다(08:01/08:03/08:03).
              const lastTouch = touchResults.find(r => r.pointId === lastPoint!.id);
              // [v1.1.310] lastPoint 는 카메라 보정으로 옮긴 좌표라 저장 보정값에서 카메라 몫을 뺀다
              const lastCam = camOffsetOf(lastPoint.id);
              const touchBase = lastTouch
                ? [(lastTouch.dx ?? 0) - lastCam[0], (lastTouch.dy ?? 0) - lastCam[1], (lastTouch.dz ?? 0) - lastCam[2]]
                : [0, 0, 0];
              log_touchSensing.info(
                'touchSensing.homeReturn.exit.base',
                `${lastPoint.name} 빠져나오기 기준: 교시 + 터치 보정`,
                { touchBase: touchBase.map(n => Number(n.toFixed(2))), measured: !!lastTouch },
              );
              let reached = [0, 0, 0];
              let allOk = true;
              for (const step of exitSteps) {
                let ok = false;
                for (const ratio of [1, 0.75, 0.5]) {
                  const v = reached.map((p, k) => p + (step.target[k] - p) * ratio);
                  const r = await retractTo(1, [touchBase[0] + v[0], touchBase[1] + v[1], touchBase[2] + v[2], 0, 0, 0]);
                  if (r.stopped) {
                    retract = r;
                    break;
                  }
                  if (r.success) {
                    reached = v;
                    ok = true;
                    log_touchSensing.info(
                      'touchSensing.homeReturn.exit',
                      `${lastPoint.name} 빠져나오기 ${step.label}${ratio < 1 ? ` (${Math.round(ratio * 100)}% 거리)` : ''}`,
                    );
                    break;
                  }
                  log_touchSensing.warn(
                    'touchSensing.homeReturn.exit.retry',
                    `${lastPoint.name} 빠져나오기 ${step.label} 실패${ratio > 0.5 ? ' - 더 짧게 재시도' : ''}`,
                  );
                }
                if (retract.stopped) break;
                if (!ok) {
                  allOk = false;
                  log_touchSensing.warn(
                    'touchSensing.homeReturn.exit.none',
                    `${lastPoint.name} 빠져나오기 중단 - 남은 단계를 건너뛰고 홈으로 간다`,
                  );
                  break;
                }
              }
              if (!retract.stopped) retract = { success: allOk, stopped: false };
            } else {
            log_touchSensing.info(
              'touchSensing.homeReturn.retract',
              `${lastPoint.name} 토치축 -Z ${TOUCH_HOME_TOOL_RETRACT_MM}mm 후퇴`,
            );
            retract = await retractTo(2, [0, 0, -TOUCH_HOME_TOOL_RETRACT_MM, 0, 0, 0]);
            }
            if (!retract.success && !retract.stopped && !(lastIdLower === 'p1' || lastIdLower === 'p7')) {
              const viaY = NEAR_UCELL_CORNER.includes(lastPoint.id.toLowerCase());
              for (const ratio of [1, 0.7, 0.45, 0.25]) {
                const dist = Math.max(15, Math.round(HOME_RETRACT_OFFSET * ratio));
                log_touchSensing.warn(
                  'touchSensing.homeReturn.retract.fallback',
                  `${lastPoint.name} 토치축 후퇴 실패 - ${viaY ? '-Y' : '+X'} ${dist}mm 로 재시도`,
                );
                retract = await retractTo(1, getApproachOffsetPos(lastPoint.id, dist));
                if (retract.success || retract.stopped) break;
              }
            }
            if (!retract.success && !retract.stopped) {
              log_touchSensing.warn(
                'touchSensing.homeReturn.retract.none',
                `${lastPoint.name} 후퇴 실패 - 그 자리에서 홈으로 간다. 와이어가 모재에 닿을 수 있다`,
              );
            }
          }
          log_touchSensing.info('touchSensing.homeReturn', 'Home으로 복귀');
          const lastIdForHome = (lastPoint?.id ?? '').toLowerCase();
          if (lastIdForHome === 'p7') {
            // [v1.1.279] P7 은 P8 높이까지 내려간 뒤 홈. moveStopCheck.ts moveHomeFromP7ViaP8 참고.
            const p8 = teachingPoints.find(pt => pt.id.toLowerCase() === 'p8' && pt.isSaved && pt.tcp);
            await moveHomeFromP7ViaP8(lastPoint?.tcp, p8 ? shiftPoint(p8) : p8, homePoint, stopRef, VERTICAL_END_HOME_LIN);
          } else if (lastIdForHome === 'p1') {
            // [v1.1.261] 수직 끝에서는 직선 -> (거부 시) 팔 접기 -> 회전. moveStopCheck.ts 참고.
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
        } catch (e) {
          log_touchSensing.warn('touchSensing.homeReturn.failed', 'Home 복귀 실패', { error: String(e) });
        }
      }
    }
    const elapsedMs = totalTimer.end('touchSensing.complete', `${modeLabel} 완료`);
    const elapsedText = `소요 시간: ${(elapsedMs / 1000).toFixed(1)}초${camera.note ? `\n${camera.note}` : ''}`;
    if (!suppressAlerts) {
      if (isDryRun) {
        showAlert(`${touchResults.length}개 포인트 터치 테스트 완료\n${elapsedText}`, {
          type: 'success',
          title: '터치 테스트 완료',
        });
      } else {
        const summary = touchResults
          .map(r => {
            const pt = savedPoints.find(p => p.id === r.pointId);
            const showZ = pt?.touchBottom ?? (r.pointId === 'p1' || touchBottom);
            return `${r.pointId.toUpperCase()}: dx=${r.dx.toFixed(1)}, dy=${r.dy.toFixed(1)}${showZ ? `, dz=${r.dz.toFixed(1)}` : ''}`;
          })
          .join('\n');
        showAlert(`${summary}\n\n${elapsedText}`, { type: 'success', title: '터치 센싱 완료' });
      }
    }
    return touchResults;
  } catch (error) {
    log_touchSensing.error('touchSensing.error', '터치 센싱 오류', { error: String(error) });
    showAlert('터치 센싱 중 오류가 발생했습니다: ' + String(error), {
      type: 'error',
      title: '터치 센싱 오류',
    });
    return touchResults;
  }
}
