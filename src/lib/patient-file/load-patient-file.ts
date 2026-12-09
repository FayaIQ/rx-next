import { sessionVisitDate } from "@/lib/treatment/session-datetime";
import { treatmentTargetLabel, treatmentTypeLabel } from "@/lib/treatment/constants";
import { prisma } from "@/lib/prisma";
import { toDbId, fromDbId } from "@/lib/bigint";
import { serializePatient } from "@/lib/patient-serializer";
import { serializePrescription } from "@/lib/prescription-service";
import { serializeTreatmentPlan } from "@/lib/treatment/serializer";
import { serializePatientVisit } from "@/lib/visit/serializer";
import { serializeToothImage } from "@/lib/dental/tooth-image-serializer";
import { toothStatusLabel } from "@/lib/dental/constants";
import { isClinicFeatureEnabled } from "@/lib/clinic-features";
import { latestRelatedHistoryBatch } from "@/lib/legacy-import/read";

export async function loadPatientFile(doctorId: number, patientId: number) {
  const doctorDbId = toDbId(doctorId);
  const patientDbId = toDbId(patientId);
  const [dentalEnabled, treatmentEnabled, financesEnabled] = await Promise.all([
    isClinicFeatureEnabled(doctorId, "dental"),
    isClinicFeatureEnabled(doctorId, "treatment"),
    isClinicFeatureEnabled(doctorId, "finances"),
  ]);

  const patient = await prisma.patient.findFirst({
    where: { id: patientDbId, doctorId: doctorDbId },
    include: { fieldValues: true },
  });
  if (!patient) return null;

  const medicalSource = await prisma.legacyNativeLink.findFirst({
    where: { doctorId: doctorDbId, targetTable: "patients", targetId: patientDbId, sourceEntity: "Patients", batch: { nativeCompletedAt: { not: null } } },
    select: { batchId: true, sourceId: true },
  });
  const sourceHistory = medicalSource && {
    batchId: String(await latestRelatedHistoryBatch(doctorId, medicalSource.batchId)),
    patientId: medicalSource.sourceId,
  };

  const [
    prescriptions,
    appointments,
    dentalChart,
    treatmentPlans,
    visits,
    toothImages,
    financeRows,
  ] = await Promise.all([
    prisma.prescription.findMany({
      where: { patientId: patientDbId, doctorId: doctorDbId },
      include: { items: true, fieldValues: true },
      orderBy: { prescriptionDate: "desc" },
      ...(medicalSource ? {} : { take: 30 }),
    }),
    prisma.appointment.findMany({
      where: { patientId: patientDbId, doctorId: doctorDbId },
      orderBy: { appointmentDatetime: "desc" },
      ...(medicalSource ? {} : { take: 30 }),
    }),
    dentalEnabled
      ? prisma.dentalChart.findUnique({
          where: { patientId: patientDbId },
          include: { teeth: true },
        })
      : Promise.resolve(null),
    treatmentEnabled
      ? prisma.treatmentPlan.findMany({
          where: { patientId: patientDbId, doctorId: doctorDbId },
          include: { payments: { select: { amount: true } }, sessions: { orderBy: { sessionNumber: "asc" }, include: { payments: { select: { amount: true } } } } },
          orderBy: { updatedAt: "desc" },
        })
      : Promise.resolve([]),
    prisma.patientVisit.findMany({
      where: { patientId: patientDbId, doctorId: doctorDbId },
      orderBy: [{ visitDate: "desc" }, { createdAt: "desc" }],
      ...(medicalSource ? {} : { take: 50 }),
    }),
    dentalEnabled
      ? prisma.dentalToothImage.findMany({
          where: { patientId: patientDbId, doctorId: doctorDbId },
          orderBy: { createdAt: "desc" },
        })
      : Promise.resolve([]),
    financesEnabled ? prisma.financeTransaction.findMany({
      where: { patientId: patientDbId, doctorId: doctorDbId },
      orderBy: { transactionDate: "desc" },
      take: 20,
    }) : Promise.resolve([]),
  ]);

  const patientDto = await serializePatient(patient);

  const timeline = [
    ...visits.map((v) => ({
      kind: "visit" as const,
      date: v.visitDate.toISOString().slice(0, 10),
      title: v.summary ?? "زيارة",
      notes: v.notes,
      id: fromDbId(v.id),
    })),
    ...prescriptions.map((rx) => ({
      kind: "prescription" as const,
      date: rx.prescriptionDate?.toISOString().slice(0, 10) ?? "",
      title: `وصفة #${rx.prescriptionNumber ?? ""}`,
      notes: rx.diagnosis,
      id: fromDbId(rx.id),
    })),
    ...treatmentPlans.flatMap((plan) =>
      (plan.sessions ?? [])
        .filter((s) => s.status === "completed")
        .map((s) => ({
          kind: "session" as const,
          date:
            (s.performedAt ? sessionVisitDate(s.performedAt).toISOString().slice(0, 10) : undefined) ??
            s.scheduledDate?.toISOString().slice(0, 10) ??
            "",
          title: plan.toothFdi == null
            ? `${treatmentTypeLabel(plan.treatmentType)} — ${treatmentTargetLabel(null)}`
            : `جلسة علاج — ${treatmentTargetLabel(plan.toothFdi, plan.toothFdis)}`,
          notes: s.notes,
          id: fromDbId(s.id),
        }))
    ),
  ].sort((a, b) => b.date.localeCompare(a.date));

  return {
    medicalSource: sourceHistory,
    patient: patientDto,
    prescriptions: prescriptions.map(serializePrescription),
    appointments: appointments.map((a) => ({
      id: fromDbId(a.id),
      appointmentDatetime: a.appointmentDatetime.toISOString(),
      bookingDate: a.bookingDate?.toISOString().slice(0, 10) ?? null,
      notes: a.notes,
      status: a.status,
      visitStatus: a.visitStatus,
      timeUnknown: a.timeUnknown,
    })),
    dentalChart: dentalChart
      ? {
          id: fromDbId(dentalChart.id),
          notes: dentalChart.notes,
          teeth: dentalChart.teeth.map((t) => ({
            toothFdi: t.toothFdi,
            status: t.status,
            statuses: t.statuses.length ? t.statuses : [t.status],
            statusLabel: toothStatusLabel(t.status),
            notes: t.notes,
          })),
        }
      : null,
    treatmentPlans: treatmentPlans.map(serializeTreatmentPlan),
    visits: visits.map(serializePatientVisit),
    toothImages: toothImages.map(serializeToothImage),
    finance: financeRows.map((f) => ({
      id: fromDbId(f.id),
      type: f.type,
      category: f.category,
      amount: Number(f.amount),
      currency: f.currency,
      transactionDate: f.transactionDate.toISOString().slice(0, 10),
      description: f.description,
    })),
    timeline,
  };
}
