import React from 'react';
import { Sliders, ChevronRight, AlertCircle, RefreshCw } from 'lucide-react';
import type { TouchSensingSettings } from '..';
import { useNavigate } from 'react-router-dom';
import { ArcTrackingSection } from './ArcTrackingSection';
import { TouchSensingSection } from './TouchSensingSection';
import { SplineMoveSection } from './SplineMoveSection';

interface WeldingDefaultsTabProps {
  touchSensingSettings: TouchSensingSettings;
  setTouchSensingSettings: React.Dispatch<React.SetStateAction<TouchSensingSettings>>;
  // [v1.1.378] 코어에서 값을 받아왔는지. 'ok' 가 아니면 안내를 띄우고 바꾸기·저장을 막는다
  weldingConfigLoad?: 'loading' | 'ok' | 'error';
  onReloadWeldingConfig?: () => void;
}
const WeldingDefaultsTab: React.FC<WeldingDefaultsTabProps> = ({
  touchSensingSettings,
  setTouchSensingSettings,
  weldingConfigLoad = 'ok',
  onReloadWeldingConfig,
}) => {
  const navigate = useNavigate();
  const updateTouch = (field: keyof TouchSensingSettings, value: boolean | number) => {
    if (weldingConfigLoad !== 'ok') return;
    setTouchSensingSettings(prev => ({ ...prev, [field]: value }));
  };
  return (
    <div className="p-6">
      <h2 className="text-xl font-semibold text-white flex items-center gap-2 mb-6">
        <Sliders className="w-6 h-6 text-cyan-400" />
        용접 기본 파라미터
      </h2>
      {weldingConfigLoad === 'loading' && (
        <div className="mb-6 rounded-xl p-4 border bg-gray-800/50 border-gray-700 text-gray-300 text-sm">
          저장된 용접 설정을 불러오는 중입니다...
        </div>
      )}
      {weldingConfigLoad === 'error' && (
        <div className="mb-6 rounded-xl p-4 border bg-red-500/10 border-red-500/30 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-red-300 text-sm">
            <AlertCircle className="w-5 h-5 flex-shrink-0" />
            용접 설정을 불러오지 못했습니다. 지금 보이는 값은 실제 값이 아니라서 바꾸거나 저장할 수 없습니다.
          </div>
          {onReloadWeldingConfig && (
            <button
              onClick={onReloadWeldingConfig}
              className="px-4 py-2 bg-gray-700 hover:bg-gray-600 rounded-lg text-white text-sm flex items-center gap-1 flex-shrink-0"
            >
              <RefreshCw className="w-4 h-4" />
              다시 불러오기
            </button>
          )}
        </div>
      )}
      {}
      <ArcTrackingSection settings={touchSensingSettings} updateTouch={updateTouch} />
      {}
      <SplineMoveSection settings={touchSensingSettings} updateTouch={updateTouch} />
      {}
      <div className="mt-8 pt-6 border-t border-gray-700">
        <button
          onClick={() => navigate('/settings/welding')}
          className="w-full flex items-center justify-between p-4 bg-gray-800/60 hover:bg-gray-700/60 border border-gray-700 rounded-xl text-white transition"
        >
          <div className="flex items-center gap-3">
            <Sliders className="w-5 h-5 text-cyan-400" />
            <div className="text-left">
              <div className="font-medium">용접 프리셋 관리</div>
              <div className="text-sm text-gray-400">프리셋, 시퀀스, 안전 설정</div>
            </div>
          </div>
          <ChevronRight className="w-5 h-5 text-gray-400" />
        </button>
      </div>
      {}
      <TouchSensingSection settings={touchSensingSettings} updateTouch={updateTouch} />
    </div>
  );
};
export const WeldingDefaultsTab_WeldingDefaultsTab = WeldingDefaultsTab;
