import { prisma } from "@/lib/prisma";
import type { DentalChartUpdateInput } from "@/lib/validations/dental";

export function saveDentalChart(patientId: bigint, doctorId: bigint, data: DentalChartUpdateInput) {
  return prisma.$transaction(async (tx) => {
    const { id: chartId } = await tx.dentalChart.upsert({
      where: { patientId },
      create: { patientId, doctorId, notes: data.notes ?? null },
      update: data.notes === undefined ? { updatedAt: new Date() } : { notes: data.notes },
      select: { id: true },
    });

    for (const tooth of data.teeth) {
      const { toothFdi, status, statuses } = tooth;
      const notes = tooth.notes?.trim() || null;
      if (status === "healthy" && !notes) {
        await tx.dentalToothRecord.deleteMany({ where: { chartId, toothFdi } });
        continue;
      }

      await tx.dentalToothRecord.upsert({
        where: { chartId_toothFdi: { chartId, toothFdi } },
        create: { chartId, toothFdi, status, statuses, notes },
        update: { status, statuses, notes },
      });
    }

    for (const { region, ...finding } of data.tissueFindings) {
      if (!finding.diagnoses.length && !finding.notes) {
        await tx.dentalTissueFinding.deleteMany({ where: { chartId, region } });
        continue;
      }

      await tx.dentalTissueFinding.upsert({
        where: { chartId_region: { chartId, region } },
        create: { chartId, region, ...finding },
        update: finding,
      });
    }

    return tx.dentalChart.findUnique({
      where: { id: chartId },
      include: { teeth: true, tissueFindings: true },
    });
  });
}
