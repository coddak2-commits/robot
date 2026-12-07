import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity, AlertTriangle, CheckCircle, Cpu, Target, Wrench, XCircle,
} from 'lucide-react';
import { PageLayout, LoadingScreen } from '../../components/common/index';
import { getRobotError, getRealtimeRobotStatus, RealtimeRobotStatus, getWeldingWorkSummary, WeldingWorkSummary, formatWorkTime } from '../../lib/robotApi/index';
import { deviationApi, dashboardApi, DashboardStatsResponse } from '../../lib/gapApi';
import { getStatusColor, getStatusText, getStatusBg } from '../../utils';
// [v1.1.295] 작업내역(용접부 선택 화면에서)과 촬영 기록 USB 내보내기(펜던트 화면에서)를 대시보드로 옮김
import { OperationHistoryPanel } from '../UcellSelect/components/OperationHistoryPanel';
import { CameraExportButton } from '../UcellSelect/components/CameraExportButton';
import { SystemCheckCard } from './SystemCheckCard';
import { getAlarmGuide } from '../../lib/robotAlarmGuide';

type RealAlert = { id: string; type: 'error' | 'warning' | 'info'; message: string; timestamp: string };
type RobotStatus = 'idle' | 'running' | 'error' | 'maintenance';

const fetchRealAlerts = async (): Promise<RealAlert[]> => {
  const alerts: RealAlert[] = [];
  try {
    const err = await getRobotError();
    if (err?.has_error) {
      alerts.push({
        id: `robot-err-${err.main_code}-${err.sub_code}`,
        type: 'error',
        message: `로봇 오류 ${err.main_code}-${err.sub_code}: ${getAlarmGuide(err.main_code, err.sub_code).name} — 조치: ${getAlarmGuide(err.main_code, err.sub_code).action}`,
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

const deriveRobotStatus = (r: RealtimeRobotStatus | null): RobotStatus => {
  if (!r?.connected) return 'idle';
  if (r.error_code && r.error_code !== 0) return 'error';
  if (r.robot_state && r.robot_state > 1) return 'running';
  return 'idle';
};

const Dashboard: React.FC = () => {
  const navigate = useNavigate();
  const [stats, setStats] = useState<DashboardStatsResponse | null>(null);
  // [v1.1.293] 위쪽 요약은 이 기기의 실제 용접 기록(welding_logs)에서. stats(robot-back welding_jobs)는
  // 기록하는 곳이 없어 늘 0이었다. stats 는 24h 편차 건수에만 남긴다.
  const [work, setWork] = useState<WeldingWorkSummary | null>(null);
  const [robot, setRobot] = useState<RealtimeRobotStatus | null>(null);
  const [realAlerts, setRealAlerts] = useState<RealAlert[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const load = async () => {
      try {
        const [s, r, a, w] = await Promise.all([
          dashboardApi.stats().catch(() => null),
          getRealtimeRobotStatus().catch(() => null),
          fetchRealAlerts(),
          getWeldingWorkSummary(),
        ]);
        setStats(s);
        setWork(w);
        setRobot(r);
        setRealAlerts(a);
      } catch (e) {
        console.error('Dashboard fetch error:', e);
      } finally {
        setLoading(false);
      }
    };
    load();
    const i = setInterval(load, 5000);
    return () => clearInterval(i);
  }, []);

  if (loading) return <LoadingScreen text="시스템 로딩 중..." />;

  const robotStatus = deriveRobotStatus(robot);
  const todayNotDone = work ? work.today_count - work.today_success : 0;

  return (
    <PageLayout>
      {/* 상단 요약 */}
      <style>{`@media (max-width: 1279px), (max-height: 719px) { .db-sum.db-sum { gap: 8px; margin-bottom: 12px; } .db-gap.db-gap { gap: 12px; } .db-gap.mt-6 { margin-top: 12px; } .db-stat.db-stat { padding: 6px 10px; border-radius: 10px; } .db-stat svg { width: 18px; height: 18px; } .db-stat .text-2xl { font-size: 16px; line-height: 20px; } .db-stat .text-sm { font-size: 12px; line-height: 15px; } .db-stat .mb-2 { margin-bottom: 0; } .db-card.db-card { padding: 14px; border-radius: 12px; } .db-card h2 { font-size: 16px; margin-bottom: 8px; } .db-card h2 svg { width: 18px; height: 18px; } .db-card .mb-6 { margin-bottom: 10px; } .db-card .p-4 { padding: 10px; } .db-card .w-12 { width: 36px; height: 36px; } .db-card .w-16 { width: 40px; height: 40px; margin-bottom: 8px; } .db-card .py-8 { padding: 4px 0; } .db-card button { min-height: 40px; padding-top: 6px; padding-bottom: 6px; } .db-card .py-2 { padding-top: 4px; padding-bottom: 4px; } .db-warn.db-warn { margin-top: 8px; padding: 6px; } .db-quick.db-quick { grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; } .db-quick button { flex-direction: column; gap: 4px; padding: 6px 2px; } .db-quick .w-12 { width: 32px; height: 32px; } .db-quick span { font-size: 13px; white-space: nowrap; } }`}</style>
      <div className="db-sum grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
        <div className={`db-stat rounded-2xl p-4 border-2 ${getStatusBg(robotStatus)} backdrop-blur-sm`}>
          <div className="flex items-center justify-between mb-2">
            <Cpu className={`w-8 h-8 ${getStatusColor(robotStatus)}`} />
            <div className={`w-3 h-3 rounded-full animate-pulse ${robotStatus === 'running' ? 'bg-green-400' : robotStatus === 'error' ? 'bg-red-400' : 'bg-cyan-400'}`}></div>
          </div>
          <div className="text-2xl font-bold text-white">{getStatusText(robotStatus)}</div>
          <div className="text-gray-400 text-sm">로봇 상태</div>
        </div>

        <div className="db-stat rounded-2xl p-4 border-2 border-green-500/30 bg-green-500/10 backdrop-blur-sm">
          <div className="flex items-center justify-between mb-2">
            <CheckCircle className="w-8 h-8 text-green-400" />
          </div>
          <div className="text-2xl font-bold text-white">
            {work?.today_success ?? 0}/{work?.today_count ?? 0}
          </div>
          <div className="text-gray-400 text-sm">오늘 완료/전체</div>
        </div>

        <div className={`db-stat rounded-2xl p-4 border-2 ${todayNotDone > 0 ? 'border-red-500/30 bg-red-500/10' : 'border-emerald-500/30 bg-emerald-500/10'} backdrop-blur-sm`}>
          <div className="flex items-center justify-between mb-2">
            <Target className={`w-8 h-8 ${todayNotDone > 0 ? 'text-red-400' : 'text-emerald-400'}`} />
          </div>
          <div className="text-2xl font-bold text-white">{todayNotDone}건</div>
          <div className="text-gray-400 text-sm">오늘 중단·실패</div>
        </div>

        <div className="db-stat rounded-2xl p-4 border-2 border-cyan-500/30 bg-cyan-500/10 backdrop-blur-sm">
          <div className="flex items-center justify-between mb-2">
            <Activity className="w-8 h-8 text-cyan-400" />
          </div>
          <div className="text-2xl font-bold text-white">{work?.total_count ?? 0}</div>
          <div className="text-gray-400 text-sm">누적 용접 작업</div>
          {work && <div className="text-gray-500 text-xs">{formatWorkTime(work.total_sec)}</div>}
        </div>
      </div>

      <div className="db-gap grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* 로봇 실시간 */}
        <div className="lg:col-span-3 db-card bg-gray-800/60 backdrop-blur-sm rounded-2xl p-6 border border-gray-700/50">
          <div className="flex items-center justify-between mb-6">
            <h2 className="text-xl font-semibold text-white flex items-center gap-2">
              <Cpu className="w-6 h-6 text-cyan-400" />
              로봇 실시간
            </h2>
            <span className={`px-4 py-2 rounded-full text-sm font-medium ${getStatusBg(robotStatus)} ${getStatusColor(robotStatus)}`}>
              {getStatusText(robotStatus)}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="bg-gray-900/60 rounded-xl p-4 border border-gray-700/50">
              <div className="text-gray-400 text-sm mb-3 font-medium">조인트 각도 (°)</div>
              <div className="grid grid-cols-3 gap-2">
                {(robot?.joints ?? [0, 0, 0, 0, 0, 0]).map((v, i) => (
                  <div key={i} className="text-center p-2 bg-gray-800/50 rounded-lg">
                    <div className="text-gray-500 text-xs font-medium">J{i + 1}</div>
                    <div className="text-cyan-400 font-mono text-sm">{v.toFixed(1)}</div>
                  </div>
                ))}
              </div>
            </div>

            <div className="bg-gray-900/60 rounded-xl p-4 border border-gray-700/50">
              <div className="text-gray-400 text-sm mb-3 font-medium">TCP 위치 (mm / °)</div>
              <div className="grid grid-cols-3 gap-2">
                {(robot?.tcp ?? [0, 0, 0, 0, 0, 0]).map((v, i) => {
                  const labels = ['X', 'Y', 'Z', 'RX', 'RY', 'RZ'];
                  return (
                    <div key={i} className="text-center p-2 bg-gray-800/50 rounded-lg">
                      <div className="text-gray-500 text-xs font-medium">{labels[i]}</div>
                      <div className="text-cyan-400 font-mono text-sm">{v.toFixed(1)}</div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {!robot?.connected && (
            <div className="db-warn mt-4 p-3 rounded-xl bg-yellow-500/10 border border-yellow-500/30 text-yellow-300 text-sm text-center">
              로봇 미연결 — Robot Core 서버 상태를 확인하세요
            </div>
          )}
        </div>
      </div>

      {/* 알림 + 빠른 이동 */}
      <div className="db-gap grid grid-cols-1 lg:grid-cols-2 gap-6 mt-6">
        <div className="db-card bg-gray-800/60 backdrop-blur-sm rounded-2xl p-6 border border-gray-700/50">
          <h2 className="text-xl font-semibold text-white mb-4 flex items-center gap-2">
            <AlertTriangle className="w-6 h-6 text-yellow-400" />
            시스템 알림
            {stats && stats.recentDeviations24h > 0 && (
              <span className="text-xs text-gray-400 font-normal ml-2">
                (24h 편차 {stats.recentDeviations24h}건)
              </span>
            )}
          </h2>
          <div className="space-y-3 max-h-[250px] overflow-y-auto">
            {realAlerts.length === 0 && (
              <div className="p-4 rounded-xl bg-gray-700/20 border border-gray-600/30 text-gray-400 text-sm text-center">
                현재 알림 없음
              </div>
            )}
            {realAlerts.map(alert => (
              <div
                key={alert.id}
                className={`p-4 rounded-xl flex items-start gap-3 ${
                  alert.type === 'error'
                    ? 'bg-red-500/10 border border-red-500/30'
                    : alert.type === 'warning'
                      ? 'bg-yellow-500/10 border border-yellow-500/30'
                      : 'bg-blue-500/10 border border-blue-500/30'
                }`}
              >
                {alert.type === 'error' && <XCircle className="w-5 h-5 text-red-400 flex-shrink-0" />}
                {alert.type === 'warning' && <AlertTriangle className="w-5 h-5 text-yellow-400 flex-shrink-0" />}
                {alert.type === 'info' && <Activity className="w-5 h-5 text-blue-400 flex-shrink-0" />}
                <div className="flex-1">
                  <div className="text-white text-sm">{alert.message}</div>
                  <div className="text-gray-500 text-xs mt-1">
                    {new Date(alert.timestamp).toLocaleString('ko-KR', {
                      year: '2-digit', month: '2-digit', day: '2-digit',
                      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
                    })}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="db-card bg-gray-800/60 backdrop-blur-sm rounded-2xl p-6 border border-gray-700/50">
          <h2 className="text-xl font-semibold text-white mb-4">빠른 이동</h2>
          <div className="db-quick grid grid-cols-2 gap-3">
            <button onClick={() => navigate('/pendant')}
              className="p-4 bg-gray-900/60 hover:bg-gray-700/60 rounded-xl border border-gray-700/50 transition touch-manipulation flex items-center gap-3">
              <div className="w-12 h-12 bg-gradient-to-br from-cyan-500 to-blue-600 rounded-xl flex items-center justify-center">
                <Target className="w-6 h-6 text-white" />
              </div>
              <span className="text-white font-medium">Pendant</span>
            </button>
            <button onClick={() => navigate('/cell-selection')}
              className="p-4 bg-gray-900/60 hover:bg-gray-700/60 rounded-xl border border-gray-700/50 transition touch-manipulation flex items-center gap-3">
              <div className="w-12 h-12 bg-gradient-to-br from-orange-500 to-red-600 rounded-xl flex items-center justify-center">
                <Cpu className="w-6 h-6 text-white" />
              </div>
              <span className="text-white font-medium">티칭</span>
            </button>
            <button onClick={() => navigate('/jobs')}
              className="p-4 bg-gray-900/60 hover:bg-gray-700/60 rounded-xl border border-gray-700/50 transition touch-manipulation flex items-center gap-3">
              <div className="w-12 h-12 bg-gradient-to-br from-purple-500 to-pink-600 rounded-xl flex items-center justify-center">
                <Activity className="w-6 h-6 text-white" />
              </div>
              <span className="text-white font-medium">작업 관리</span>
            </button>
            <button onClick={() => navigate('/settings')}
              className="p-4 bg-gray-900/60 hover:bg-gray-700/60 rounded-xl border border-gray-700/50 transition touch-manipulation flex items-center gap-3">
              <div className="w-12 h-12 bg-gradient-to-br from-gray-500 to-slate-600 rounded-xl flex items-center justify-center">
                <Wrench className="w-6 h-6 text-white" />
              </div>
              <span className="text-white font-medium">시스템 설정</span>
            </button>
          </div>
        </div>
      </div>

      {/* [v1.1.298] 시스템 점검 */}
      <div className="db-gap mt-6">
        <SystemCheckCard />
      </div>

      {/* [v1.1.295] 작업 내역 + 촬영 기록 USB 내보내기(펜던트에서 robot_camera 가 돌 때만 보임) */}
      <div className="db-gap mt-6">
        <div className="flex justify-end mb-2">
          <CameraExportButton disabled={robotStatus === 'running'} />
        </div>
        <div className="db-hist h-[600px]">
          <OperationHistoryPanel />
        </div>
      </div>
    </PageLayout>
  );
};
export default Dashboard;
