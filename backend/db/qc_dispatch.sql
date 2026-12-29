CREATE TABLE provincial.qc_roster (
 member uuid PRIMARY KEY REFERENCES provincial.qc_inspector(member),
 markets text[] NOT NULL, skills text[] NOT NULL, ready_until timestamptz, changed_by uuid NOT NULL
);
CREATE TABLE provincial.qc_pass (
 job uuid REFERENCES provincial.qc_job, member uuid REFERENCES provincial.qc_inspector(member),
 created timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(job,member)
);
CREATE TABLE provincial.qc_fee (
 job uuid PRIMARY KEY REFERENCES provincial.qc_job,
 amount int NOT NULL CHECK(amount IN (100,200,300)), account text NOT NULL, payee text NOT NULL,
 reference text, paid_at timestamptz, verified_by uuid, note text,
 CHECK(paid_at IS NULL OR (reference IS NOT NULL AND verified_by IS NOT NULL))
);
CREATE UNIQUE INDEX qc_receipt_unique ON provincial.qc_fee(reference) WHERE paid_at IS NOT NULL;
GRANT SELECT,INSERT,UPDATE ON provincial.qc_roster,provincial.qc_fee TO agrolink_app;
GRANT SELECT,INSERT ON provincial.qc_pass TO agrolink_app;