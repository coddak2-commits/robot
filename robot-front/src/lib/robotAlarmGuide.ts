// [v1.1.304] 로봇 컨트롤러 알람(주코드-부코드)의 쉬운 이름과 작업자용 조치 방법.
// 펜던트 알람 목록, 대시보드 시스템 알림, 화면 위쪽 빨간 오류 줄에서 같이 쓴다.
// 새 알람을 겪으면 아래 RULES 에 한 줄 추가하면 된다 (위에서부터 먼저 맞는 것을 쓴다).
// seen: 실제로 겪은 코드(1-23: 2026-11-10 P7 홈 복귀, 4-4: 2026-10-26 홈 -> P10). 나머지 이름은 업체 표 기준(공식 문서 미확인).
// [v1.1.373] WebApp 로그로 확인한 뜻에 맞춤(프로젝트 문서 claude/fairino-error-codes.md, 2026-12-10):
//   3-n = n축 소프트 리밋 초과(전에는 '특이 자세'로 잘못 안내), 1-149 = 1축 슬레이브 연결 끊김, 7-8 = 아크 시작 시간 초과 추가.

export interface AlarmGuide {
  name: string;
  action: string;
  seen: boolean;
}

interface Rule {
  main: number;
  sub?: [number, number];  // 부코드 범위(양끝 포함). 없으면 그 주코드 전부
  name: (sub: number) => string;
  action: string;
  seen?: boolean;
}

const RULES: Rule[] = [
  { main: 1, sub: [149, 149], name: () => '1번 축 연결 끊김(통신)', seen: true,
    action: '에러 리셋 → 홈. 반복되면 제어기 연결선(케이블)이 잘 꽂혀 있는지 확인 후 관리자에게 연락' },
  { main: 1, sub: [21, 38], name: s => `${Math.floor((s - 21) / 3) + 1}번 축 속도 초과`, seen: true,
    action: '에러 리셋 → 홈 버튼. 같은 자리에서 반복되면 관리자에게 연락 (교시 각도 문제)' },
  { main: 1, sub: [1, 6], name: s => `${s}번 축 움직임 한계 초과`,
    action: '에러 리셋 → 조그로 반대 방향으로 조금 이동 → 홈' },
  { main: 1, sub: [11, 16], name: s => `${s - 10}번 축 움직임 한계 초과`,
    action: '에러 리셋 → 조그로 반대 방향으로 조금 이동 → 홈' },
  { main: 4, sub: [1, 6], name: s => `${s}번 축 충돌 감지`, seen: true,
    action: '주변 확인 → 에러 리셋 → 조그로 부딪힌 곳에서 천천히 빼기 → 홈' },
  { main: 7, sub: [1, 2], name: s => (s === 1 ? '비상정지 버튼 눌림' : '외부 비상정지 신호'),
    action: '비상정지 버튼을 돌려서 해제 → 에러 리셋' },
  { main: 7, sub: [8, 8], name: () => '아크 시작 실패(시간 초과)', seen: true,
    action: '용접기 전원·에러 표시, 와이어 송급, 가스, 접지(어스) 확인 → 에러 리셋. 반복되면 관리자에게 연락' },
  { main: 7, sub: [14, 15], name: () => '와이어 터치 실패',
    action: '와이어 길이(25mm)·끝 상태·모재 위치 확인 → 다시 터치센싱' },
  { main: 3, sub: [1, 6], name: s => `${s}번 축 소프트 리밋 초과`, seen: true,
    action: '에러 리셋 → 조그로 반대 방향으로 조금 이동 → 홈. 반복되면 관리자에게 연락 (교시 각도 문제)' },
  { main: 2, name: () => '도달할 수 없는 위치',
    action: '에러 리셋 → 홈. 그 포인트 다시 교시' },
  { main: 10, name: () => '도달할 수 없는 위치',
    action: '에러 리셋 → 홈. 그 포인트 다시 교시' },
  { main: 5, name: () => '통신 오류',
    action: '프로그램 종료 → 제어기 전원 껐다 켜기. 반복되면 관리자에게 연락' },
  { main: 6, name: () => '드라이버 오류',
    action: '프로그램 종료 → 제어기 전원 껐다 켜기. 반복되면 관리자에게 연락' },
];

export function getAlarmGuide(mainCode: number, subCode: number): AlarmGuide {
  for (const r of RULES) {
    if (r.main !== mainCode) continue;
    if (r.sub && (subCode < r.sub[0] || subCode > r.sub[1])) continue;
    return { name: r.name(subCode), action: r.action, seen: !!r.seen };
  }
  return { name: '알 수 없는 알람', action: '에러 리셋 → 안 되면 관리자에게 연락', seen: false };
}
