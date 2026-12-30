// [v1.1.305] 작업자용 도움말. 메뉴 화면 위쪽 '도움말' 버튼으로 연다.
// 내용을 바꾸려면 아래 SECTIONS 만 고치면 된다.
import React from 'react';

interface HelpSection {
  title: string;
  steps?: string[];   // 번호 붙는 순서
  items?: string[];   // 점 목록
}

const SECTIONS: HelpSection[] = [
  {
    // [v1.1.366] 터치 보정값 확인창, 와이어 25mm, 수직 gap 한 칸, gap 적용 시점(용접 시작) 반영
    title: '1. 용접 순서 (펜던트 화면)',
    steps: [
      "화면 위 '작업:' 이름을 확인합니다. 마지막으로 쓴 작업이 자동으로 불러와지며, 다른 작업이면 '작업 불러오기'로 고릅니다.",
      "'저장된 터치 보정값을 쓸까요?' 창이 뜨면: 같은 블록을 옮기지 않고 이어서 하면 '확인'(터치센싱 안 해도 됨), 새 블록이거나 블록을 옮겼으면 '취소'를 누릅니다. '취소'하면 다음 터치센싱 전까지 다시 묻지 않습니다.",
      '와이어를 자로 재서 25mm 로 맞춥니다. 길면 잘라서 맞춥니다.',
      '터치센싱을 합니다.',
      'gap 크기를 입력합니다. 수직은 한 칸(왼쪽 1-3, 오른쪽 7-9)이고, 그 값 하나로 수직 끝까지 용접합니다.',
      "'작업 저장'을 누릅니다. 입력한 gap 이 작업에 저장되어 다음에 그대로 불러와집니다.",
      "U셀 그림 위 체크로 용접할 곳을 고릅니다. 체크를 끄면 '제외'로 바뀌고 그 부분은 용접하지 않습니다. 2패스는 3번을 봅니다.",
      '용접을 시작합니다. 시작할 때 입력한 gap 에 맞춰 전압·전류·속도·위빙이 자동으로 정해집니다.',
    ],
  },
  {
    // [v1.1.316] 네 점 방식(1.1.314~) 사용법
    title: '2. 새 작업 포인트 찍기 (네 점)',
    steps: [
      '새 작업을 만들고 홈을 저장합니다.',
      'P1(왼쪽 위), P3(왼쪽 아래 코너), P7(오른쪽 위), P9(오른쪽 아래 코너)를 같은 툴로, 판에서 15~25mm 떨어지게 찍어 저장합니다.',
      "'나머지 포인트 만들기'를 누릅니다 (로봇 연결 필요).",
      '기울기 경고가 뜨면: P1·P7 을 잘못 찍었으면 취소하고 다시 찍습니다. 판이 휜 거라면 계속을 누르고 P2·P8 만 다시 찍습니다.',
      "'관절값 계산 실패' 알림이 뜬 포인트는 직접 찍습니다.",
      "'작업 저장'을 누른 뒤, 1번 용접 순서(와이어 맞추기부터)대로 진행합니다.",
    ],
  },
  {
    // [v1.1.400] 1.1.396 기준으로 고침: 그림 위 파트별 2패스 체크(수평·수직 좌우 따로), 조건은 관리자만,
    // '2패스만'은 수평·수직 모두. (1.1.366: 체크 시 조건 창, 2패스만은 수평만)
    title: '3. 2패스',
    items: [
      "U셀 그림 위 파란 '2패스' 체크를 켜면 그 부분은 1패스 바로 뒤에 한 번 더 용접합니다. 수평·수직 모두 왼쪽·오른쪽을 따로 켭니다.",
      '2패스 조건(위치·전류·전압·속도·위빙)은 관리자가 정합니다.',
      "'2패스만'을 체크하면 1패스는 모두 건너뛰고, 체크된 2패스만 용접합니다. 2패스 도중 에러로 멈췄을 때 씁니다. 시작할 때 확인창이 뜹니다.",
    ],
  },
  {
    title: '4. 끄기',
    items: [
      "메뉴에서 '프로그램 종료'를 누릅니다.",
      "'종료 완료, 제어기 전원을 꺼도 됩니다'가 뜬 뒤에 제어기 전원을 끕니다.",
      '그 문구가 뜨기 전에 전원을 끄면 안 됩니다.',
    ],
  },
  {
    title: '5. 이상이 생겼을 때',
    items: [
      "위험하면 바로 비상정지를 누릅니다 (화면의 '비상 정지' 또는 실제 버튼).",
      "알람 목록에 나온 노란 '조치' 문구를 따릅니다.",
      "해결되면 '에러 리셋'을 누르고 '홈으로 이동'으로 돌아갑니다.",
      '해결이 안 되거나 용접 불량이 나오면, 화면을 사진으로 찍어 관리자에게 알립니다.',
    ],
  },
  {
    title: '6. 하면 안 되는 것',
    items: [
      '로봇이 움직이는 동안 작업 반경 안에 들어가지 않습니다.',
      '프로그램 종료 전에 전원을 끄지 않습니다.',
      '설정은 관리자만 바꿉니다. 업데이트·백업·로그 내보내기도 관리자가 합니다.',
    ],
  },
  {
    title: '7. 상태 확인',
    items: [
      '대시보드의 시스템 점검에 빨간 칸이 있으면 사진을 찍어 관리자에게 알립니다.',
    ],
  },
];

interface HelpModalProps {
  onClose: () => void;
}

export const HelpModal: React.FC<HelpModalProps> = ({ onClose }) => (
  <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80" onClick={onClose}>
    <div
      className="w-[760px] max-w-[94vw] max-h-[90vh] flex flex-col rounded-2xl border border-gray-700 bg-gray-900"
      onClick={e => e.stopPropagation()}
    >
      <div className="px-6 pt-5 pb-3 border-b border-gray-700 text-2xl font-bold text-white">도움말</div>
      <div className="flex-1 overflow-y-auto px-6 py-4 space-y-5">
        {SECTIONS.map(sec => (
          <div key={sec.title}>
            <div className="text-lg font-bold text-cyan-300 mb-2">{sec.title}</div>
            {sec.steps && (
              <ol className="list-decimal pl-6 space-y-1 text-gray-200">
                {sec.steps.map(s => <li key={s}>{s}</li>)}
              </ol>
            )}
            {sec.items && (
              <ul className="list-disc pl-6 space-y-1 text-gray-200">
                {sec.items.map(s => <li key={s}>{s}</li>)}
              </ul>
            )}
          </div>
        ))}
      </div>
      <div className="p-4 border-t border-gray-700">
        <button
          onClick={onClose}
          className="w-full py-4 rounded-xl bg-gray-700 hover:bg-gray-600 text-white text-lg font-bold"
        >
          닫기
        </button>
      </div>
    </div>
  </div>
);
