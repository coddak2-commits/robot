import React, { useEffect, useState } from 'react';
import { Users, Sliders, Shield, Save, Clock, Cpu, Wifi, Download, Database } from 'lucide-react';
import { PageLayout, LoadingScreen } from '../../components/common/index';
import { useSystemSettingsData } from './hooks/useSystemSettingsData';
import { useLang } from '../../contexts';
import { StatusCard_StatusCard as StatusCard, UserManagementTab_UserManagementTab as UserManagementTab, UserModal_UserModal as UserModal, RobotSettingsTab_RobotSettingsTab as RobotSettingsTab, WeldingDefaultsTab_WeldingDefaultsTab as WeldingDefaultsTab, SystemEnvTab_SystemEnvTab as SystemEnvTab, UpdateTab_UpdateTab as UpdateTab } from './components';
import { SystemConfig, getWeldingWorkSummary, WeldingWorkSummary, formatWorkTime } from '../../lib';
import { VersionInfo, UpdateCheckResponse, UpdateStatus, SystemInfo, RobotSettingsData, RobotErrorData, RobotErrorEvent, UserData } from '../../lib';
const SystemSettings: React.FC = () => {
  const {
    activeTab,
    setActiveTab,
    users,
    config,
    setConfig,
    loading,
    saving,
    userModalOpen,
    setUserModalOpen,
    editingUser,
    userForm,
    setUserForm,
    debugMode,
    versionInfo,
    systemInfo,
    robotCoordSettings,
    setRobotCoordSettings,
    robotSettingsLoad,
    fetchRobotCoordSettings,
    weldingConfigLoad,
    fetchTouchSensingSettings,
    robotError,
    loadingError,
    resettingError,
    robotConnected,
    touchSensingSettings,
    setTouchSensingSettings,
    handleDebugToggle,
    handleResetError,
    openUserModal,
    handleSaveUser,
    handleDeleteUser,
    handleLogout,
    handleSaveConfig,
    fetchRobotError,
  } = useSystemSettingsData();
  // [v1.1.292] '가동 시간'(코어 켜진 뒤 시간, 재시작하면 0) 대신 실제 용접 누적 작업 시간
  const [workSummary, setWorkSummary] = useState<WeldingWorkSummary | null>(null);
  useEffect(() => {
    getWeldingWorkSummary().then(setWorkSummary);
  }, []);
  const { t } = useLang();
  const tabs = [
    { id: 'users' as TabType, label: t('tabUsers'), icon: Users },
    { id: 'robot' as TabType, label: t('tabRobot'), icon: Cpu },
    { id: 'welding' as TabType, label: t('tabWelding'), icon: Sliders },
    { id: 'system' as TabType, label: t('tabSystem'), icon: Shield },
    { id: 'update' as TabType, label: t('tabUpdate'), icon: Download },
  ];
  if (loading) {
    return <LoadingScreen text="로딩 중..." />;
  }
  return (
    <PageLayout>
      <style>{`@media (max-width: 1279px), (max-height: 719px) { .st-stat.st-stat { gap: 8px; margin-bottom: 10px; } .st-stat > div { padding: 8px 10px; border-radius: 12px; } .st-stat .w-12 { width: 32px; height: 32px; } .st-stat svg { width: 16px; height: 16px; } .st-stat .text-lg { font-size: 18px; line-height: 22px; } .st-stat .text-sm { font-size: 12.5px; line-height: 16px; } .st-tabs.st-tabs { margin-bottom: 10px; } .st-tabs button { padding: 2px 8px; min-height: 36px; font-size: 14px; white-space: nowrap; } .st-tabs button svg { width: 16px; height: 16px; } .st-panel .p-6 { padding: 14px; } .st-panel .p-5 { padding: 10px; } .st-panel .mb-6 { margin-bottom: 10px; } .st-panel h2 { font-size: 16px; } .st-panel button { min-height: 36px; padding-top: 2px; padding-bottom: 2px; } .st-panel input, .st-panel select { min-height: 36px; padding-top: 2px; padding-bottom: 2px; font-size: 14px; } .st-panel .space-y-4 > * + * { margin-top: 8px; } }`}</style>
      <div className="st-stat grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
        <StatusCard
          icon={<Wifi className={`w-6 h-6 ${robotConnected ? 'text-green-400' : 'text-red-400'}`} />}
          bgColor={robotConnected ? 'bg-green-500/20' : 'bg-red-500/20'}
          value={robotConnected === null ? '확인중...' : robotConnected ? '연결됨' : '연결 안됨'}
          valueColor={robotConnected ? 'text-green-400' : 'text-red-400'}
          label="로봇 상태"
        />
        <StatusCard
          icon={<Users className="w-6 h-6 text-blue-400" />}
          bgColor="bg-blue-500/20"
          value={String(users.length)}
          label="등록 사용자"
        />
        <StatusCard
          icon={<Database className="w-6 h-6 text-cyan-400" />}
          bgColor="bg-cyan-500/20"
          value={`v${versionInfo?.version || '---'}`}
          label="시스템 버전"
        />
        <StatusCard
          icon={<Clock className="w-6 h-6 text-yellow-400" />}
          bgColor="bg-yellow-500/20"
          value={workSummary ? formatWorkTime(workSummary.total_sec) : '---'}
          label="누적 작업 시간"
          sub={workSummary ? `이번 달 ${formatWorkTime(workSummary.month_sec)} · ${workSummary.month_count}회` : undefined}
        />
      </div>
      {}
      <div className="st-tabs flex gap-2 mb-6">
        <div className="grid grid-cols-2 md:grid-cols-5 gap-2 flex-1">
          {tabs.map(tab => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`py-4 rounded-xl font-medium transition touch-manipulation flex items-center justify-center gap-2 ${
                activeTab === tab.id
                  ? 'bg-gradient-to-r from-cyan-600 to-blue-600 text-white shadow-lg shadow-cyan-500/20'
                  : 'bg-gray-800/60 text-gray-300 hover:bg-gray-700/60 border border-gray-700/50'
              }`}
            >
              <tab.icon className="w-5 h-5" />
              <span className="hidden md:inline">{tab.label}</span>
            </button>
          ))}
        </div>
        <button
          onClick={handleSaveConfig}
          disabled={
            saving ||
            (activeTab === 'robot' && robotSettingsLoad !== 'ok') ||
            (activeTab === 'welding' && weldingConfigLoad !== 'ok')
          }
          className="px-5 py-4 bg-gradient-to-r from-cyan-600 to-blue-600 hover:from-cyan-500 hover:to-blue-500 disabled:opacity-50 rounded-xl text-white transition touch-manipulation flex items-center gap-2 font-medium"
        >
          <Save className="w-5 h-5" />
          <span className="hidden md:inline">{saving ? t('saving') : t('saveSettings')}</span>
        </button>
      </div>
      {}
      <div className="st-panel bg-gray-800/60 backdrop-blur-sm rounded-2xl border border-gray-700/50">
        {activeTab === 'users' && (
          <UserManagementTab
            users={users}
            onOpenUserModal={openUserModal}
            onDeleteUser={handleDeleteUser}
            onLogout={handleLogout}
          />
        )}
        {activeTab === 'robot' && config && (
          <RobotSettingsTab
            robotCoordSettings={robotCoordSettings}
            setRobotCoordSettings={setRobotCoordSettings}
            robotSettingsLoad={robotSettingsLoad}
            onReloadRobotSettings={fetchRobotCoordSettings}
            robotError={robotError}
            loadingError={loadingError}
            resettingError={resettingError}
            onFetchRobotError={fetchRobotError}
            onResetError={handleResetError}
          />
        )}
        {activeTab === 'welding' && (
          <WeldingDefaultsTab
            touchSensingSettings={touchSensingSettings}
            setTouchSensingSettings={setTouchSensingSettings}
            weldingConfigLoad={weldingConfigLoad}
            onReloadWeldingConfig={fetchTouchSensingSettings}
          />
        )}
        {activeTab === 'system' && config && (
          <SystemEnvTab
            config={config}
            setConfig={setConfig}
            debugMode={debugMode}
            onDebugToggle={handleDebugToggle}
          />
        )}
        {activeTab === 'update' && (
          <UpdateTab
            versionInfo={versionInfo}
            systemInfo={systemInfo}
          />
        )}
      </div>
      {}
      {userModalOpen && (
        <UserModal
          editingUser={editingUser}
          userForm={userForm}
          onFormChange={setUserForm}
          onSave={handleSaveUser}
          onClose={() => setUserModalOpen(false)}
        />
      )}
    </PageLayout>
  );
};
export const SystemSettings_SystemSettings = SystemSettings;
export type TabType = 'users' | 'robot' | 'welding' | 'system' | 'update';
export interface TouchSensingSettings {
  touch_sensing_enabled: boolean;
  touch_distance: number;
  touch_approach_angle: number;
  touch_sensing_velocity: number;
  touch_sensing_acceleration: number;
  touch_sensing_step_size: number;
  touch_sensing_retract_distance: number;
  touch_sensing_approach_offset: number;
  touch_sensing_move_distance: number;
  touch_sensing_point_speed: number;
  touch_sensing_search_speed: number;
  p1_touch_center: boolean;
  p1_touch_left: boolean;
  p1_touch_right: boolean;
  p1_touch_bottom: boolean;
  p2_touch_center: boolean;
  p2_touch_left: boolean;
  p2_touch_right: boolean;
  p3_touch_center: boolean;
  p3_touch_left: boolean;
  p3_touch_right: boolean;
  p3_touch_bottom: boolean;
  p4_touch_center: boolean;
  p4_touch_top: boolean;
  p4_touch_bottom: boolean;
  p4_touch_side: boolean;
  p5_touch_center: boolean;
  p5_touch_top: boolean;
  p5_touch_bottom: boolean;
  p5_touch_side: boolean;
  p6_touch_center: boolean;
  p6_touch_top: boolean;
  p6_touch_bottom: boolean;
  p7_touch_center: boolean;
  p7_touch_left: boolean;
  p7_touch_right: boolean;
  p8_touch_center: boolean;
  p8_touch_left: boolean;
  p8_touch_right: boolean;
  p9_touch_center: boolean;
  p9_touch_left: boolean;
  p9_touch_right: boolean;
  p9_touch_bottom: boolean;
  p10_touch_center: boolean;
  p10_touch_top: boolean;
  p10_touch_bottom: boolean;
  p10_touch_side: boolean;
  p11_touch_center: boolean;
  p11_touch_top: boolean;
  p11_touch_bottom: boolean;
  p11_touch_side: boolean;
  p12_touch_center: boolean;
  p12_touch_top: boolean;
  p12_touch_bottom: boolean;
  spline_move_enabled: boolean;
  spline_type: number;
  spline_average_time: number;
  arc_tracking_enabled: boolean;
  arc_tracking_left_right: boolean;
  arc_tracking_up_down: boolean;
  arc_tracking_klr: number;
  arc_tracking_kud: number;
  arc_tracking_step_max_lr: number;
  arc_tracking_step_max_ud: number;
  arc_tracking_sum_max_lr: number;
  arc_tracking_sum_max_ud: number;
  arc_tracking_delay_time: number;
  arc_tracking_t_start_lr: number;
  arc_tracking_t_start_ud: number;
  arc_tracking_axis_select: number;
  arc_tracking_reference_type: number;
  arc_tracking_reference_current: number;
  arc_tracking_refer_sample_start_ud: number;
  arc_tracking_refer_sample_count_ud: number;
}
export interface UserFormData {
  username: string;
  password: string;
  name: string;
  email: string;
  role: 'admin' | 'operator' | 'viewer';
  active: boolean;
}
export type {
  SystemConfig,
  VersionInfo,
  UpdateCheckResponse,
  UpdateStatus,
  SystemInfo,
  RobotSettingsData,
  RobotErrorData,
  RobotErrorEvent,
  UserData,
};
