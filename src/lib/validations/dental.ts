import { z } from "zod";
import { FDI_ALL, TOOTH_STATUSES } from "@/lib/dental/constants";
import { DENTAL_TISSUE_REGIONS } from "@/lib/dental/tissue-regions";
import { TREATMENT_DIAGNOSIS_IDS, TREATMENT_DIAGNOSIS_NOTES_LIMIT } from "@/lib/treatment/diagnoses";

const statusIds = TOOTH_STATUSES.map((s) => s.id) as [string, ...string[]];

export const dentalToothRecordSchema = z.object({
  toothFdi: z.number().refine((n) => (FDI_ALL as readonly number[]).includes(n), {
    message: "رقم السن غير صالح (نظام FDI)",
  }),
  status: z.enum(statusIds),
  statuses: z.array(z.enum(statusIds)).max(9).optional(),
  notes: z.string().nullable().optional(),
}).transform((tooth) => {
  const statuses = [...new Set(tooth.statuses?.length ? tooth.statuses : [tooth.status])];
  const findings = statuses.filter((status) => status !== "healthy");
  const normalized = findings.length ? findings : ["healthy"];
  return { ...tooth, statuses: normalized, status: normalized[normalized.length - 1] };
});

export const dentalChartUpdateSchema = z.object({
  notes: z.string().nullable().optional(),
  teeth: z.array(dentalToothRecordSchema).default([]),
  tissueFindings: z.array(z.object({
    region: z.enum(DENTAL_TISSUE_REGIONS),
    diagnoses: z.array(z.enum(TREATMENT_DIAGNOSIS_IDS)).max(TREATMENT_DIAGNOSIS_IDS.length)
      .transform((diagnoses) => [...new Set(diagnoses)]),
    notes: z.string().trim().max(TREATMENT_DIAGNOSIS_NOTES_LIMIT).transform((notes) => notes || null).nullable(),
  })).max(DENTAL_TISSUE_REGIONS.length)
    .refine((findings) => findings.length === new Set(findings.map((finding) => finding.region)).size, "منطقة مكرّرة")
    .default([]),
});

export type DentalChartUpdateInput = z.infer<typeof dentalChartUpdateSchema>;
