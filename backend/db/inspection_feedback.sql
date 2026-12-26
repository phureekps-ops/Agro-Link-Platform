CREATE TABLE provincial.qc_job (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), requester uuid NOT NULL REFERENCES membership.member,
 role text NOT NULL CHECK(role IN ('buyer','seller','stall')), item text NOT NULL, place text NOT NULL,
 inspector uuid REFERENCES membership.member, assigned_by uuid, report text, result text, completed timestamptz,
 created timestamptz NOT NULL DEFAULT now(), CHECK(requester<>inspector)
);
CREATE TABLE provincial.qc_inspector (
 member uuid PRIMARY KEY REFERENCES membership.member, label text NOT NULL, specialty text NOT NULL,
 active boolean NOT NULL DEFAULT true, approved_by uuid NOT NULL
);
-- Rice requests remain in the originating module. Ignore demos, merged identities and incomplete reports.
CREATE VIEW provincial.qc_tasks AS
 SELECT j.id,j.requester,j.role,j.item,j.place,j.inspector,j.report,j.result,j.completed,j.created,'market'::text source
 FROM provincial.qc_job j
 UNION ALL
 SELECT q.request_id,m.member_id,q.requester_side,q.request_no||' · '||q.scope,
 q.inspection_location,n.member_id,COALESCE(q.result_note,q.result::text),q.result::text,q.completed_at,q.created_at,'rice'
 FROM procurement.inspection_request q
 JOIN membership.v_member m ON m.primary_type='organization' AND m.primary_id=q.requester_org_id
 JOIN membership.v_member n ON n.primary_type='organization' AND n.primary_id=q.inspector_org_id
 WHERE q.status='completed' AND q.completed_at IS NOT NULL AND m.status='active' AND n.status='active'
 AND NOT m.demo AND NOT n.demo AND m.member_id<>n.member_id;
CREATE TABLE provincial.qc_receipt (
 job uuid NOT NULL, buyer uuid NOT NULL REFERENCES membership.member, verified_by uuid NOT NULL,
 proof_ref text NOT NULL, verified_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(job,buyer)
);
CREATE TABLE provincial.qc_review (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),job uuid NOT NULL,reviewer uuid NOT NULL REFERENCES membership.member,
 service jsonb, accuracy smallint CHECK(accuracy BETWEEN 1 AND 5), comment text, followup text, transit boolean DEFAULT false,
 reply text, appeal text, flags text[] NOT NULL DEFAULT '{}',
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','approved','disputed','excluded')),
 decision text, created timestamptz NOT NULL DEFAULT now(), updated timestamptz NOT NULL DEFAULT now(),
 UNIQUE(job,reviewer), CHECK(service IS NOT NULL OR accuracy IS NOT NULL)
);
CREATE TABLE provincial.qc_media (
 review uuid NOT NULL REFERENCES provincial.qc_review, stage text NOT NULL, mime text NOT NULL,
 content bytea NOT NULL CHECK(octet_length(content) BETWEEN 50 AND 3200000), PRIMARY KEY(review,stage)
);
CREATE TABLE provincial.qc_history (
 review uuid NOT NULL REFERENCES provincial.qc_review, actor uuid NOT NULL, event text NOT NULL, note text,
 at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT,INSERT,UPDATE ON provincial.qc_review,provincial.qc_inspector,provincial.qc_job TO agrolink_app;
GRANT SELECT,INSERT ON provincial.qc_receipt,provincial.qc_history,provincial.qc_media TO agrolink_app;
GRANT SELECT ON provincial.qc_tasks TO agrolink_app;