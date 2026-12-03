-- 021: 수직 gap 1~6 용접 파라미터 (2026-12-03, 사용자 지정)
--
-- 판 두께 18/20/22/23 마다 같은 값. gap 0 수직 행(두께별)을 기준으로 만든다.
-- gap 1, 2 : gap 0 과 같은 값 (보간 대신)
-- gap 3, 4 : 14cpm, 250A, 28V, 평면 삼각파(0), 2Hz, 폭 4mm, 체류 300/300
-- gap 5, 6 : 12cpm, 240A, 27V, 평면 삼각파(0), 2Hz, 폭 5mm, 체류 300/300
-- 다시 실행해도 안전하다: 같은 자세·gap·두께의 활성 행이 있으면 넣지 않는다.
-- 주의(1.1.341 기준): 펜던트 화면 gap 조회는 전류·전압·속도만 포인트에 넣는다. 위빙 값은 아직 적용 안 됨.
-- 노트북 2026-12-03 적용 전 확인: welding_params 는 gap 0 만 8행(수직 250/28/16, 평면 삼각파 2Hz 4mm 300/300).

INSERT INTO welding_params (posture, gap_mm, current_a, voltage_v, speed_cpm, stickout_mm,
    weave_enabled, weave_type, weave_freq_hz, weave_range_mm, weave_left_dwell_ms, weave_right_dwell_ms,
    material, thickness_mm, joint_type, source, notes)
SELECT w.posture, g.gap_mm,
    COALESCE(g.current_a, w.current_a), COALESCE(g.voltage_v, w.voltage_v), COALESCE(g.speed_cpm, w.speed_cpm),
    w.stickout_mm, w.weave_enabled,
    COALESCE(g.weave_type, w.weave_type), COALESCE(g.weave_freq_hz, w.weave_freq_hz), COALESCE(g.weave_range_mm, w.weave_range_mm),
    COALESCE(g.left_ms, w.weave_left_dwell_ms), COALESCE(g.right_ms, w.weave_right_dwell_ms),
    w.material, w.thickness_mm, w.joint_type, 'field', g.note
FROM welding_params w
CROSS JOIN (
    SELECT 1.0 AS gap_mm, NULL AS current_a, NULL AS voltage_v, NULL AS speed_cpm, NULL AS weave_type, NULL AS weave_freq_hz, NULL AS weave_range_mm, NULL AS left_ms, NULL AS right_ms, '2026-12-03 gap 1 = gap 0' AS note
    UNION ALL SELECT 2.0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2026-12-03 gap 2 = gap 0'
    UNION ALL SELECT 3.0, 250, 28.0, 14, 0, 2.0, 4.0, 300, 300, '2026-12-03 user'
    UNION ALL SELECT 4.0, 250, 28.0, 14, 0, 2.0, 4.0, 300, 300, '2026-12-03 user'
    UNION ALL SELECT 5.0, 240, 27.0, 12, 0, 2.0, 5.0, 300, 300, '2026-12-03 user'
    UNION ALL SELECT 6.0, 240, 27.0, 12, 0, 2.0, 5.0, 300, 300, '2026-12-03 user'
) g
WHERE w.posture = 'vertical' AND w.gap_mm = 0 AND w.active = 1
  AND NOT EXISTS (
    SELECT 1 FROM welding_params x
    WHERE x.posture = 'vertical' AND x.gap_mm = g.gap_mm AND x.thickness_mm = w.thickness_mm
      AND x.material = w.material AND x.joint_type = w.joint_type AND x.active = 1
  );

SELECT posture, thickness_mm, gap_mm, current_a, voltage_v, speed_cpm, weave_type,
       weave_freq_hz, weave_range_mm, weave_left_dwell_ms, weave_right_dwell_ms, notes
FROM welding_params WHERE posture = 'vertical' AND active = 1 ORDER BY thickness_mm, gap_mm;
