import { loadPatientDebtMap } from "@/lib/finance/session-billing-service";
import { prisma } from "@/lib/prisma";
import { requireClinicApi, isClinicApiError } from "@/lib/api/clinic-auth";
import { apiOk, apiError, apiServerError } from "@/lib/api/response";
import { patientSchema } from "@/lib/validations/rx";
import {
  normalizeDigits,
  normalizePatientPhoneForSave,
  parseBirthdateInput,
} from "@/lib/patient-utils";
import { findPatientWithSamePhone } from "@/lib/patient-phone";
import { serializePatient, serializePatientLight, fetchVisitStatsMap } from "@/lib/patient-serializer";
import { upsertPatientFieldValues } from "@/lib/patient-field-value-service";
import { toDbId } from "@/lib/bigint";
import {
  buildPaginationMeta,
  parsePaginationParams,
} from "@/lib/pagination";
import type { Prisma } from "@prisma/client";
import { z } from "zod";

export async function GET(request: Request) {
  const ctx = await requireClinicApi();
  if (isClinicApiError(ctx)) return ctx;

  const { searchParams } = new URL(request.url);
  const q = searchParams.get("q")?.trim();
  const picker = searchParams.get("view") === "picker";
  const { page, pageSize, skip } = parsePaginationParams(searchParams);
  const normalizedQ = picker && q ? normalizeDigits(q) : q;
  const phoneTerm = picker && normalizedQ && /^[+\d\s().-]+$/.test(normalizedQ)
    ? normalizedQ.replace(/[\s().-]/g, "")
    : undefined;
  // Match local and international formats even while the user is still typing.
  const localPhoneTerm = phoneTerm?.replace(/^(?:(?:\+|00)?964(?=7)|(?:\+|00)?963(?=9)|0(?=[79]))/, "");

  const where: Prisma.PatientWhereInput = {
    doctorId: toDbId(ctx.doctorId),
    ...(q
      ? {
          OR: [
            { name: { contains: q, mode: "insensitive" } },
            { phone: { contains: q, mode: "insensitive" } },
            ...(phoneTerm && phoneTerm !== q ? [{ phone: { contains: phoneTerm } }] : []),
            ...(localPhoneTerm && localPhoneTerm.length >= 3 && localPhoneTerm !== phoneTerm
              ? [{ phone: { contains: localPhoneTerm } }]
              : []),
            {
              fieldValues: {
                some: {
                  OR: [
                    { value: { contains: q, mode: "insensitive" } },
                    ...(normalizedQ && normalizedQ !== q ? [{ value: { contains: normalizedQ } }] : []),
                  ],
                  patientField: { doctorId: toDbId(ctx.doctorId), name: "رقم الملف" },
                },
              },
            },
          ],
        }
      : {}),
  };

  const orderBy = [
    { updatedAt: { sort: "desc", nulls: "last" } },
    { createdAt: "desc" },
    { id: "desc" },
  ] satisfies Prisma.PatientOrderByWithRelationInput[];

  if (picker) {
    const [patients, total] = await Promise.all([
      prisma.patient.findMany({
        where,
        orderBy,
        skip,
        take: pageSize,
        select: { id: true, name: true, phone: true },
      }),
      prisma.patient.count({ where }),
    ]);
    return apiOk({ patients, pagination: buildPaginationMeta(page, pageSize, total) });
  }

  const [patients, total] = await Promise.all([
    prisma.patient.findMany({
      where,
      orderBy,
      skip,
      take: pageSize,
      include: {
        fieldValues: true,
      },
    }),
    prisma.patient.count({ where }),
  ]);

  const [visitStatsMap, debtMap] = await Promise.all([fetchVisitStatsMap(patients.map((p) => p.id)), loadPatientDebtMap(toDbId(ctx.doctorId), patients.map(p => p.id))]);

  return apiOk({
    patients: await Promise.all(
      patients.map(async (patient) => ({
        ...await serializePatient(patient, visitStatsMap.get(patient.id.toString())),
        sessionAccount: debtMap.get(Number(patient.id)) ?? [],
      }))
    ),
    pagination: buildPaginationMeta(page, pageSize, total),
  });
}

export async function POST(request: Request) {
  const ctx = await requireClinicApi();
  if (isClinicApiError(ctx)) return ctx;

  try {
    const body = await request.json();
    const data = patientSchema.parse(body);
    const birthdate = parseBirthdateInput(data.birthdate);
    const phone = normalizePatientPhoneForSave(data.phone);

    const duplicate =
      phone != null
        ? await findPatientWithSamePhone(ctx.doctorId, phone)
        : null;

    const patient = await prisma.$transaction(async (tx) => {
      const created = await tx.patient.create({
        data: {
          createdAt: new Date(),
          name: data.name,
          gender: data.gender,
          birthdate,
          diagnosis: data.diagnosis ?? null,
          phone,
          allergies: data.allergies?.trim() || null,
          currentMedications: data.currentMedications?.trim() || null,
          portalInstructions: data.portalInstructions?.trim() || null,
          doctorId: toDbId(ctx.doctorId),
        },
      });

      await upsertPatientFieldValues(
        created.id,
        ctx.doctorId,
        data.fieldValues,
        tx
      );

      const fieldValues = await tx.patientFieldValue.findMany({
        where: { patientId: created.id },
      });

      return { created, fieldValues };
    });

    return apiOk(
      {
        patient: serializePatientLight(patient.created, patient.fieldValues),
        phoneDuplicate: !!duplicate,
        duplicatePatientName: duplicate?.name ?? null,
      },
      201
    );
  } catch (error) {
    if (error instanceof z.ZodError) {
      return apiError(error.issues[0]?.message ?? "بيانات غير صالحة");
    }
    return apiServerError(undefined, error);
  }
}
