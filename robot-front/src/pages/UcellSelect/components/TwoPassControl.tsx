// [v1.1.286] 수평 2패스 체크박스 + 2패스 조건 팝업 (펜던트·용접부 선택 화면 공용)
// 체크하면 팝업이 뜬다. 체크된 상태에서는 옆의 요약 버튼으로 다시 연다.
// 값을 비우면 1패스 값을 그대로 쓴다(위치 오프셋은 비울 수 없음). DB 에 저장하지 않는다.
// [v1.1.320] 왼쪽/오른쪽 수평을 탭으로 나눠 따로 입력한다. 위빙 종류도 2패스만 바꿀 수 있다.
import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { SecondPassSettings, SecondPassSideSettings, DEFAULT_SECOND_PASS_SIDE, WEAVING_TYPE_OPTIONS, DEFAULT_VERTICAL_SECOND_PASS_SIDE, DEFAULT_VERTICAL_SECOND_PASS_SETTINGS, hasFirstPassShift, saveFirstPassShift, verticalSideOn } from '..';
// [v1.1.380] 수평 창에 '1패스 위치'(2패스를 안 켜도 적용, 이 기기에 저장). '조건' 버튼으로 2패스를 안 켜고도 연다.
// [v1.1.379] 수직 2패스도 같은 팝업을 쓴다(kind='vertical'). 펜던트·셀 화면은 아래 VerticalTwoPassControl 을 쓴다.

type FieldKey = Exclude<keyof SecondPassSideSettings, 'weavingType'>;
type Side = 'left' | 'right';
type Kind = 'horizontal' | 'vertical';
const SIDE_LABEL: Record<Kind, Record<Side, string>> = {
  horizontal: { left: '왼쪽 수평 (P4~P6)', right: '오른쪽 수평 (P10~P12)' },
  vertical: { left: '왼쪽 수직 (P1~P3)', right: '오른쪽 수직 (P7~P9)' },
};

const FIELDS: { key: FieldKey; label: string; unit: string; min: number; max: number; nullable: boolean }[] = [
  // [v1.1.380] 수평 1패스 위치 (수평 창에만). [v1.1.381] 1패스 뒤로는 뺌
  { key: 'firstOffsetZ', label: '1패스 위치 (- 아래 / + 위)', unit: 'mm', min: -10, max: 10, nullable: false },
  // [v1.1.321] 바닥과 앞판 사이 45도 방향으로 떨어지는 거리
  // [v1.1.322] 음수 허용: 같은 45도 선을 따라 아래(루트) 쪽으로 (사용자 요청 2026-11-26, 0 에서도 아래가 안 덮임)
  // [v1.1.333] 토치 선에 직각: - 아래(바닥 쪽), + 위(앞판 쪽). 와이어 길이는 그대로
  { key: 'offsetZ', label: '위치 (- 아래 / + 위)', unit: 'mm', min: -10, max: 10, nullable: false },
  // [v1.1.325] 토치를 위로만 올림(자세 그대로). 와이어가 올린 만큼 더 남는다
  { key: 'liftZ', label: '뒤로 (토치 방향)', unit: 'mm', min: 0, max: 10, nullable: false },
  { key: 'current', label: '전류', unit: 'A', min: 50, max: 500, nullable: true },
  { key: 'voltage', label: '전압', unit: 'V', min: 10, max: 50, nullable: true },
  { key: 'speed', label: '속도', unit: 'cpm', min: 5, max: 100, nullable: true },
  { key: 'weaveRange', label: '위빙 폭', unit: 'mm', min: 0, max: 20, nullable: true },
  { key: 'weaveFreq', label: '위빙 주파수', unit: 'Hz', min: 0.1, max: 10, nullable: true },
  // [v1.1.290] 왼쪽 수평 기준. 오른쪽 수평은 좌우를 바꿔 넣음
  { key: 'weaveLeftStay', label: '좌 체류', unit: 'ms', min: 0, max: 2000, nullable: true },
  { key: 'weaveRightStay', label: '우 체류', unit: 'ms', min: 0, max: 2000, nullable: true },
];

const summarizeSide = (s: SecondPassSideSettings): string => {
  const parts: string[] = [];
  if (s.current !== null) parts.push(`${s.current}A`);
  if (s.voltage !== null) parts.push(`${s.voltage}V`);
  if (s.speed !== null) parts.push(`${s.speed}cpm`);
  if (s.weavingType !== null)
    parts.push(WEAVING_TYPE_OPTIONS.find(o => o.value === s.weavingType)?.label ?? s.weavingType);
  if (s.weaveRange !== null) parts.push(`위빙 ${s.weaveRange}mm`);
  if (s.weaveFreq !== null) parts.push(`${s.weaveFreq}Hz`);
  if (s.weaveLeftStay !== null || s.weaveRightStay !== null)
    parts.push(`체류 ${s.weaveLeftStay ?? '-'}/${s.weaveRightStay ?? '-'}`);
  const lift = Number.isFinite(s.liftZ) && s.liftZ > 0 ? ` · 뒤로 ${s.liftZ}mm` : '';
  return `위치 ${s.offsetZ}mm${lift} · ${parts.length ? parts.join('/') : '1패스 조건'}`;
};

export const summarizeSecondPass = (s: SecondPassSettings): string =>
  `왼 ${summarizeSide(s.left)}\n오 ${summarizeSide(s.right)}`;

interface TwoPassControlProps {
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  settings: SecondPassSettings;
  onSettingsChange: (settings: SecondPassSettings) => void;
  disabled?: boolean;
  /** [v1.1.345] 펜던트: 조건 요약(값) 숨김. 실행 버튼이 스크롤 밖으로 밀리지 않게 */
  hideSummary?: boolean;
  /** [v1.1.379] 'vertical' 이면 수직 2패스 글·기본값 */
  kind?: Kind;
  /** [v1.1.389] 수직: 왼쪽·오른쪽 따로 켜기. 주면 체크박스 하나 대신 두 개 */
  sideEnabled?: { left: boolean; right: boolean };
  onSideEnabledChange?: (side: Side, on: boolean) => void;
  /** [v1.1.396] 펜던트 관리자: 체크박스·2패스만 없이 조건 창 여는 버튼만(이 글자로). 켜기는 그림 위 체크 */
  buttonOnly?: string;
}

export const TwoPassControl: React.FC<TwoPassControlProps> = ({
  enabled,
  onEnabledChange,
  settings,
  onSettingsChange,
  disabled = false,
  hideSummary = false,
  kind = 'horizontal',
  sideEnabled,
  onSideEnabledChange,
  buttonOnly,
}) => {
  const isVertical = kind === 'vertical';
  const defaults = isVertical ? DEFAULT_VERTICAL_SECOND_PASS_SIDE : DEFAULT_SECOND_PASS_SIDE;
  const fields = isVertical ? FIELDS.filter(f => f.key !== 'firstOffsetZ') : FIELDS;
  const firstShiftOn = !isVertical && hasFirstPassShift(settings);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<SecondPassSettings>(settings);
  const [side, setSide] = useState<Side>('left');
  const [activeKey, setActiveKey] = useState<FieldKey>('offsetZ');
  const [buffer, setBuffer] = useState('');

  const openPopup = (sd: Side = 'left') => {
    setDraft(settings);
    setSide(sd);
    const firstKey: FieldKey = isVertical ? 'offsetZ' : 'firstOffsetZ';
    setActiveKey(firstKey);
    setBuffer(String(settings[sd][firstKey] ?? 0));
    setOpen(true);
  };
  const sideToggle = isVertical && sideEnabled && onSideEnabledChange;

  const commitBuffer = (base: SecondPassSettings, sd: Side, key: FieldKey, text: string): SecondPassSettings => {
    const f = FIELDS.find(x => x.key === key)!;
    const cur = base[sd];
    if (text === '')
      return { ...base, [sd]: { ...cur, [key]: f.nullable ? null : (defaults[key] ?? 0) } };
    const n = parseFloat(text);
    if (!Number.isFinite(n)) return base;
    const v = +Math.min(f.max, Math.max(f.min, n)).toFixed(1);
    return { ...base, [sd]: { ...cur, [key]: v } };
  };

  const selectField = (key: FieldKey) => {
    const next = commitBuffer(draft, side, activeKey, buffer);
    setDraft(next);
    setActiveKey(key);
    const v = next[side][key];
    setBuffer(v === null || v === undefined ? '' : String(v));
  };

  const selectSide = (sd: Side) => {
    if (sd === side) return;
    const next = commitBuffer(draft, side, activeKey, buffer);
    setDraft(next);
    setSide(sd);
    const v = next[sd][activeKey];
    setBuffer(v === null || v === undefined ? '' : String(v));
  };

  const setWeavingType = (value: string) => {
    setDraft(d => ({ ...d, [side]: { ...d[side], weavingType: value === '' ? null : value } }));
  };

  const pressKey = (k: string) => {
    if (k === '⌫') { setBuffer(b => b.slice(0, -1)); return; }
    if (k === '±') { setBuffer(b => (b.startsWith('-') ? b.slice(1) : `-${b}`)); return; }
    if (k === '.' && buffer.includes('.')) return;
    setBuffer(b => (b === '0' && k !== '.' ? k : b + k));
  };

  const save = () => {
    const next = commitBuffer(draft, side, activeKey, buffer);
    onSettingsChange(next);
    if (!isVertical) saveFirstPassShift(next);
    setOpen(false);
  };

  const btn: React.CSSProperties = {
    padding: '16px 0', fontSize: 20, fontWeight: 'bold', background: '#1e293b', color: '#fff',
    border: '1px solid #334155', borderRadius: 8, cursor: 'pointer',
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      {/* [v1.1.389] 수직: 왼쪽·오른쪽 체크박스 따로 + 조건 버튼 */}
      {buttonOnly ? (
        <button onClick={() => openPopup('left')} disabled={disabled}
          style={{
            padding: '10px 8px', fontSize: 14, fontWeight: 'bold', color: '#e2e8f0', background: '#334155',
            border: '1px solid #475569', borderRadius: 8, cursor: disabled ? 'not-allowed' : 'pointer',
            opacity: disabled ? 0.6 : 1,
          }}
        >{buttonOnly}</button>
      ) : sideToggle ? (
      <div style={{ display: 'flex', gap: 4 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: 1, minWidth: 0 }}>
          {(['left', 'right'] as Side[]).map(sd => (
            <label key={sd} style={{
              display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, color: '#cbd5e1',
              cursor: disabled ? 'not-allowed' : 'pointer', padding: '8px 8px',
              background: sideEnabled![sd] ? '#14532d' : '#1e293b', borderRadius: 8, opacity: disabled ? 0.6 : 1,
            }}>
              <input type="checkbox" checked={sideEnabled![sd]} disabled={disabled}
                onChange={e => {
                  onSideEnabledChange!(sd, e.target.checked);
                  if (e.target.checked) openPopup(sd);
                }}
                style={{ width: 22, height: 22, cursor: disabled ? 'not-allowed' : 'pointer' }} />
              {sd === 'left' ? '왼쪽 수직 2패스' : '오른쪽 수직 2패스'}
            </label>
          ))}
        </div>
        <button onClick={() => openPopup(sideEnabled!.left || !sideEnabled!.right ? 'left' : 'right')} disabled={disabled}
          style={{
            padding: '0 8px', fontSize: 13, fontWeight: 'bold', color: '#e2e8f0', background: '#334155',
            border: '1px solid #475569', borderRadius: 8, cursor: disabled ? 'not-allowed' : 'pointer',
            opacity: disabled ? 0.6 : 1, flexShrink: 0,
          }}
        >조건</button>
      </div>
      ) : (
      <div style={{ display: 'flex', gap: 4 }}>
      <label style={{
        display: 'flex', alignItems: 'center', gap: 8, fontSize: 15, color: '#cbd5e1',
        cursor: disabled ? 'not-allowed' : 'pointer', padding: '10px 8px', flex: 1, minWidth: 0,
        background: enabled ? '#14532d' : '#1e293b', borderRadius: 8, opacity: disabled ? 0.6 : 1,
      }}>
        <input type="checkbox" checked={enabled} disabled={disabled}
          onChange={e => {
            onEnabledChange(e.target.checked);
            if (e.target.checked) openPopup();
            // 수직은 VerticalTwoPassControl 이 끌 때 2패스만도 같이 끈다(한 번에 바꿔야 값이 안 겹침)
            else if (settings.secondPassOnly && !isVertical) onSettingsChange({ ...settings, secondPassOnly: false });
          }}
          style={{ width: 22, height: 22, cursor: disabled ? 'not-allowed' : 'pointer' }} />
        {isVertical ? '수직 2패스' : '수평 2패스'}
      </label>
      {/* [v1.1.380] 2패스를 안 켜고도 창을 연다(1패스 위치 입력용) */}
      {!isVertical && (
        <button onClick={() => openPopup()} disabled={disabled}
          style={{
            padding: '0 8px', fontSize: 13, fontWeight: 'bold', color: '#e2e8f0', background: '#334155',
            border: '1px solid #475569', borderRadius: 8, cursor: disabled ? 'not-allowed' : 'pointer',
            opacity: disabled ? 0.6 : 1, flexShrink: 0,
          }}
        >조건</button>
      )}
      </div>
      )}
      {/* [v1.1.380] 1패스 위치가 0 이 아니면 늘 보이게(펜던트는 요약을 숨기므로) */}
      {firstShiftOn && (
        <div style={{ fontSize: 12, fontWeight: 'bold', color: '#fed7aa', background: '#7c2d12', borderRadius: 6, padding: '4px 6px', lineHeight: 1.3 }}>
          1패스 위치 조정 중<br />
          왼 {settings.left.firstOffsetZ ?? 0}mm · 오 {settings.right.firstOffsetZ ?? 0}mm
        </div>
      )}
      {enabled && !hideSummary && !buttonOnly && (
        <button onClick={() => openPopup()} disabled={disabled}
          style={{
            padding: '8px 6px', fontSize: 12, fontWeight: 'bold', color: '#bbf7d0', background: '#0f2a1a',
            border: '1px solid #166534', borderRadius: 6, cursor: disabled ? 'not-allowed' : 'pointer', textAlign: 'center',
            whiteSpace: 'pre-line',
          }}
        >{summarizeSecondPass(settings)}</button>
      )}
      {/* [v1.1.339] 2패스만: 수평 1패스·수직 건너뜀. 체크된 수평 2패스 모두 진행(1.1.341~), 시작 시 확인창 */}
      {enabled && !buttonOnly && (
        <label style={{
          display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, color: settings.secondPassOnly ? '#fed7aa' : '#cbd5e1',
          cursor: disabled ? 'not-allowed' : 'pointer', padding: '8px 8px',
          background: settings.secondPassOnly ? '#7c2d12' : '#1e293b', borderRadius: 8, opacity: disabled ? 0.6 : 1,
        }}>
          <input type="checkbox" checked={!!settings.secondPassOnly} disabled={disabled}
            onChange={e => onSettingsChange({ ...settings, secondPassOnly: e.target.checked })}
            style={{ width: 20, height: 20, cursor: disabled ? 'not-allowed' : 'pointer' }} />
          {isVertical ? '수직 2패스만 (체크한 쪽만, 나머지 안 함)' : '2패스만 (1패스·수직 안 함)'}
        </label>
      )}

      {/* [v1.1.287] 펜던트 실행 도크는 transform·overflow 가 걸려 있어 그 안의 fixed 팝업이
          도크 폭(약 180px)에 갇혀 그려졌다. body 로 portal 해서 화면 전체에 그린다. */}
      {open && createPortal(
        <div onClick={() => setOpen(false)} style={{
          position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 300,
        }}>
          <div onClick={e => e.stopPropagation()} style={{
            background: '#0f172a', border: '1px solid #334155', borderRadius: 14, color: '#fff',
            padding: 16, width: 'min(560px, 94vw)', maxHeight: '92vh', overflowY: 'auto',
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <h2 style={{ margin: 0, fontSize: 18 }}>{isVertical ? '수직 2패스 조건' : '수평 2패스 조건'}</h2>
              <button onClick={() => setOpen(false)} style={{ background: 'none', color: '#94a3b8', border: 'none', fontSize: 22, cursor: 'pointer' }}>×</button>
            </div>
            <div style={{ fontSize: 12, color: '#94a3b8', marginBottom: 10 }}>
              비워 두면 1패스 값을 그대로 씁니다. 2패스 값은 화면을 새로 열면 초기화됩니다.<br />
              {!isVertical && (
                <>
                  1패스 위치는 수평 2패스를 켜지 않아도 수평 1패스에 적용되고, 이 기기에 저장돼 화면을 다시 열어도 남습니다(펜던트는 재부팅하면 기본값). 방향은 아래 2패스 설명과 같습니다.<br />
                </>
              )}
              {isVertical ? (
                <>
                  수직 1패스 바로 뒤에, 위에서 빠져 홈을 거쳐 아래에서 다시 올라갑니다. 아크 트래킹은 1패스와 같습니다.<br />
                  체류는 양쪽 모두 왼쪽 수직(P1~P3) 기준으로 입력하고, 오른쪽 수직은 좌우를 바꿔 넣습니다.<br />
                  위치는 높이는 그대로 두고 토치 선에 직각으로 옮깁니다. + 는 앞판 쪽, - 는 옆판 쪽을 쏩니다.<br />
                  뒤로는 토치 방향(포인트마다 로봇 자세로 계산, 수평면 성분)을 따라 뺍니다. 뺀 만큼 와이어가 더 남습니다.
                </>
              ) : (
                <>
                  체류는 양쪽 모두 왼쪽 수평(P4~P6) 기준으로 입력하고, 오른쪽 수평은 좌우를 바꿔 넣습니다.<br />
                  위치는 와이어 길이는 그대로 두고 닿는 자리만 옮깁니다. - 는 아래(바닥 쪽), + 는 위(앞판 쪽)를 쏩니다.<br />
                  뒤로는 토치가 기울어진 선(포인트마다 로봇 자세로 계산)을 따라 뺍니다. 와이어가 닿는 자리는 같고, 뺀 만큼 와이어가 더 남습니다.<br />
                  각도는 바닥판에서 잰 토치 기울기입니다(0 = 앞판 정면, 90 = 바로 위에서 내려다봄, 클수록 아래판 쪽).<br />
                  수평 1패스·2패스는 늘 시작점(P4 / P10) 티칭 각도로 P5·P6 / P11·P12 를 맞춥니다. 와이어 끝 자리는 그대로입니다. 처음엔 드라이런으로 확인하세요.
                </>
              )}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, marginBottom: 10 }}>
              {(['left', 'right'] as Side[]).map(sd => (
                <button key={sd} onClick={() => selectSide(sd)}
                  style={{
                    padding: '10px 0', fontSize: 15, fontWeight: 'bold', color: '#fff', cursor: 'pointer',
                    background: side === sd ? '#166534' : '#1e293b',
                    border: `1px solid ${side === sd ? '#4ade80' : '#334155'}`, borderRadius: 8,
                  }}
                >{SIDE_LABEL[kind][sd]}</button>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 12 }}>
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
                {fields.map(f => {
                  const isActive = f.key === activeKey;
                  const stored = draft[side][f.key];
                  const value = isActive ? buffer : (stored === null || stored === undefined ? '' : String(stored));
                  return (
                    <button key={f.key} onClick={() => selectField(f.key)}
                      style={{
                        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                        padding: '10px 10px', fontSize: 15, color: '#fff', cursor: 'pointer',
                        background: isActive ? '#1d4ed8' : '#1e293b',
                        border: `1px solid ${isActive ? '#60a5fa' : '#334155'}`, borderRadius: 8,
                      }}
                    >
                      <span>{isVertical && f.key === 'offsetZ' ? '위치 (- 옆판 쪽 / + 앞판 쪽)' : f.label}</span>
                      <span style={{ fontWeight: 'bold', color: value === '' ? '#94a3b8' : '#fff' }}>
                        {value === '' ? (f.nullable ? '1패스와 같음' : '-') : `${value} ${f.unit}`}
                      </span>
                    </button>
                  );
                })}
                <label style={{
                  display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8,
                  padding: '6px 10px', fontSize: 15, background: '#1e293b', border: '1px solid #334155', borderRadius: 8,
                }}>
                  <span>위빙 종류</span>
                  <select value={draft[side].weavingType ?? ''} onChange={e => setWeavingType(e.target.value)}
                    style={{ fontSize: 15, padding: '6px 4px', background: '#0f172a', color: '#fff', border: '1px solid #475569', borderRadius: 6 }}>
                    <option value="">1패스와 같음</option>
                    {WEAVING_TYPE_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </label>
              </div>
              <div style={{ width: 210, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
                  {['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', '⌫'].map(k => (
                    <button key={k} onClick={() => pressKey(k)} style={btn}>{k}</button>
                  ))}
                </div>
                {(activeKey === 'offsetZ' || activeKey === 'firstOffsetZ') && (
                  <button onClick={() => pressKey('±')}
                    style={{ ...btn, fontSize: 16, padding: '10px 0', background: '#334155' }}
                  >± (부호 바꾸기)</button>
                )}
                <button onClick={() => setBuffer('')}
                  style={{ ...btn, fontSize: 14, padding: '10px 0', background: '#334155' }}
                >{FIELDS.find(f => f.key === activeKey)?.nullable ? '비우기 (1패스와 같음)' : `기본값 (${defaults[activeKey] ?? 0}mm)`}</button>
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 14 }}>
              <button onClick={() => setOpen(false)}
                style={{ padding: 12, fontSize: 15, background: '#334155', color: '#fff', border: 'none', borderRadius: 8, cursor: 'pointer' }}
              >취소</button>
              <button onClick={save}
                style={{ padding: 12, fontSize: 15, fontWeight: 'bold', background: '#2b7ae6', color: '#fff', border: 'none', borderRadius: 8, cursor: 'pointer' }}
              >저장</button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
};

// [v1.1.379] 수직 2패스 체크박스 + 조건 팝업. 전체 2패스 설정(SecondPassSettings)의 vertical 만 바꾼다.
// 켜기·끄기·조건·2패스만을 각각 한 번의 변경으로 넘긴다(두 번 나눠 넘기면 앞 값이 뒤 값에 덮임).
export const VerticalTwoPassControl: React.FC<{
  settings: SecondPassSettings;
  onSettingsChange: (settings: SecondPassSettings) => void;
  disabled?: boolean;
  hideSummary?: boolean;
  buttonOnly?: string;
}> = ({ settings, onSettingsChange, disabled, hideSummary, buttonOnly }) => {
  const v = settings.vertical ?? DEFAULT_VERTICAL_SECOND_PASS_SETTINGS;
  const view: SecondPassSettings = { left: v.left, right: v.right, secondPassOnly: v.secondPassOnly };
  // [v1.1.389] 쪽별 켜기. enabled 는 한쪽이라도 켜졌는지
  const sideOn = { left: verticalSideOn(v, 'left'), right: verticalSideOn(v, 'right') };
  const setSideOn = (sd: Side, on: boolean) => {
    const leftEnabled = sd === 'left' ? on : sideOn.left;
    const rightEnabled = sd === 'right' ? on : sideOn.right;
    const en = leftEnabled || rightEnabled;
    onSettingsChange({ ...settings, vertical: { ...v, enabled: en, leftEnabled, rightEnabled, secondPassOnly: en ? v.secondPassOnly : false } });
  };
  return (
    <TwoPassControl
      kind="vertical"
      enabled={sideOn.left || sideOn.right}
      sideEnabled={sideOn}
      onSideEnabledChange={setSideOn}
      onEnabledChange={en => onSettingsChange({ ...settings, vertical: { ...v, enabled: en, leftEnabled: en, rightEnabled: en, secondPassOnly: en ? v.secondPassOnly : false } })}
      settings={view}
      onSettingsChange={next => onSettingsChange({
        ...settings,
        vertical: { ...v, left: next.left, right: next.right, secondPassOnly: !!next.secondPassOnly },
      })}
      disabled={disabled}
      hideSummary={hideSummary}
      buttonOnly={buttonOnly}
    />
  );
};
