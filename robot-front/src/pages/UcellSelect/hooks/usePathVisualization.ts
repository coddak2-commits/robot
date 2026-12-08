import { useRef, useMemo } from 'react';
import { RobotPosition } from '../components/unifiedCanvas/types';
import { CenterlinePoint } from './useSchematicCalculations';

export interface PathPoint_usePathVisualization {
  x: number;
  y: number;
  z: number;
  isWelding: boolean;
  timestamp: number;
}
export interface CurrentPosition_usePathVisualization {
  x: number;
  y: number;
  z: number;
  isWelding: boolean;
}
export interface UsePathVisualizationProps {
  isTracking: boolean;
  trackingPathHistory: PathPoint_usePathVisualization[];
  trackingCurrentPosition: CurrentPosition_usePathVisualization | null;
  wsPathHistory: PathPoint_usePathVisualization[];
  wsRobotState: {
    tcp_position?: number[];
    is_welding?: boolean;
  } | null;
  fiveMMPoints: CenterlinePoint[];
}
export interface UsePathVisualizationReturn {
  robotPathHistory: RobotPosition[];
  currentRobotPosition: RobotPosition | undefined;
}
// [v1.1.354] 실제 TCP 를 도식(캔버스) 위치로 바꾸는 방식을 바꿨다 (사용자 요청 2026-12-08).
// 예전: 실행 전체의 첫 위치 -> 마지막 위치를 직선 하나로 보고 비율로 옮겨 그려서, 파트가 여러 개면 어긋났다.
//   (게다가 코어가 용접 이동 중에는 위치를 새로 못 읽어 구간 끝에서만 점프했다. 1.1.354 코어에서 같이 고침)
// 지금: 티칭 포인트로 만든 5mm 중심선(파트별, tcp+도식 좌표)에서 3차원으로 가장 가까운 구간에 투영해
//   그 구간의 도식 위치를 비율로 보간한다. 수직(Z 이동)도 그대로 위아래로 움직인다.
//   중심선에서 OFF_PATH_MM 보다 멀면(홈·전환 이동 중) 표시하지 않는다. 위빙 흔들림은 그리지 않는다.
const OFF_PATH_MM = 60;
interface Projected { x: number; y: number; dist: number }
function projectToCenterline(px: number, py: number, pz: number, pts: CenterlinePoint[]): Projected | null {
  let best: Projected | null = null;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    let t = 0;
    let bx = a.tcp.x, by = a.tcp.y, bz = a.tcp.z;
    let sx = a.schematic.x, sy = a.schematic.y;
    if (b && b.partIndex === a.partIndex) {
      const abx = b.tcp.x - a.tcp.x, aby = b.tcp.y - a.tcp.y, abz = b.tcp.z - a.tcp.z;
      const len2 = abx * abx + aby * aby + abz * abz;
      if (len2 > 1e-6) {
        t = ((px - a.tcp.x) * abx + (py - a.tcp.y) * aby + (pz - a.tcp.z) * abz) / len2;
        t = Math.max(0, Math.min(1, t));
      }
      bx = a.tcp.x + t * abx; by = a.tcp.y + t * aby; bz = a.tcp.z + t * abz;
      sx = a.schematic.x + t * (b.schematic.x - a.schematic.x);
      sy = a.schematic.y + t * (b.schematic.y - a.schematic.y);
    }
    const d = Math.sqrt((px - bx) ** 2 + (py - by) ** 2 + (pz - bz) ** 2);
    if (!best || d < best.dist) best = { x: sx, y: sy, dist: d };
  }
  return best;
}
export function usePathVisualization({
  isTracking,
  trackingPathHistory,
  trackingCurrentPosition,
  wsPathHistory,
  wsRobotState,
  fiveMMPoints,
}: UsePathVisualizationProps): UsePathVisualizationReturn {
  // 늘어나기만 하는 경로 기록은 새로 들어온 점만 변환한다(펜던트 부담 줄이기).
  const cacheRef = useRef<{ src: PathPoint_usePathVisualization[]; pts: CenterlinePoint[]; firstTs: number; count: number; out: RobotPosition[] } | null>(null);
  const robotPathHistory = useMemo<RobotPosition[]>(() => {
    const pathData = (isTracking || trackingPathHistory.length > 0) ? trackingPathHistory : wsPathHistory;
    if (pathData.length === 0 || fiveMMPoints.length === 0) {
      cacheRef.current = null;
      return [];
    }
    const c = cacheRef.current;
    const reuse = !!c && c.pts === fiveMMPoints && c.firstTs === pathData[0].timestamp && pathData.length >= c.count;
    const out: RobotPosition[] = reuse && c ? [...c.out] : [];
    for (let i = reuse && c ? c.count : 0; i < pathData.length; i++) {
      const p = pathData[i];
      const pr = projectToCenterline(p.x, p.y, p.z, fiveMMPoints);
      if (pr && pr.dist <= OFF_PATH_MM) {
        out.push({ x: pr.x, y: pr.y, z: 0, isWelding: p.isWelding ?? true, timestamp: p.timestamp });
      }
    }
    cacheRef.current = { src: pathData, pts: fiveMMPoints, firstTs: pathData[0].timestamp, count: pathData.length, out };
    return out;
  }, [isTracking, trackingPathHistory, wsPathHistory, fiveMMPoints]);
  const currentRobotPosition = useMemo<RobotPosition | undefined>(() => {
    let tcpPos: { x: number; y: number; z: number; isWelding: boolean } | null = null;
    if (isTracking && trackingCurrentPosition) {
      tcpPos = {
        x: trackingCurrentPosition.x,
        y: trackingCurrentPosition.y,
        z: trackingCurrentPosition.z,
        isWelding: trackingCurrentPosition.isWelding,
      };
    } else if (wsRobotState?.tcp_position && wsRobotState.tcp_position.length >= 3) {
      tcpPos = {
        x: wsRobotState.tcp_position[0],
        y: wsRobotState.tcp_position[1],
        z: wsRobotState.tcp_position[2],
        isWelding: wsRobotState.is_welding ?? false,
      };
    }
    if (!tcpPos || fiveMMPoints.length === 0) return undefined;
    const pr = projectToCenterline(tcpPos.x, tcpPos.y, tcpPos.z, fiveMMPoints);
    if (!pr || pr.dist > OFF_PATH_MM) return undefined;
    return { x: pr.x, y: pr.y, z: 0, isWelding: tcpPos.isWelding, tcp: { x: tcpPos.x, y: tcpPos.y, z: tcpPos.z } };
  }, [isTracking, trackingCurrentPosition, wsRobotState, fiveMMPoints]);
  return {
    robotPathHistory,
    currentRobotPosition,
  };
}
