// Creates ordinary clinic records from an accepted snapshot. No billing services are invoked.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { promisify } = require("node:util");
const gzip = promisify(require("node:zlib").gzip);
const { existingClinical, persistedStats, existingRows, assertExistingRowsUnchanged } = require("./import.cjs");

async function materialize(db, { doctorId, protectedDoctorId, sourceSha256, backupDirectory, apply = false, progress = () => {}, failAfterPatients = false, originalAccount = false, expectedPhone }) {
  assert(Number.isSafeInteger(protectedDoctorId) && protectedDoctorId > 0);
  assert(Number.isSafeInteger(doctorId) && doctorId > 0 );
  assert(/^[a-f0-9]{64}$/.test(sourceSha256));
  const save = async (name, value) => {
    await fs.mkdir(backupDirectory, { recursive: true, mode: 0o700 });
    await fs.chmod(backupDirectory, 0o700);
    const f = await fs.open(path.join(backupDirectory, name), "wx", 0o600);
    try {
      const contents = JSON.stringify(value);
      await f.writeFile(name.endsWith(".gz") ? await gzip(contents) : contents);
      await f.sync();
    } finally { await f.close(); }
  };
  await db.query("BEGIN"); let transaction = true;
  try {
    await db.query("SET LOCAL TIME ZONE 'UTC'");
    await db.query("SET LOCAL statement_timeout='180s'");
    await db.query("SET LOCAL lock_timeout='5s'");
    const target = (await db.query("SELECT u.type,u.active_session_id,u.phone_number,a.account_mode FROM users u LEFT JOIN clinic_acquisitions a ON a.doctor_id=u.id WHERE u.id=$1 FOR UPDATE OF u", [doctorId])).rows[0];
    require("./target-guard.cjs").assertTarget(target,{doctorId,protectedDoctorId,expectedPhone,originalAccount});
    assert(!["+9647000000000", "+9647000000001"].includes(target.phone_number));
    const batch = (await db.query("SELECT * FROM legacy_import_batches WHERE doctor_id=$1 AND source_sha256=$2 AND status IN ('staged','complete') FOR UPDATE", [doctorId, sourceSha256])).rows[0];
    assert(batch, "Completed snapshot was not found");
    if (batch.native_completed_at) {
      await db.query("ROLLBACK"); transaction = false;
      return { replayed: true, doctorId, batchId: String(batch.id), counts: batch.native_counts };
    }
    assert.equal(batch.metadata.approval?.count ?? 0, batch.stats.states.review, "All flagged rows must be explicitly accepted first");
    const baseBatchId = batch.metadata.baseBatchId ?? null;
    if (baseBatchId !== null) {
      assert(originalAccount && /^[1-9]\d*$/.test(baseBatchId));
      assert((await db.query(
        "SELECT 1 FROM legacy_import_batches WHERE id=$1 AND doctor_id=$2 AND id<$3 AND status='complete' AND native_completed_at IS NOT NULL",
        [baseBatchId,doctorId,batch.id]
      )).rowCount, "A completed earlier snapshot is required for this clinic");
    }
    const rawBefore = await persistedStats(db, batch.id, doctorId);
    const before = await existingClinical(db, doctorId);
    const originalRows = originalAccount ? await existingRows(db,doctorId) : {};
    if (!originalAccount) for (const table of ["patients", "prescriptions", "appointments", "patient_visits", "medicines", "medicine_presets", "patient_fields"]) assert.equal(before[table].count, 0, "Rehearsal target must start empty; existing records will never be overwritten");
    const expected = Object.fromEntries(Object.entries(batch.stats.entities).map(([k, v]) => [k, v.ready + v.review]));
    if (!apply) { await db.query("ROLLBACK"); transaction = false; return { dryRun: true, doctorId, expected }; }
    assert(backupDirectory);
    await save(baseBatchId ? "before.json.gz" : "before.json", { doctorId, batchId: String(batch.id), sourceSha256, before, rawBefore, originalRows });
    assert.equal(batch.metadata.enumMaps.Sex["1"], "Male");
    assert.equal(batch.metadata.enumMaps.Sex["2"], "Female");
    assert.equal(batch.metadata.enumMaps.DurationUnit["1"], "Day");
    assert.equal(batch.metadata.enumMaps.RelationToMeal["1"], "AfterMeal");
    assert.equal(batch.metadata.enumMaps.RelationToMeal["2"], "BeforeMeal");
    await db.query(`CREATE TEMP TABLE import_records ON COMMIT DROP AS
      SELECT entity,source_id,source_patient_id,source_visit_id,source_date,display_name,presentation->'fields' AS f,presentation->>'noteText' AS note
      FROM legacy_clinical_records WHERE doctor_id=$1 AND batch_id=$2 AND source_deleted=false`, [doctorId, batch.id]);
    await db.query(`CREATE INDEX ON import_records(entity,source_id);
      CREATE INDEX ON import_records(entity,source_patient_id);
      CREATE INDEX ON import_records(entity,source_visit_id);`);
    await db.query(`
      CREATE TEMP TABLE inherited_links ON COMMIT DROP AS
      WITH RECURSIVE lineage AS (
        SELECT id, metadata FROM legacy_import_batches WHERE id=$2 AND doctor_id=$1
        UNION ALL
        SELECT b.id, b.metadata FROM legacy_import_batches b JOIN lineage c ON
          b.id::text=c.metadata->>'baseBatchId' AND b.id<c.id
        WHERE b.doctor_id=$1 AND b.status='complete' AND b.native_completed_at IS NOT NULL
      )
      SELECT DISTINCT ON (l.source_entity,l.source_id,l.target_table) l.source_entity,l.source_id,l.target_table,l.target_id
      FROM legacy_native_links l JOIN lineage b ON b.id=l.batch_id
      WHERE l.doctor_id=$1
      ORDER BY l.source_entity,l.source_id,l.target_table,l.batch_id DESC`, [doctorId,baseBatchId]);
    await db.query(`
      CREATE UNIQUE INDEX ON inherited_links(target_table,source_id);
      DELETE FROM import_records r USING inherited_links l
      WHERE l.source_entity=r.entity AND l.source_id=r.source_id AND l.target_table=CASE r.entity
        WHEN 'Patients' THEN 'patients' WHEN 'Visits' THEN 'patient_visits'
        WHEN 'PrescribedDrugs' THEN 'prescription_items' WHEN 'Appointments' THEN 'appointments'
      END;`);
    const clinicalToInsert = Object.fromEntries((await db.query(`
      SELECT entity,count(*)::int n FROM import_records
      WHERE entity IN ('Patients','Visits','PrescribedDrugs','Appointments') GROUP BY entity
    `)).rows.map(({entity,n})=>[entity,n]));
    if (originalAccount) {
      const collisions = (await db.query(`
        WITH existing AS MATERIALIZED (
          SELECT p.birthdate::text AS birthdate,
            lower(regexp_replace(translate(btrim(p.name,'| '),'أإآٱ','اااا'),'[ً-ٟـ[:space:]]+','','g')) AS name,
            nullif(regexp_replace(regexp_replace(p.phone,'[^0-9]','','g'),'^(00964|964|0+)',''),'') AS phone,
            ARRAY(SELECT v.value FROM patient_field_values v JOIN patient_fields f ON f.id=v.patient_field_id
                  WHERE v.patient_id=p.id AND f.doctor_id=$1 AND f.name='رقم الملف' AND nullif(btrim(v.value),'') IS NOT NULL) AS file_numbers
          FROM patients p WHERE p.doctor_id=$1
        ), incoming AS MATERIALIZED (
          SELECT lower(regexp_replace(translate(btrim(r.display_name,'| '),'أإآٱ','اااا'),'[ً-ٟـ[:space:]]+','','g')) AS name,
            nullif(regexp_replace(regexp_replace(r.f->>'PersonalInformation_PhoneNumber','[^0-9]','','g'),'^(00964|964|0+)',''),'') AS phone,
            nullif(btrim(r.f->>'Mrn'),'') AS file_number,
            left(r.f->>'PersonalInformation_Birthdate',10) AS birthdate
          FROM import_records r WHERE entity='Patients'
        )
        SELECT count(*)::int AS n FROM incoming i JOIN existing p ON
          i.phone=p.phone OR i.file_number=ANY(p.file_numbers) OR
          (i.name=p.name AND NOT COALESCE(
            $2::boolean AND i.birthdate BETWEEN '1900-01-01' AND $3 AND i.birthdate<>p.birthdate
            AND i.file_number IS NOT NULL AND cardinality(p.file_numbers)>0 AND NOT (i.file_number=ANY(p.file_numbers)), false
          ))`, [doctorId,!!baseBatchId,String(batch.source_created_at).slice(0,10)])).rows[0].n;
      assert.equal(collisions,0,"Possible existing patient matches need review; no automatic merge allowed");
    }
    await db.query("SELECT pg_advisory_xact_lock($1::bigint)", [doctorId]);
    const numberOffset=Number((await db.query('SELECT coalesce(max(prescription_number),0)::int AS n FROM prescriptions WHERE doctor_id=$1',[doctorId])).rows[0].n);
    await db.query(`CREATE OR REPLACE FUNCTION pg_temp.original_utc(t text) RETURNS timestamp LANGUAGE sql IMMUTABLE AS $$
      SELECT ((left(t,19)::timestamp AT TIME ZONE 'Asia/Baghdad') AT TIME ZONE 'UTC') $$;
      CREATE OR REPLACE FUNCTION pg_temp.original_dose(f jsonb) RETURNS text LANGUAGE sql IMMUTABLE AS $$
      SELECT nullif(trim(concat_ws(' ',nullif(f->>'Dose',''),nullif(f->>'DoseUnit',''))),'') $$;
      CREATE OR REPLACE FUNCTION pg_temp.original_frequency(f jsonb) RETURNS text LANGUAGE sql IMMUTABLE AS $$
      SELECT CASE WHEN f->>'FrequencyStart' ~ '^[0-9.]+$' AND f->>'FrequencyEnd' ~ '^[0-9.]+$'
      AND (f->>'FrequencyStart')::numeric>0 AND (f->>'FrequencyEnd')::numeric>0
      THEN (f->>'FrequencyStart') || ' × ' || (f->>'FrequencyEnd') END $$;
      CREATE OR REPLACE FUNCTION pg_temp.original_period(f jsonb) RETURNS text LANGUAGE sql IMMUTABLE AS $$
      SELECT CASE WHEN nullif(f->>'Duration','') IS NULL THEN NULL WHEN f->>'DurationUnit'='1' THEN (f->>'Duration')||' يوم'
      WHEN f->>'DurationUnit' IS NULL THEN f->>'Duration' END $$;
      CREATE OR REPLACE FUNCTION pg_temp.original_timing(f jsonb) RETURNS text LANGUAGE sql IMMUTABLE AS $$
      SELECT CASE f->>'RelationToMeal' WHEN '1' THEN 'بعد الطعام' WHEN '2' THEN 'قبل الطعام' END $$;`);
    await db.query(`CREATE TEMP TABLE import_patients ON COMMIT DROP AS SELECT source_id,nextval(pg_get_serial_sequence('patients','id')) AS target_id,f,source_date,display_name FROM import_records WHERE entity='Patients';
      CREATE UNIQUE INDEX ON import_patients(source_id);`);
    await db.query(`INSERT INTO patients(id,doctor_id,name,gender,birthdate,phone,allergies,current_medications,created_at,updated_at)
      SELECT p.target_id,$1,ltrim(p.display_name,'| '),CASE p.f->>'PersonalInformation_Sex' WHEN '1' THEN 'male' WHEN '2' THEN 'female' ELSE 'unknown' END,
      CASE WHEN left(p.f->>'PersonalInformation_Birthdate',10)<=$2 THEN left(p.f->>'PersonalInformation_Birthdate',10)::date END,
      CASE WHEN NOT (r.review_reasons ?| array['phone_placeholder','phone_format']) THEN nullif(p.f->>'PersonalInformation_PhoneNumber','') END,
      nullif(p.f->>'Allergies',''),nullif(p.f->>'ChronicDrugs',''),pg_temp.original_utc(p.source_date),NULL
      FROM import_patients p JOIN legacy_clinical_records r ON r.doctor_id=$1 AND r.batch_id=$3 AND r.entity='Patients' AND r.source_id=p.source_id`, [doctorId, String(batch.source_created_at).slice(0, 10), batch.id]);
    if (failAfterPatients) throw new Error("Intentional native rollback test");
    progress({ stage: "patients", records: expected.Patients });
    await db.query(`CREATE TEMP TABLE mapped_patients ON COMMIT DROP AS
        SELECT source_id,target_id FROM import_patients
        UNION ALL SELECT l.source_id,l.target_id FROM inherited_links l JOIN patients p ON p.id=l.target_id AND p.doctor_id=$1 WHERE l.target_table='patients'`, [doctorId]);
    await db.query(`CREATE UNIQUE INDEX ON mapped_patients(source_id);
      CREATE TEMP TABLE import_visits ON COMMIT DROP AS SELECT s.*,p.target_id AS patient_id,nextval(pg_get_serial_sequence('patient_visits','id')) AS target_id FROM import_records s JOIN mapped_patients p ON p.source_id=s.source_patient_id WHERE s.entity='Visits';
      CREATE UNIQUE INDEX ON import_visits(source_id);
    `);
    await db.query(`CREATE TEMP TABLE mapped_visits ON COMMIT DROP AS
        SELECT source_id,source_date,patient_id,f FROM import_visits
        UNION ALL SELECT l.source_id,v.visit_date::text,v.patient_id,'{}'::jsonb FROM inherited_links l
        JOIN patient_visits v ON v.id=l.target_id AND v.doctor_id=$1 WHERE l.target_table='patient_visits'`, [doctorId]);
    await db.query(`CREATE UNIQUE INDEX ON mapped_visits(source_id);
      CREATE TEMP TABLE import_prescriptions ON COMMIT DROP AS SELECT v.*,nextval(pg_get_serial_sequence('prescriptions','id')) AS prescription_id,
      row_number() OVER(ORDER BY v.source_date,v.source_id::bigint)::int AS number FROM mapped_visits v
      WHERE EXISTS(SELECT 1 FROM import_records d WHERE d.entity='PrescribedDrugs' AND d.source_visit_id=v.source_id)
      AND NOT EXISTS(SELECT 1 FROM inherited_links l WHERE l.target_table='prescriptions' AND l.source_id=v.source_id);
      CREATE UNIQUE INDEX ON import_prescriptions(source_id);`);
    await db.query(`INSERT INTO prescriptions(id,doctor_id,patient_id,prescription_date,diagnosis,consultation_fee,consultation_fee_waived,consultation_currency,client_request_id,prescription_number,additional_info,created_at,updated_at)
      SELECT prescription_id,$1,patient_id,left(source_date,10)::date,nullif(f->>'DiagnosisHandwrittenText',''),0,false,'IQD',
      'history:'||$2||':visit:'||source_id,(number+$3::int),jsonb_build_object('documentKind','prescription'),pg_temp.original_utc(source_date),NULL FROM import_prescriptions`, [doctorId, String(batch.id), numberOffset]);
    await db.query(`CREATE TEMP TABLE mapped_prescriptions ON COMMIT DROP AS
      SELECT source_id,prescription_id,source_date FROM import_prescriptions
      UNION ALL SELECT l.source_id,p.id,p.prescription_date::date::text FROM inherited_links l
      JOIN prescriptions p ON p.id=l.target_id AND p.doctor_id=$1 WHERE l.target_table='prescriptions'`, [doctorId]);
    await db.query(`CREATE UNIQUE INDEX ON mapped_prescriptions(source_id);
      CREATE TEMP TABLE import_items ON COMMIT DROP AS SELECT d.*,p.prescription_id,nextval(pg_get_serial_sequence('prescription_items','id')) AS target_id,p.source_date AS visit_date
      FROM import_records d JOIN mapped_prescriptions p ON p.source_id=d.source_visit_id WHERE d.entity='PrescribedDrugs';
      INSERT INTO prescription_items(id,prescription_id,name,type,dosage,quantity,period,time_of_use,notes,created_at,updated_at)
      SELECT target_id,prescription_id,f->>'DrugName',nullif(f->>'DosageForm',''),pg_temp.original_dose(f),pg_temp.original_frequency(f),pg_temp.original_period(f),nullif(concat_ws(' — ',pg_temp.original_timing(f),nullif(f->>'Notes','')),''),nullif(f->>'Notes',''),pg_temp.original_utc(visit_date),NULL FROM import_items;`);
    progress({ stage: "prescriptions", records: expected.PrescribedDrugs });
    await db.query(`CREATE TEMP TABLE import_appointments ON COMMIT DROP AS SELECT a.*,p.target_id AS patient_id,nextval(pg_get_serial_sequence('appointments','id')) AS target_id FROM import_records a JOIN mapped_patients p ON p.source_id=a.source_patient_id WHERE a.entity='Appointments';
      CREATE UNIQUE INDEX ON import_appointments(source_id);`);
    await db.query(`INSERT INTO appointments(id,doctor_id,patient_id,appointment_datetime,booking_date,notes,status,visit_status,time_unknown,created_at,updated_at)
      SELECT target_id,$1,patient_id,pg_temp.original_utc(left(source_date,10)||'T'||coalesce(nullif(f->>'TimeFrom',''),'00:00:00')),left(source_date,10)::date,
      nullif(f->>'Notes',''),false,'archived',nullif(f->>'TimeFrom','') IS NULL,pg_temp.original_utc(f->>'CreateDate'),NULL FROM import_appointments`, [doctorId]);
    await db.query(`CREATE TEMP TABLE mapped_appointments ON COMMIT DROP AS
      SELECT source_id,target_id FROM import_appointments
      UNION ALL SELECT l.source_id,a.id FROM inherited_links l JOIN appointments a ON a.id=l.target_id AND a.doctor_id=$1 WHERE l.target_table='appointments'`, [doctorId]);
    await db.query(`INSERT INTO patient_visits(id,doctor_id,patient_id,visit_date,summary,notes,appointment_id,prescription_id,client_request_id,created_at,updated_at)
      SELECT v.target_id,$1,v.patient_id,left(v.source_date,10)::date,'زيارة طبية',nullif(v.note,''),a.target_id,p.prescription_id,
      'history:'||$2||':visit:'||v.source_id,pg_temp.original_utc(v.f->>'CreateDate'),NULL
      FROM import_visits v LEFT JOIN mapped_prescriptions p ON p.source_id=v.source_id LEFT JOIN mapped_appointments a ON a.source_id=v.f->>'SourceAppointmentId'`, [doctorId, String(batch.id)]);
    const includesCatalog = Object.hasOwn(expected, "DrugCatalog");
    if (includesCatalog) {
      await db.query(`CREATE OR REPLACE FUNCTION pg_temp.medicine_key(VARIADIC fields text[]) RETURNS text[] IMMUTABLE LANGUAGE sql AS $$
        SELECT ARRAY(SELECT lower(btrim(regexp_replace(field,'[[:space:]]+',' ','g'))) FROM unnest(fields) AS field)
      $$;`);
      await db.query(`
        CREATE TEMP TABLE import_medicine_variants ON COMMIT DROP AS
        SELECT entity,source_id,source_date,btrim(f->>'DrugName') AS name,coalesce(f->>'DosageForm','') AS type,
          coalesce(CASE WHEN entity='DrugCatalog' THEN nullif(btrim(concat_ws(' ',f->>'Dose',f->>'Unit')),'')
                        ELSE pg_temp.original_dose(f) END,'') AS dosage,
          coalesce(pg_temp.original_frequency(f),'') AS quantity,coalesce(pg_temp.original_period(f),'') AS period,
          coalesce(pg_temp.original_timing(f),'') AS time_of_use,pg_temp.original_utc(f->>'CreateDate') AS created_at
        FROM import_records WHERE entity IN ('DrugTemplates','DrugCatalog');`);
      await db.query(`
        CREATE TEMP TABLE import_medicines ON COMMIT DROP AS
        WITH own AS MATERIALIZED (
          SELECT pg_temp.medicine_key(name,type,dosage) AS variant,
            pg_temp.medicine_key(name,type,dosage,quantity,period,time_of_use) AS preset
          FROM medicines WHERE doctor_id=$1
        ), templates AS MATERIALIZED (
          SELECT DISTINCT ON (pg_temp.medicine_key(name,type,dosage,quantity,period,time_of_use)) *
          FROM import_medicine_variants d
          WHERE entity='DrugTemplates' AND NOT EXISTS(
            SELECT 1 FROM own WHERE preset=pg_temp.medicine_key(d.name,d.type,d.dosage,d.quantity,d.period,d.time_of_use)
          )
          ORDER BY pg_temp.medicine_key(name,type,dosage,quantity,period,time_of_use),source_id::bigint
        ), claimed_variants AS MATERIALIZED (
          SELECT variant FROM own
          UNION SELECT pg_temp.medicine_key(name,type,dosage) FROM templates
        ), catalog AS (
          SELECT DISTINCT ON (pg_temp.medicine_key(name,type,dosage)) *
          FROM import_medicine_variants d
          WHERE entity='DrugCatalog' AND NOT EXISTS(
            SELECT 1 FROM claimed_variants WHERE variant=pg_temp.medicine_key(d.name,d.type,d.dosage)
          )
          ORDER BY pg_temp.medicine_key(name,type,dosage),source_id::bigint
        )
        SELECT d.*,nextval(pg_get_serial_sequence('medicines','id')) AS target_id
        FROM (SELECT * FROM templates UNION ALL SELECT * FROM catalog) d;`, [doctorId]);
      await db.query(`INSERT INTO medicines(id,doctor_id,name,type,dosage,quantity,period,time_of_use,created_at,updated_at,imported_catalog_entry)
        SELECT target_id,$1,name,type,dosage,quantity,period,time_of_use,created_at,NULL,entity='DrugCatalog'
        FROM import_medicines`, [doctorId]);
    } else {
      await db.query(`CREATE TEMP TABLE import_medicines ON COMMIT DROP AS SELECT d.*,nextval(pg_get_serial_sequence('medicines','id')) AS target_id FROM import_records d WHERE entity='DrugTemplates'`);
      await db.query(`INSERT INTO medicines(id,doctor_id,name,type,dosage,quantity,period,time_of_use,created_at,updated_at)
        SELECT target_id,$1,f->>'DrugName',coalesce(f->>'DosageForm',''),coalesce(pg_temp.original_dose(f),''),coalesce(pg_temp.original_frequency(f),''),coalesce(pg_temp.original_period(f),''),coalesce(pg_temp.original_timing(f),''),pg_temp.original_utc(f->>'CreateDate'),NULL FROM import_medicines`, [doctorId]);
    }
    // Extra personal fields use native field/value tables; long clinical notes remain in the linked medical history.
    const fieldDefs = [["Mrn", "رقم الملف"], ["PersonalInformation_Address", "العنوان"], ["PersonalInformation_Occupation", "المهنة"], ["PersonalInformation_NationalId", "رقم الهوية"]];
    for (const [key, label] of fieldDefs) {
      const existingField=(await db.query("SELECT id FROM patient_fields WHERE doctor_id=$1 AND name=$2 AND is_personal=true AND is_active=true",[doctorId,label])).rows;
      assert(existingField.length<=1,"Ambiguous personal field; manual review required");
      const id = existingField[0]?.id ?? (await db.query("INSERT INTO patient_fields(doctor_id,name,size,is_active,is_personal,is_printable,created_at) VALUES($1,$2,'medium',true,true,false,CURRENT_TIMESTAMP) RETURNING id", [doctorId, label])).rows[0].id;
      await db.query("INSERT INTO patient_field_values(patient_id,patient_field_id,value,created_at) SELECT target_id,$1,f->>$2,pg_temp.original_utc(source_date) FROM import_patients WHERE nullif(f->>$2,'') IS NOT NULL AND length(f->>$2)<=255", [id, key]);
    }
    for (const [temp, sourceEntity, targetTable, id] of [["import_patients", "Patients", "patients", "target_id"], ["import_visits", "Visits", "patient_visits", "target_id"], ["import_prescriptions", "Visits", "prescriptions", "prescription_id"], ["import_items", "PrescribedDrugs", "prescription_items", "target_id"], ["import_appointments", "Appointments", "appointments", "target_id"]]) {
      await db.query(`INSERT INTO legacy_native_links(doctor_id,batch_id,source_entity,source_id,target_table,target_id) SELECT $1,$2,$3,source_id,$4,${id} FROM ${temp}`, [doctorId, batch.id, sourceEntity, targetTable]);
    }
    await db.query(`INSERT INTO legacy_native_links(doctor_id,batch_id,source_entity,source_id,target_table,target_id)
      SELECT $1,$2,entity,source_id,'medicines',target_id FROM import_medicines`, [doctorId,batch.id]);
    const importedMedicineCounts = Object.fromEntries((await db.query(
      "SELECT entity,count(*)::int AS n FROM import_medicines GROUP BY entity"
    )).rows.map(({entity,n}) => [entity,n]));
    const importedPrescriptionCount=Number((await db.query('SELECT count(*)::int AS n FROM import_prescriptions')).rows[0].n);
    const numberConflicts=Number((await db.query('SELECT count(*)::int AS n FROM import_prescriptions i JOIN prescriptions p ON p.doctor_id=$1 AND p.prescription_number=i.number+$2::int AND p.id<>i.prescription_id',[doctorId,numberOffset])).rows[0].n);
    assert.equal(numberConflicts,0,"Concurrent prescription numbering changed; retry without overwriting records");
    const counts = (await existingClinical(db, doctorId));
    assert.equal(counts.prescriptions.count,before.prescriptions.count+importedPrescriptionCount);
    assert.equal(counts.patients.count, before.patients.count + (clinicalToInsert.Patients ?? 0));
    assert.equal(counts.patient_visits.count, before.patient_visits.count + (clinicalToInsert.Visits ?? 0));
    assert.equal(counts.appointments.count, before.appointments.count + (clinicalToInsert.Appointments ?? 0));
    assert.equal(counts.prescription_items.count, before.prescription_items.count + (clinicalToInsert.PrescribedDrugs ?? 0));
    assert.equal(counts.medicines.count, before.medicines.count + Object.values(importedMedicineCounts).reduce((sum,n) => sum+n,0));
    if (!includesCatalog) assert.equal(importedMedicineCounts.DrugTemplates ?? 0,expected.DrugTemplates ?? 0);
    await assertExistingRowsUnchanged(db,originalRows);
    assert.deepEqual(counts.finance_transactions, before.finance_transactions, "Financial ledger changed");
    assert.deepEqual(await persistedStats(db, batch.id, doctorId), rawBefore, "Original snapshot changed");
    const totals = Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, v.count]));
    await db.query("UPDATE legacy_import_batches SET status='complete',native_completed_at=CURRENT_TIMESTAMP,native_counts=$3 WHERE id=$1 AND doctor_id=$2", [batch.id, doctorId, JSON.stringify(totals)]);
    await save("verified.json", { doctorId, batchId: String(batch.id), counts: totals, clinicalToInsert, importedMedicineCounts, noFinancialChanges: true, rawSnapshotUnchanged: true });
    await db.query("COMMIT"); transaction = false;
    await save("result.json", { doctorId, batchId: String(batch.id), counts: totals, importedMedicineCounts, committedAt: new Date().toISOString() });
    return { doctorId, batchId: String(batch.id), counts: totals, importedMedicineCounts };
  } catch (error) { if (transaction) await db.query("ROLLBACK"); throw error; }
}
module.exports = { materialize };
