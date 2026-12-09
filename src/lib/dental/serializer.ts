import { fromDbId } from "@/lib/bigint";
import { serializeDentalTissueFinding } from "@/lib/dental/tissue-regions";

export function serializeDentalChart(chart: {
  id: bigint;
  patientId: bigint;
  doctorId: bigint;
  notes: string | null;
  updatedAt: Date | null;
  tissueFindings?: Parameters<typeof serializeDentalTissueFinding>[0][];
  teeth: Array<{
    toothFdi: number;
    status: string;
    statuses?: string[];
    notes: string | null;
    updatedAt: Date | null;
  }>;
}) {
  return {
    id: fromDbId(chart.id),
    patientId: fromDbId(chart.patientId),
    doctorId: fromDbId(chart.doctorId),
    notes: chart.notes,
    updatedAt: chart.updatedAt?.toISOString() ?? null,
    tissueFindings: chart.tissueFindings?.flatMap(serializeDentalTissueFinding) ?? [],
    teeth: chart.teeth.map((t) => ({
      toothFdi: t.toothFdi,
      status: t.status,
      statuses: t.statuses?.length ? t.statuses : [t.status],
      notes: t.notes,
      updatedAt: t.updatedAt?.toISOString() ?? null,
    })),
  };
}

export type DentalChartDto = ReturnType<typeof serializeDentalChart>;
