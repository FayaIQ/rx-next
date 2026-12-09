"use client";

import { SessionBillingButton, useInvalidateBilling } from "@/components/finances/session-billing";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { Check, ChevronDown, Plus, Trash2 } from "lucide-react";
import { v4 as uuidv4 } from "uuid";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { rxApi, type TreatmentPlanDto } from "@/lib/api/rx-client";
import {
  fetchTreatmentPlansOfflineFirst,
  updateTreatmentSessionOffline,
  createTreatmentPlanOffline,
} from "@/lib/data/dental-offline-api";
import {
  TREATMENT_TEMPLATES,
  buildSessionsFromTemplate,
} from "@/lib/treatment/templates";
import {
  TREATMENT_TYPES,
  defaultSessionsForType,
  todayDateKey,
  treatmentTypeFitsScope,
  type TreatmentTypeId,
} from "@/lib/treatment/constants";
import { cn } from "@/lib/utils";
import { CompleteSessionNoteDialog } from "@/components/treatment/complete-session-note-dialog";
import { useLocale, type TranslateFn } from "@/i18n/locale-provider";
import { tTreatmentTemplate, tTreatmentType, tTreatmentTarget } from "@/lib/i18n-labels";
import { sessionTimeInput } from "@/lib/treatment/session-datetime";
import { treatmentPlanCreateSchema } from "@/lib/validations/treatment";
import { planIncludesTooth } from "@/lib/treatment/plan-teeth";
import {
  TreatmentPlanDiagnosisFields,
  TreatmentPlanDiagnosisSummary,
  type DiagnosisDraft,
} from "@/components/dental/treatment-plan-diagnoses";

type Props = {
  patientId: number;
  toothFdi: number | null;
  toothFdis?: number[];
};

export function ToothSessionsPanel({ patientId, toothFdi, toothFdis }: Props) {
  const { t } = useLocale();
  const wholeMouth = toothFdi === null;
  const invalidateBilling = useInvalidateBilling();
  const queryClient = useQueryClient();
  const [showNewPlan, setShowNewPlan] = useState(false);
  const [diagnosisDraft, setDiagnosisDraft] = useState<DiagnosisDraft>({ diagnoses: [], diagnosisNotes: "" });
  const [treatmentType, setTreatmentType] =
    useState<TreatmentTypeId>(wholeMouth ? "full_mouth_cleaning" : "root_canal");
  const [totalSessions, setTotalSessions] = useState(wholeMouth ? 1 : 3);
  const [sessionTime, setSessionTime] = useState("");
  const [initialFee, setInitialFee] = useState("");
  const [initialPaid, setInitialPaid] = useState("");
  const [pricingMode, setPricingMode] = useState<"plan" | "per_session">("plan");
  const [sessionFees, setSessionFees] = useState<string[]>([]);
  const [sessionPayments, setSessionPayments] = useState<string[]>([]);
  const [sessionPaymentIds, setSessionPaymentIds] = useState<string[]>([]);
  const [planCurrency, setPlanCurrency] = useState("IQD");
  const [planRequestId, setPlanRequestId] = useState("");
  const [initialPaymentId, setInitialPaymentId] = useState("");
  const [selectedTemplate, setSelectedTemplate] = useState(
    wholeMouth ? "" : TREATMENT_TEMPLATES[0].id
  );
  const [completingSession, setCompletingSession] = useState<{
    id: number;
    title: string;
    subtitle: string;
  } | null>(null);

  const queryKey = ["treatment-plans", patientId, toothFdis ? "selection" : toothFdi];

  const { data, isLoading } = useQuery({
    queryKey,
    networkMode: "always",
    queryFn: () => fetchTreatmentPlansOfflineFirst(patientId, toothFdis ? undefined : { toothFdi }),
  });

  const plans = (data?.plans ?? []).filter(plan => !toothFdis || toothFdis.some(tooth => planIncludesTooth(plan, tooth)));

  const invalidate = () => {
    invalidateBilling();
    queryClient.invalidateQueries({ queryKey: ["treatment-plans", patientId] });
    queryClient.invalidateQueries({ queryKey: ["treatment-sessions-today"] });
    queryClient.invalidateQueries({ queryKey: ["appointments"] });
    queryClient.invalidateQueries({ queryKey: ["doctor-queue"] });
  };

  const createPlanMutation = useMutation({
    networkMode: "always",
    mutationFn: () => {
      const template = TREATMENT_TEMPLATES.find((tpl) => tpl.id === selectedTemplate);
      const count =
        totalSessions || defaultSessionsForType(treatmentType);
      const sessions = template && template.treatmentType === treatmentType && template.totalSessions === count
        ? buildSessionsFromTemplate(template)
        : Array.from({ length: count }, (_, i) => ({
            sessionNumber: i + 1,
            scheduledDate: i === 0 ? todayDateKey() : null,
            notes: null,
          }));
      const payment = (fee: string, paid: string, requestId: string) => ({
        fee: fee === "" ? null : Number(fee), currency: planCurrency, amount: Number(paid || 0),
        paymentMethod: "cash" as const, transactionDate: todayDateKey(), requestId,
      });
      const parsed = treatmentPlanCreateSchema.safeParse({
        clientRequestId: planRequestId,
        pricingMode,
        ...(pricingMode === "plan" && (initialFee !== "" || initialPaid !== "") ? { billing: payment(initialFee, initialPaid, initialPaymentId) } : {}),
        toothFdi,
        ...(toothFdis ? { toothFdis } : {}),
        treatmentType,
        ...diagnosisDraft,
        totalSessions: count,
        sessions: sessions.map((session, index) => ({
          ...(pricingMode === "per_session" && (sessionFees[index]?.trim() || sessionPayments[index]?.trim()) ? { billing: payment(sessionFees[index] ?? "", sessionPayments[index], sessionPaymentIds[index]) } : {}),
          ...session,
          scheduledTime: sessionTime || sessionTimeInput(),
        })),
      });
      if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? t("common.error"));
      return createTreatmentPlanOffline(patientId, parsed.data);
    },
    onSuccess: () => {
      invalidate();
      setShowNewPlan(false);
      toast.success(t("dental.planCreated"));
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const updateSessionMutation = useMutation({
    networkMode: "always",
    mutationFn: ({
      sessionId,
      body,
    }: {
      sessionId: number;
      body: Record<string, unknown>;
    }) => updateTreatmentSessionOffline(sessionId, body),
    onSuccess: () => {
      invalidate();
      setCompletingSession(null);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const addSessionMutation = useMutation({
    mutationFn: (planId: number) =>
      rxApi.treatment.addSession(planId, {
        scheduledDate: todayDateKey(),
        scheduledTime: sessionTimeInput(),
      }),
    onSuccess: () => invalidate(),
    onError: (e: Error) => toast.error(e.message),
  });

  const deletePlanMutation = useMutation({
    mutationFn: (planId: number) => rxApi.treatment.deletePlan(planId),
    onSuccess: () => {
      invalidate();
      toast.success(t("dental.planDeleted"));
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const isBusy =
    updateSessionMutation.isPending ||
    addSessionMutation.isPending ||
    createPlanMutation.isPending;

  return (
    <div className="space-y-3 border-t border-rx-border pt-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-800">
          {wholeMouth ? t("treatment.wholeMouth") : t("dental.planTitle")}
        </h3>
        {!showNewPlan ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-8 text-xs text-teal-700 hover:text-teal-800"
            onClick={() => {
              setPlanRequestId(uuidv4());
              setInitialPaymentId(uuidv4());
              setInitialFee(""); setInitialPaid("");
              setPricingMode("plan");
              setSessionFees([]); setSessionPayments([]);
              setSessionPaymentIds(Array.from({ length: 20 }, () => uuidv4()));
              setDiagnosisDraft({ diagnoses: [], diagnosisNotes: "" });
              setTotalSessions(defaultSessionsForType(treatmentType));
              setSessionTime(sessionTimeInput());
              setShowNewPlan(true);
            }}
          >
            <Plus size={14} />
            {t("dental.newPlan")}
          </Button>
        ) : null}
      </div>

      {showNewPlan ? (
        <div className="space-y-3 rounded-lg border border-teal-200 bg-teal-50/40 p-3">
          <p className="text-sm font-semibold text-teal-900">{tTreatmentTarget(t, toothFdi, toothFdis)}</p>
          {!wholeMouth ? <div className="space-y-1">
            <Label className="text-xs">{t("dental.readyTemplate")}</Label>
            <select
              className="h-9 w-full rounded-md border border-rx-border bg-white px-3 text-sm"
              value={selectedTemplate}
              onChange={(e) => {
                const id = e.target.value;
                setSelectedTemplate(id);
                const tpl = TREATMENT_TEMPLATES.find((item) => item.id === id);
                if (tpl) {
                  setTreatmentType(tpl.treatmentType);
                  setTotalSessions(tpl.totalSessions);
                }
              }}
            >
              <option value="">{t("dental.customPlan")}</option>
              {TREATMENT_TEMPLATES.map((tpl) => (
                <option key={tpl.id} value={tpl.id}>
                  {tTreatmentTemplate(t, tpl.id)}
                </option>
              ))}
            </select>
          </div> : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor={`plan-type-${toothFdi}`} className="text-xs">{t("dental.treatmentType")}</Label>
              <div className="relative">
                <select
                  id={`plan-type-${toothFdi}`}
                  className="h-9 w-full appearance-none rounded-md border border-rx-border bg-white px-3 text-sm"
                  value={treatmentType}
                  onChange={(e) => {
                    const next = e.target.value as TreatmentTypeId;
                    setSelectedTemplate("");
                    setTreatmentType(next);
                    setTotalSessions(defaultSessionsForType(next));
                  }}
                >
                  {TREATMENT_TYPES.filter((type) => treatmentTypeFitsScope(type.id, wholeMouth)).map((type) => (
                    <option key={type.id} value={type.id}>
                      {tTreatmentType(t, type.id)}
                    </option>
                  ))}
                </select>
                <ChevronDown
                  size={14}
                  className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-rx-muted"
                />
              </div>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">{t("dental.sessionCount")}</Label>
              <Input
                type="number"
                min={1}
                max={20}
                className="h-9"
                value={totalSessions}
                onChange={(e) =>
                  setTotalSessions(Math.min(20, Math.max(1, Math.trunc(Number(e.target.value)) || 1)))
                }
              />
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor={`plan-time-${toothFdi}`} className="text-xs">{t("dental.sessionTime")}</Label>
            <div className="flex items-center gap-2">
              <Input
                id={`plan-time-${toothFdi}`}
                type="time"
                dir="ltr"
                className="h-9 w-36"
                value={sessionTime}
                onChange={(e) => setSessionTime(e.target.value)}
              />
              <Button type="button" size="sm" variant="ghost" onClick={() => setSessionTime(sessionTimeInput())}>
                {t("waitingRoom.now")}
              </Button>
            </div>
            <p className="text-xs text-rx-muted">{t("dental.sessionTimeHint")}</p>
          </div>
          <TreatmentPlanDiagnosisFields value={diagnosisDraft} onChange={setDiagnosisDraft} disabled={isBusy} />
          <fieldset disabled={isBusy} className="space-y-2 rounded-lg border border-rx-border bg-white p-3">
            <legend className="px-1 text-xs font-semibold">{t("billing.planPricing")}</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {(["plan", "per_session"] as const).map(mode => <label key={mode} className={cn("flex cursor-pointer items-center gap-2 rounded-lg border p-3 text-sm", pricingMode === mode ? "border-teal-600 bg-teal-50 text-teal-900" : "border-rx-border")}>
                <input type="radio" name={`pricing-mode-${toothFdi}`} value={mode} checked={pricingMode === mode} onChange={() => setPricingMode(mode)} />
                {t(mode === "plan" ? "billing.wholePlanPrice" : "billing.perSessionPrice")}
              </label>)}
            </div>
            <p className="text-xs leading-relaxed text-rx-muted">{t(pricingMode === "plan" ? "billing.planPriceHint" : "billing.sessionPricesHint")}</p>
            {pricingMode === "plan" && <p className="text-xs text-rx-muted">{t("billing.cashPaymentHint")}</p>}
            <div className="space-y-1"><Label htmlFor={`first-currency-${toothFdi}`} className="text-xs">{t("finances.currency")}</Label><select id={`first-currency-${toothFdi}`} className="h-10 w-full rounded-lg border border-rx-border px-2 text-sm" value={planCurrency} onChange={e => setPlanCurrency(e.target.value)}><option value="IQD">IQD</option><option value="USD">USD</option></select></div>
            {pricingMode === "plan" ? <div className="grid gap-2 sm:grid-cols-2">
              <div className="space-y-1"><Label htmlFor={`first-fee-${toothFdi}`} className="text-xs">{t("billing.planFee")}</Label><Input id={`first-fee-${toothFdi}`} type="number" min="0" max="9999999999.99" step={planCurrency === "USD" ? "0.01" : "1"} value={initialFee} onChange={e => setInitialFee(e.target.value)} placeholder={t("billing.unpriced")} /></div>
              <div className="space-y-1"><Label htmlFor={`first-paid-${toothFdi}`} className="text-xs">{t("billing.newPayment")}</Label><Input id={`first-paid-${toothFdi}`} type="number" min="0" max={Number(initialFee || 0)} step={planCurrency === "USD" ? "0.01" : "1"} value={initialPaid} onChange={e => setInitialPaid(e.target.value)} placeholder="0" /></div>
            </div> : <div className="max-h-96 space-y-3 overflow-y-auto">{Array.from({ length: totalSessions }, (_, index) => <div key={index} className="space-y-2 rounded-lg border border-rx-border p-2">
              <p className="text-xs font-semibold">{t("dental.sessionTitle", { number: index + 1 })}</p>
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="space-y-1"><Label htmlFor={`session-fee-${toothFdi}-${index}`} className="text-xs">{t("billing.fee")}</Label><Input id={`session-fee-${toothFdi}-${index}`} type="number" min="0" max="9999999999.99" step={planCurrency === "USD" ? "0.01" : "1"} value={sessionFees[index] ?? ""} placeholder={t("billing.unpriced")} onChange={e => setSessionFees(values => { const next = [...values]; next[index] = e.target.value; return next; })} /></div>
                <div className="space-y-1"><Label htmlFor={`session-paid-${toothFdi}-${index}`} className="text-xs">{t("billing.newPayment")}</Label><Input id={`session-paid-${toothFdi}-${index}`} type="number" min="0" max={Number(sessionFees[index] || 0)} step={planCurrency === "USD" ? "0.01" : "1"} value={sessionPayments[index] ?? ""} placeholder="0" onChange={e => setSessionPayments(values => { const next = [...values]; next[index] = e.target.value; return next; })} /></div>
              </div>
            </div>)}</div>}
          </fieldset>
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => createPlanMutation.mutate()}
              disabled={isBusy || !sessionTime || (pricingMode === "plan" ? Number(initialPaid || 0) > Number(initialFee || 0) : Array.from({ length: totalSessions }, (_, i) => Number(sessionPayments[i] || 0) > Number(sessionFees[i] || 0)).some(Boolean))}
            >
              {t("dental.create")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setShowNewPlan(false)}
            >
              {t("common.cancel")}
            </Button>
          </div>
        </div>
      ) : null}

      {isLoading ? (
        <div className="h-16 animate-pulse rounded-lg bg-slate-100" />
      ) : plans.length === 0 ? (
        <p className="text-xs text-rx-muted">{t(wholeMouth ? "dental.noMouthPlanHint" : toothFdis ? "dental.noSharedPlanHint" : "dental.noPlanHint")}</p>
      ) : (
        <div className="space-y-3">
          {plans.map((plan) => (
            <PlanBlock
              key={plan.id}
              plan={plan}
              isBusy={isBusy}
              t={t}
              onCompleteSession={(session) =>
                setCompletingSession({
                  id: session.id,
                  title: t("dental.sessionTitle", {
                    number: session.sessionNumber,
                  }),
                  subtitle: `${tTreatmentType(t, plan.treatmentType)} — ${tTreatmentTarget(t, plan.toothFdi, plan.toothFdis)}`,
                })
              }
              onUpdateSession={(sessionId, body) =>
                updateSessionMutation.mutate({ sessionId, body })
              }
              onAddSession={() => addSessionMutation.mutate(plan.id)}
              onDeletePlan={() => deletePlanMutation.mutate(plan.id)}
              onDiagnosisSaved={invalidate}
            />
          ))}
        </div>
      )}

      <CompleteSessionNoteDialog
        open={completingSession !== null}
        sessionId={completingSession?.id}
        title={completingSession?.title ?? ""}
        subtitle={completingSession?.subtitle}
        isPending={updateSessionMutation.isPending}
        onClose={() => setCompletingSession(null)}
        onConfirm={(notes, performedAt, billing) => {
          if (!completingSession) return;
          updateSessionMutation.mutate({
            sessionId: completingSession.id,
            body: { status: "completed", notes: notes || null, performedAt, ...(billing ? { billing } : {}) },
          });
        }}
      />
    </div>
  );
}

function PlanBlock({
  plan,
  isBusy,
  t,
  onCompleteSession,
  onUpdateSession,
  onAddSession,
  onDeletePlan,
  onDiagnosisSaved,
}: {
  plan: TreatmentPlanDto;
  isBusy: boolean;
  t: TranslateFn;
  onCompleteSession: (session: {
    id: number;
    sessionNumber: number;
  }) => void;
  onUpdateSession: (
    sessionId: number,
    body: Record<string, unknown>
  ) => void;
  onAddSession: () => void;
  onDeletePlan: () => void;
  onDiagnosisSaved: () => void;
}) {
  const { locale } = useLocale();
  const [editingDiagnosis, setEditingDiagnosis] = useState<DiagnosisDraft | null>(null);
  const saveDiagnosis = useMutation({
    mutationFn: (draft: DiagnosisDraft) => rxApi.treatment.updatePlan(plan.id, draft),
    onSuccess: () => {
      onDiagnosisSaved();
      setEditingDiagnosis(null);
      toast.success(t("dental.diagnosesSaved"));
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const sessions = plan.sessions ?? [];
  const completed = sessions.filter((s) => s.status === "completed").length;
  const total = plan.totalSessions ?? sessions.length;
  const progress = total > 0 ? Math.round((completed / total) * 100) : 0;
  const label = tTreatmentType(t, plan.treatmentType);
  const nextSession = sessions.find((s) => s.status !== "completed");

  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50/50 p-3">
      <div className="mb-3 flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-slate-900">{label}</p>
          <p className="mt-0.5 text-xs text-slate-600">{tTreatmentTarget(t, plan.toothFdi, plan.toothFdis)}</p>
          <p className="mt-0.5 text-xs text-slate-500">
            {t("dental.sessionsProgress", { completed, total })}
          </p>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-200">
            <div
              className="h-full rounded-full bg-teal-600 transition-all"
              style={{ width: `${progress}%` }}
            />
          </div>
        </div>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-8 w-8 shrink-0 p-0 text-slate-400 hover:text-red-600"
          onClick={onDeletePlan}
          title={t("dental.deletePlan")}
        >
          <Trash2 size={15} />
        </Button>
      </div>

      <div className="mb-3 space-y-2">
        {editingDiagnosis ? (
          <>
            <TreatmentPlanDiagnosisFields value={editingDiagnosis} onChange={setEditingDiagnosis} disabled={saveDiagnosis.isPending} />
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" disabled={saveDiagnosis.isPending} onClick={() => saveDiagnosis.mutate(editingDiagnosis)}>
                {saveDiagnosis.isPending ? t("common.saving") : t("common.save")}
              </Button>
              <Button type="button" size="sm" variant="ghost" disabled={saveDiagnosis.isPending} onClick={() => setEditingDiagnosis(null)}>
                {t("common.cancel")}
              </Button>
            </div>
          </>
        ) : (
          <>
            <TreatmentPlanDiagnosisSummary diagnoses={plan.diagnoses} diagnosisNotes={plan.diagnosisNotes} />
            {plan.id > 0 && (
              <Button type="button" size="sm" variant="outline" onClick={() => setEditingDiagnosis({
                diagnoses: plan.diagnoses ?? [],
                diagnosisNotes: plan.diagnosisNotes ?? "",
              })}>{t("dental.editDiagnoses")}</Button>
            )}
          </>
        )}
      </div>
      {plan.pricingMode === "plan" && <div className="mb-3"><SessionBillingButton planId={plan.id} billing={plan.billing} /></div>}
      <ol className="space-y-0">
        {sessions.map((session, index) => {
          const done = session.status === "completed";
          const isNext = !done && session.id === nextSession?.id;

          return (
            <li
              key={session.id}
              className={cn(
                "flex gap-3 py-2.5",
                index < sessions.length - 1 && "border-b border-slate-200/80"
              )}
            >
              <div
                className={cn(
                  "flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-bold",
                  done
                    ? "bg-emerald-600 text-white"
                    : isNext
                      ? "border-2 border-teal-600 text-teal-700"
                      : "border border-slate-300 text-slate-400"
                )}
              >
                {done ? <Check size={14} strokeWidth={3} /> : session.sessionNumber}
              </div>

              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={cn(
                      "text-xs font-semibold",
                      done ? "text-emerald-700" : "text-slate-700"
                    )}
                  >
                    {done
                      ? t("dental.statusDone")
                      : isNext
                        ? t("dental.statusNext")
                        : t("dental.statusScheduled")}
                  </span>
                  {done && session.performedAt ? (
                    <time dateTime={session.performedAt} className="text-xs text-slate-600">
                      {new Date(session.performedAt).toLocaleString(locale === "ar" ? "ar-IQ" : "en-GB", {
                        timeZone: "Asia/Baghdad", year: "numeric", month: "2-digit", day: "2-digit",
                        hour: "2-digit", minute: "2-digit",
                      })}
                    </time>
                  ) : (
                    <>
                      <input
                        type="date"
                        aria-label={t("patientFile.date")}
                        disabled={isBusy}
                        className="h-7 rounded border border-slate-200 bg-white px-2 text-xs text-slate-600"
                        value={session.scheduledDate ?? ""}
                        onChange={(e) =>
                          onUpdateSession(session.id, {
                            scheduledDate: e.target.value || null,
                            ...(e.target.value && !session.scheduledTime
                              ? { scheduledTime: sessionTimeInput() }
                              : {}),
                          })
                        }
                      />
                      <input
                        type="time"
                        dir="ltr"
                        aria-label={t("dental.sessionTime")}
                        disabled={isBusy || !session.scheduledDate}
                        className="h-7 rounded border border-slate-200 bg-white px-2 text-xs text-slate-600"
                        value={session.scheduledTime ?? ""}
                        onChange={(e) => {
                          if (e.target.value) onUpdateSession(session.id, { scheduledTime: e.target.value });
                        }}
                      />
                    </>
                  )}
                </div>
                {plan.pricingMode !== "plan" && <SessionBillingButton sessionId={session.id} billing={session.billing} />}
                {done && session.notes?.trim() ? (
                  <p className="text-xs leading-relaxed text-slate-600">
                    {session.notes}
                  </p>
                ) : null}
              </div>

              {!done ? (
                <Button
                  type="button"
                  size="sm"
                  className={cn(
                    "h-8 shrink-0 px-3 text-xs",
                    isNext
                      ? "bg-teal-700 hover:bg-teal-800"
                      : "bg-white text-slate-700"
                  )}
                  variant={isNext ? "default" : "outline"}
                  disabled={isBusy}
                  onClick={() =>
                    onCompleteSession({
                      id: session.id,
                      sessionNumber: session.sessionNumber,
                    })
                  }
                >
                  {t("treatment.complete")}
                </Button>
              ) : null}
            </li>
          );
        })}
      </ol>

      {plan.status === "active" ? (
        <button
          type="button"
          className="mt-2 text-xs font-medium text-teal-700 hover:text-teal-900 disabled:opacity-50"
          disabled={isBusy}
          onClick={onAddSession}
        >
          {t("dental.addSession")}
        </button>
      ) : null}
    </div>
  );
}
