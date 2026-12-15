-- 2026 聖誕季：五枚通行證徽章併成一枚成就的三種形態（免費精良、標準稀有、高級史詩，都在 Lv10，只留最高那一種），
-- 名稱顏色改成隨付費通行證附贈的限時款（只留霜銀與冬青），這次不發稱號。活動還沒開，只有預覽帳號拿過這些；
-- 徽章清掉之後，玩家下次同步通行證會照新規則重發。
DELETE FROM community_awards WHERE source='xmas2026_pass' OR badge IN ('event_xmas_2026_t4','event_xmas_2026_t5');
DELETE FROM community_badge_definitions WHERE key IN ('event_xmas_2026_t4','event_xmas_2026_t5');
UPDATE community_badge_definitions SET icon='xmas-2',titles='{"zh-Hant": "2026 聖誕季", "zh-Hans": "2026 圣诞季", "en": "Christmas 2026", "ja": "クリスマスシーズン2026", "ko": "2026 크리스마스 시즌"}',descriptions='{"zh-Hant": "2026 聖誕通行證升到 Lv10。標準、高級通行證滿級會拿到更稀有的樣式。", "zh-Hans": "2026 圣诞通行证升到 Lv10。标准、高级通行证满级会拿到更稀有的样式。", "en": "Reach Lv.10 on the 2026 Christmas Pass. Standard and Premium give a rarer version.", "ja": "2026年クリスマスパスでLv10に到達する。スタンダードとプレミアムでは、よりレアなデザインになります。", "ko": "2026 크리스마스 패스에서 Lv10에 도달하면 획득해요. 스탠다드와 프리미엄은 더 희귀한 디자인을 받아요."}' WHERE key='event_xmas_2026_t1';
UPDATE community_badge_definitions SET icon='xmas-3',titles='{"zh-Hant": "2026 聖誕季", "zh-Hans": "2026 圣诞季", "en": "Christmas 2026", "ja": "クリスマスシーズン2026", "ko": "2026 크리스마스 시즌"}',descriptions='{"zh-Hant": "2026 聖誕標準通行證升到 Lv10。高級通行證滿級會拿到更稀有的樣式。", "zh-Hans": "2026 圣诞标准通行证升到 Lv10。高级通行证满级会拿到更稀有的样式。", "en": "Reach Lv.10 on the 2026 Standard Christmas Pass. Premium gives a rarer version.", "ja": "2026年クリスマスのスタンダードパスでLv10に到達する。プレミアムでは、よりレアなデザインになります。", "ko": "2026 크리스마스 스탠다드 패스에서 Lv10에 도달하면 획득해요. 프리미엄은 더 희귀한 디자인을 받아요."}' WHERE key='event_xmas_2026_t2';
UPDATE community_badge_definitions SET icon='xmas-5',titles='{"zh-Hant": "2026 聖誕季", "zh-Hans": "2026 圣诞季", "en": "Christmas 2026", "ja": "クリスマスシーズン2026", "ko": "2026 크리스마스 시즌"}',descriptions='{"zh-Hant": "2026 聖誕高級通行證升到 Lv10。", "zh-Hans": "2026 圣诞高级通行证升到 Lv10。", "en": "Reach Lv.10 on the 2026 Premium Christmas Pass.", "ja": "2026年クリスマスのプレミアムパスでLv10に到達する。", "ko": "2026 크리스마스 프리미엄 패스에서 Lv10에 도달하면 획득해요."}' WHERE key='event_xmas_2026_t3';
DELETE FROM community_cosmetic_grants WHERE item_key IN ('name_xmas_holly','name_xmas_radiant_a','tag_xmas_season','tag_xmas_star');
UPDATE community_appearance_preferences SET name_style='none' WHERE name_style IN ('name_xmas_holly','name_xmas_radiant_a');
UPDATE community_appearance_preferences SET tag='none' WHERE tag IN ('tag_xmas_season','tag_xmas_star');
UPDATE public_catalog_clock SET revision=lower(hex(randomblob(16))) WHERE id=1;
