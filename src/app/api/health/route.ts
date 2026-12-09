import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export async function GET() {
  const release = process.env.RX_RELEASE_ID ?? "development";
  const headers = { "Cache-Control": "no-store" };
  try {
    // Parsing verifies the release's schema. WHERE false returns no clinical or account data.
    await prisma.$queryRaw`
      SELECT a.doctor_id, a.source, a.medium, a.campaign, a.practice_type, a.account_mode,
        a.registered_at, a.first_signin_at, a.onboarding_at, a.first_value_at, a.first_value_reported_at, a.visit_key,
        c.doctor_id, c.action_key, c.kind, c.occurred_at,
        m.route, m.metric, m.value, m.device, m.browser, m.area, m.account_mode, m.error_code,
        m.release, m.created_at, m.visit_key, m.source, m.campaign, m.user_role, m.practice_type, m.environment,
        p.source, p.campaign, p.from_date, p.to_date, p.amount, p.currency, p.created_by,
        s.payment_confirmed_at, s.paid_amount, s.paid_currency, t.client_request_id
      FROM clinic_acquisitions a, clinic_activities c, product_measurements m, acquisition_spend p,
        subscriptions s, treatment_plans t WHERE false
    `;
    const columns = await prisma.$queryRaw<Array<{ is_nullable: string }>>`
      SELECT is_nullable FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'treatment_plans' AND column_name = 'tooth_fdi'
    `;
    if (columns[0]?.is_nullable !== "YES") throw new Error("Whole-mouth treatment schema is not ready");
    await prisma.$queryRaw`SELECT s.fee, s.currency, f.treatment_session_id, f.payment_request_id FROM treatment_sessions s, finance_transactions f WHERE false`;
    await prisma.$queryRaw`SELECT t.pricing_mode, t.fee, t.currency, t.tooth_fdis, f.treatment_plan_id FROM treatment_plans t, finance_transactions f WHERE false`;
    await prisma.$queryRaw`SELECT t.diagnoses, t.diagnosis_notes, f.chart_id, f.region, f.diagnoses, f.notes FROM treatment_plans t, dental_tissue_findings f WHERE false`;
    return Response.json({ status: "ok", release }, { headers });
  } catch {
    return Response.json({ status: "not_ready", release }, { status: 503, headers });
  }
}
