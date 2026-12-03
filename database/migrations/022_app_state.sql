-- 022: app_state 표 (v1.1.343, 2026-12-03)
--
-- 장비별 저장 값. 지금은 터치 보정값(state_key='touch_offset_last')만 쓴다.
-- robot-core 1.1.343 부터 켜질 때 자동으로 만든다(CREATE TABLE IF NOT EXISTS). 이 파일은 기록용이다.
-- 자동 생성이 실패한 경우(DB 권한 등)에만 손으로 돌린다. 노트북·펜던트 같음.

CREATE TABLE IF NOT EXISTS app_state (
    state_key   VARCHAR(64) NOT NULL PRIMARY KEY,
    state_value LONGTEXT,
    updated_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

SELECT state_key, updated_at FROM app_state;
