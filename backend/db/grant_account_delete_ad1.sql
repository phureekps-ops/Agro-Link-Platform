-- ============================================================
-- AgroLink ลบบัญชีผู้ใช้ (App Store 5.1.1(v) · Google Play Account deletion · PDPA มาตรา 33) — 2026-12
--   1. membership.delete_request   คำขอลบบัญชีที่เจ้าของบัญชียื่นเอง ยกเลิกได้จนกว่าส่วนกลางจะลบ
--   2. membership.member.status    เพิ่มสถานะ closed (ลบบัญชีแล้ว)
--   3. membership.erase_account()  ลบช่องทางเข้าสู่ระบบและข้อมูลส่วนบุคคลของบัญชีเดียว เก็บรายการซื้อขายไว้โดยไม่มีชื่อ
--   ไม่ลบบัญชีใดเอง ทุกบัญชีต้องมีคำขอของเจ้าของและส่วนกลางกดยืนยัน
-- รันหลัง grant_national_member_m9.sql และ grant_auth_google_sg1.sql · รันซ้ำได้
-- ============================================================
SET client_min_messages = warning;
DO $$ BEGIN
  IF to_regclass('membership.member_account') IS NULL OR to_regclass('authn.login_identity') IS NULL THEN RAISE EXCEPTION 'ต้องรัน grant_auth_login.sql และ grant_national_member_m1.sql ก่อน'; END IF;
END $$;

-- ---------------------------------------------------------------- 1. คำขอ
CREATE SEQUENCE IF NOT EXISTS membership.delete_request_seq;
CREATE TABLE IF NOT EXISTS membership.delete_request (
  request_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_no    text NOT NULL UNIQUE DEFAULT 'DL-' || to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYMM') || '-' || lpad(nextval('membership.delete_request_seq')::text, 4, '0'),
  subject_type  text NOT NULL CHECK (subject_type IN ('farmer', 'organization', 'organization_member', 'member')),
  subject_id    uuid NOT NULL,
  subjects      jsonb NOT NULL CHECK (jsonb_typeof(subjects) = 'array' AND jsonb_array_length(subjects) BETWEEN 1 AND 20),   -- [{t, id, name}] บัญชีที่ขอลบในคำขอนี้ · ลบแล้วเอาชื่อออก
  reason        text CHECK (reason IS NULL OR char_length(reason) <= 300),
  status        text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'cancelled', 'done')),
  hold_note     text CHECK (hold_note IS NULL OR char_length(hold_note) BETWEEN 3 AND 300),                                    -- เรื่องค้างที่ส่วนกลางแจ้งเจ้าของบัญชี
  requested_at  timestamptz NOT NULL DEFAULT now(),
  due_at        timestamptz NOT NULL DEFAULT now() + interval '30 days',
  closed_at     timestamptz,
  closed_by     text,
  CONSTRAINT delete_request_closed CHECK ((status = 'waiting') = (closed_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS delete_request_once ON membership.delete_request (subject_type, subject_id) WHERE status = 'waiting';
CREATE INDEX IF NOT EXISTS delete_request_due ON membership.delete_request (due_at) WHERE status = 'waiting';

-- ---------------------------------------------------------------- 2. สถานะสมาชิก
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'member_status_check' AND conrelid = 'membership.member'::regclass AND pg_get_constraintdef(oid) LIKE '%closed%') THEN
    ALTER TABLE membership.member DROP CONSTRAINT IF EXISTS member_status_check;
    ALTER TABLE membership.member ADD CONSTRAINT member_status_check CHECK (status IN ('active', 'merged', 'closed'));
  END IF;
END $$;

-- ---------------------------------------------------------------- 3. ลบข้อมูลของบัญชีเดียว
/** p_keep_name ใช้กับนิติบุคคล: เก็บชื่อกิจการและเลขผู้เสียภาษีไว้กับเอกสารบัญชี แต่เข้าใช้ไม่ได้ */
CREATE OR REPLACE FUNCTION membership.erase_account(p_type text, p_id uuid, p_keep_name boolean DEFAULT false) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $fn$
DECLARE v_gone text := 'ผู้ใช้ที่ลบบัญชี'; v_member uuid; v_phones text[]; v_staff uuid;
BEGIN
  IF p_type NOT IN ('farmer', 'organization', 'organization_member', 'member') OR p_id IS NULL THEN RAISE EXCEPTION 'bad_subject'; END IF;
  IF NOT EXISTS (SELECT 1 FROM membership.delete_request r, jsonb_array_elements(r.subjects) s WHERE r.status = 'waiting' AND s->>'t' = p_type AND s->>'id' = p_id::text)
     AND NOT (p_type = 'organization_member' AND EXISTS (SELECT 1 FROM identity.organization_member m JOIN membership.delete_request r ON r.status = 'waiting', jsonb_array_elements(r.subjects) s WHERE m.member_id = p_id AND s->>'t' = 'organization' AND s->>'id' = m.org_id::text))
  THEN RAISE EXCEPTION 'no_request'; END IF;

  -- ช่องทางเข้าสู่ระบบ
  SELECT array_agg(value) INTO v_phones FROM authn.login_identity WHERE subject_type = p_type AND subject_id = p_id AND kind = 'phone';
  DELETE FROM authn.login_identity WHERE subject_type = p_type AND subject_id = p_id;
  DELETE FROM authn.otp_challenge o WHERE o.phone = ANY(COALESCE(v_phones, '{}')) AND NOT EXISTS (SELECT 1 FROM authn.login_identity l WHERE l.kind = 'phone' AND l.value = o.phone);
  IF p_type <> 'member' THEN
    UPDATE authn.recovery_code SET used_at = now() WHERE subject_type = p_type AND subject_id = p_id AND used_at IS NULL;
    INSERT INTO authn.legacy_claim (subject_type, subject_id, retired_at) VALUES (p_type, p_id, now()) ON CONFLICT (subject_type, subject_id) DO UPDATE SET retired_at = COALESCE(authn.legacy_claim.retired_at, now());
  END IF;

  -- ข้อมูลที่เจ้าของเก็บไว้เอง: สมุดร้านประจำ และผู้รับของที่บ้าน
  IF to_regclass('market.my_shop') IS NOT NULL THEN
    EXECUTE $q$UPDATE market.my_shop SET name = 'ลบแล้ว', phone = NULL, goods = NULL, note = NULL, province = NULL, archived_at = COALESCE(archived_at, now()), updated_at = now() WHERE buyer_type = $1 AND buyer_id = $2$q$ USING p_type, p_id;
  END IF;
  IF to_regclass('family.recipient') IS NOT NULL THEN
    EXECUTE $q$UPDATE family.recipient SET owner_name = $3, name = 'ลบแล้ว', relation = '-', phone = '+66200000000', address = 'ลบแล้ว', lat = 0, lng = 0, note = NULL, code_hash = NULL, diet_hash = NULL, status = 'removed', updated_at = now() WHERE owner_type = $1 AND owner_id = $2$q$ USING p_type, p_id, v_gone;
    IF to_regclass('family.diet') IS NOT NULL THEN EXECUTE $q$DELETE FROM family.diet d USING family.recipient r WHERE r.recipient_id = d.recipient_id AND r.owner_type = $1 AND r.owner_id = $2$q$ USING p_type, p_id; END IF;
  END IF;

  IF p_type = 'farmer' THEN
    IF to_regclass('dairy.line_link') IS NOT NULL THEN EXECUTE 'DELETE FROM dairy.line_link WHERE farmer_id = $1' USING p_id; END IF;
    UPDATE identity.farmer SET full_name = v_gone, phone = 'deleted:' || p_id, national_id_hash = 'deleted:' || p_id, farmbook_ref_id = NULL, auth_subject_id = NULL, farmer_group = NULL, produce_types = NULL, status = 'closed', updated_at = now() WHERE farmer_id = p_id;
  ELSIF p_type = 'organization_member' THEN
    UPDATE identity.organization_member SET full_name = v_gone, national_id_hash = 'deleted:' || p_id, auth_subject_id = NULL, status = 'Inactive' WHERE member_id = p_id;
  ELSIF p_type = 'organization' THEN
    FOR v_staff IN SELECT member_id FROM identity.organization_member WHERE org_id = p_id LOOP PERFORM membership.erase_account('organization_member', v_staff); END LOOP;
    UPDATE identity.organization_role SET status = 'Rejected' WHERE org_id = p_id AND status <> 'Rejected';
    UPDATE identity.organization SET auth_subject_id = NULL, notify_email = NULL, verified_badge = false, kyb_status = 'Rejected', updated_at = now(),
           org_name = CASE WHEN p_keep_name THEN org_name ELSE 'กิจการที่ลบบัญชี' END, tax_id = CASE WHEN p_keep_name THEN tax_id ELSE 'deleted:' || p_id END WHERE org_id = p_id;
  END IF;

  -- เลขสมาชิก: ปิดเมื่อไม่เหลือบัญชีของตนเองแล้ว
  IF p_type = 'member' THEN v_member := p_id;
  ELSE
    SELECT member_id INTO v_member FROM membership.member_account WHERE subject_type = p_type AND subject_id = p_id AND relation = 'self' AND ended_at IS NULL;
    UPDATE membership.member_account SET ended_at = now(), ended_by = 'account_delete' WHERE subject_type = p_type AND subject_id = p_id AND ended_at IS NULL;
  END IF;
  IF v_member IS NOT NULL AND NOT EXISTS (SELECT 1 FROM membership.member_account WHERE member_id = v_member AND relation = 'self' AND ended_at IS NULL) THEN
    IF NOT (p_type = 'organization' AND p_keep_name) THEN UPDATE membership.member SET display_name = v_gone WHERE member_id = v_member; END IF;
    UPDATE membership.member SET status = 'closed', phone = NULL, email = NULL, contact_name = NULL, updated_at = now() WHERE member_id = v_member AND status = 'active';
    DELETE FROM authn.login_identity WHERE subject_type = 'member' AND subject_id = v_member;
    UPDATE membership.contact SET note = NULL WHERE member_id = v_member AND note IS NOT NULL;
    UPDATE membership.follow_up SET next_action = NULL, next_action_at = NULL, closed_at = COALESCE(closed_at, now()), closed_reason = COALESCE(closed_reason, 'ลบบัญชี') WHERE member_id = v_member;
  END IF;
END $fn$;

-- ---------------------------------------------------------------- 4. สิทธิ์
REVOKE ALL ON FUNCTION membership.erase_account(text, uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION membership.erase_account(text, uuid, boolean) TO agrolink_app;
GRANT SELECT, INSERT, UPDATE ON membership.delete_request TO agrolink_app;
GRANT USAGE, SELECT ON SEQUENCE membership.delete_request_seq TO agrolink_app;

SELECT 'พร้อมใช้: ลบบัญชีผู้ใช้' AS result, (SELECT count(*) FROM membership.delete_request WHERE status = 'waiting') AS waiting;
