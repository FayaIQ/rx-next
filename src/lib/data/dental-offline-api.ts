"use client";

import {
  rxApi,
  type TreatmentPlanDto,
  type TreatmentSessionDto,
} from "@/lib/api/rx-client";
import type { DentalChartDto } from "@/lib/dental/serializer";
import { mergeDentalTissueFindings, type DentalTissueFinding } from "@/lib/dental/tissue-regions";
import { getRxDb } from "@/lib/db/rx-db";
import { enqueueSyncItem } from "@/lib/sync/offline-store";
import { planIncludesTooth, treatmentPlanTeeth } from "@/lib/treatment/plan-teeth";
import { isTreatmentDiagnosis } from "@/lib/treatment/diagnoses";
import { processSyncQueue } from "@/lib/sync/sync-engine";

type ChartResponse = {
  patient: { id: number; name: string };
  chart: DentalChartDto;
};

export async function cacheDentalChartLocally(
  patientId: number,
  patientName: string,
  chart: DentalChartDto
) {
  const now = new Date().toISOString();
  await getRxDb().dental_charts.put({
    patientServerId: patientId,
    patientName,
    chart,
    synced: true,
    updatedAt: chart.updatedAt ?? now,
  });
}

export async function cacheTreatmentPlansLocally(
  patientId: number,
  plans: TreatmentPlanDto[]
) {
  const now = new Date().toISOString();
  await getRxDb().treatment_cache.put({
    patientServerId: patientId,
    plans: plans as unknown as Array<Record<string, unknown>>,
    synced: true,
    updatedAt: now,
  });
}

export async function fetchDentalChartOfflineFirst(
  patientId: number
): Promise<ChartResponse> {
  const cached = await getRxDb().dental_charts.get(patientId).catch(() => undefined);
  if (navigator.onLine && cached?.synced !== false) {
    try {
      const res = await rxApi.dental.getChart(patientId);
      await cacheDentalChartLocally(
        patientId,
        res.patient.name,
        res.chart
      );
      return res;
    } catch {
      // fall through
    }
  }

  if (cached) {
    return {
      patient: { id: patientId, name: cached.patientName },
      chart: {
        ...cached.chart,
        tissueFindings: cached.chart.tissueFindings ?? [],
        teeth: cached.chart.teeth.map((t) => ({
          ...t,
          statuses: t.statuses?.length ? t.statuses : [t.status],
          updatedAt: t.updatedAt ?? null,
        })),
      },
    };
  }

  if (navigator.onLine) {
    return rxApi.dental.getChart(patientId);
  }

  throw new Error("لا توجد بيانات طبلة محلية — اتصل بالإنترنت أولاً");
}

export async function saveDentalChartOffline(
  patientId: number,
  body: {
    notes?: string | null;
    teeth?: Array<{ toothFdi: number; status: string; statuses?: string[]; notes?: string | null }>;
    tissueFindings?: DentalTissueFinding[];
  }
) {
  const db = getRxDb();
  const existing = await db.dental_charts.get(patientId);
  if (navigator.onLine && existing?.synced !== false) {
    const res = await rxApi.dental.saveChart(patientId, body);
    await cacheDentalChartLocally(
      patientId,
      existing?.patientName ?? "المريض",
      res.chart
    );
    return res;
  }

  const now = new Date().toISOString();
  const chart: DentalChartDto = {
    id: existing?.chart.id ?? 0,
    patientId,
    doctorId: existing?.chart.doctorId ?? 0,
    notes: body.notes === undefined ? existing?.chart.notes ?? null : body.notes,
    updatedAt: now,
    tissueFindings: mergeDentalTissueFindings(existing?.chart.tissueFindings ?? [], body.tissueFindings ?? []),
    teeth: (body.teeth ?? existing?.chart.teeth ?? []).map((t) => ({
      toothFdi: t.toothFdi,
      status: t.status,
      statuses: t.statuses ?? [t.status],
      notes: t.notes ?? null,
      updatedAt: now,
    })),
  };

  await db.transaction("rw", [db.dental_charts, db.sync_queue], async () => {
    await db.dental_charts.put({
      patientServerId: patientId,
      patientName: existing?.patientName ?? "المريض",
      chart,
      synced: false,
      updatedAt: now,
    });
    await enqueueSyncItem({
      entity: "dental_chart",
      action: "update",
      payload: { patientId, ...body },
      localId: `dental-${patientId}`,
      serverId: patientId,
    });
  });
  void processSyncQueue();

  return { chart };
}

export async function fetchTreatmentPlansOfflineFirst(
  patientId: number,
  opts?: { toothFdi?: number | null }
): Promise<{ plans: TreatmentPlanDto[] }> {
  if (navigator.onLine) {
    try {
      const res = await rxApi.treatment.listPlans(patientId, opts);
      const cached = opts?.toothFdi !== undefined ? await getRxDb().treatment_cache.get(patientId) : null;
      const otherTeeth = (cached?.plans as unknown as TreatmentPlanDto[] | undefined)?.filter((plan) => !planIncludesTooth(plan, opts?.toothFdi ?? null)) ?? [];
      await cacheTreatmentPlansLocally(patientId, [...new Map([...otherTeeth, ...res.plans].map(plan => [plan.id, plan])).values()]);
      return res;
    } catch {
      // fall through
    }
  }

  const cached = await getRxDb().treatment_cache.get(patientId);
  if (cached) {
    let plans = cached.plans as unknown as TreatmentPlanDto[];
    if (opts?.toothFdi !== undefined) {
      plans = plans.filter((p) => planIncludesTooth(p, opts.toothFdi ?? null));
    }
    return { plans };
  }

  if (navigator.onLine) {
    return rxApi.treatment.listPlans(patientId, opts);
  }

  return { plans: [] };
}

async function patchLocalSession(
  patientId: number,
  sessionId: number,
  patch: Partial<TreatmentSessionDto>
) {
  const cached = await getRxDb().treatment_cache.get(patientId);
  if (!cached) return;
  const plans = cached.plans as unknown as TreatmentPlanDto[];
  const next = plans.map((plan) => ({
    ...plan,
    sessions: plan.sessions?.map((s) =>
      s.id === sessionId ? { ...s, ...patch } : s
    ),
  }));
  await getRxDb().treatment_cache.put({
    ...cached,
    plans: next as unknown as Array<Record<string, unknown>>,
    synced: false,
    updatedAt: new Date().toISOString(),
  });
}

export async function createTreatmentPlanOffline(
  patientId: number,
  body: Record<string, unknown>
) {
  if (!navigator.onLine && (body.billing || (Array.isArray(body.sessions) && body.sessions.some(s => s.billing)))) throw new Error("يتطلب تسجيل حساب العلاج اتصالاً بالإنترنت");
  body = { ...body, clientRequestId: body.clientRequestId ?? crypto.randomUUID() };
  if (navigator.onLine) {
    const res = await rxApi.treatment.createPlan(patientId, body);
    await cacheTreatmentPlansLocally(patientId, [
      ...(await fetchTreatmentPlansOfflineFirst(patientId)).plans.filter(
        (p) => p.id !== res.plan.id
      ),
      res.plan,
    ]);
    return res;
  }

  const localId = String(body.clientRequestId);
  const tempId = -Date.now();
  const now = new Date().toISOString();
  const toothFdis = treatmentPlanTeeth({ toothFdi: body.toothFdi == null ? null : Number(body.toothFdi), toothFdis: Array.isArray(body.toothFdis) ? body.toothFdis as number[] : undefined });
  const optimisticPlan: TreatmentPlanDto = {
    toothFdis,
    pricingMode: body.pricingMode === "plan" ? "plan" : "per_session",
    billing: undefined,
    id: tempId,
    doctorId: 0,
    patientId,
    toothFdi: body.toothFdi == null ? toothFdis[0] ?? null : Number(body.toothFdi),
    treatmentType: String(body.treatmentType),
    title: typeof body.title === "string" ? body.title : null,
    totalSessions:
      body.totalSessions != null ? Number(body.totalSessions) : null,
    status: "active",
    notes: typeof body.notes === "string" ? body.notes : null,
    diagnoses: Array.isArray(body.diagnoses) ? body.diagnoses.filter(isTreatmentDiagnosis) : [],
    diagnosisNotes: typeof body.diagnosisNotes === "string" ? body.diagnosisNotes.trim() || null : null,
    createdAt: now,
    updatedAt: now,
    sessions: [],
  };

  const cached = await fetchTreatmentPlansOfflineFirst(patientId);
  await cacheTreatmentPlansLocally(patientId, [
    ...cached.plans,
    optimisticPlan,
  ]);

  await enqueueSyncItem({
    entity: "treatment_plan",
    action: "create",
    payload: { patientId, ...body },
    localId,
    serverId: patientId,
  });
  void processSyncQueue();

  return { plan: optimisticPlan };
}

export async function updateTreatmentSessionOffline(
  sessionId: number,
  body: Record<string, unknown>
) {
  if (body.billing && !navigator.onLine) throw new Error("يتطلب تسجيل الدفعة اتصالاً بالإنترنت");
  if (navigator.onLine) {
    const res = await rxApi.treatment.updateSession(sessionId, body);
    const patientId = res.session.patientId;
    const cached = await getRxDb().treatment_cache.get(patientId);
    if (cached) {
      await patchLocalSession(patientId, sessionId, res.session);
      await getRxDb().treatment_cache.update(patientId, { synced: true });
    }
    return res;
  }

  const cached = await getRxDb().treatment_cache.toArray();
  let patientId: number | null = null;
  for (const entry of cached) {
    const plans = entry.plans as unknown as TreatmentPlanDto[];
    for (const plan of plans) {
      const session = plan.sessions?.find((s) => s.id === sessionId);
      if (session) {
        patientId = entry.patientServerId;
        await patchLocalSession(
          patientId,
          sessionId,
          body as Partial<TreatmentSessionDto>
        );
        break;
      }
    }
    if (patientId) break;
  }

  const localId = `session-${sessionId}`;
  await enqueueSyncItem({
    entity: "treatment_session",
    action: "update",
    payload: body,
    localId,
    serverId: sessionId,
  });
  void processSyncQueue();

  return {
    session: {
      id: sessionId,
      patientId: patientId ?? 0,
      ...body,
    } as TreatmentSessionDto,
  };
}
