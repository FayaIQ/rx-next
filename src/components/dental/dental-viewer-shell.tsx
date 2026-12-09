"use client";

import dynamic from "next/dynamic";
import { useState, useSyncExternalStore } from "react";
import { Box, Grid2X2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FDI_UPPER_LEFT, FDI_UPPER_RIGHT, FDI_LOWER_LEFT, FDI_LOWER_RIGHT, toothStatusColor } from "@/lib/dental/constants";
import { useLocale } from "@/i18n/locale-provider";
import { tToothQuadrant, tToothStatus } from "@/lib/i18n-labels";
import { cn } from "@/lib/utils";
import type { TreatmentPlanMarker } from "@/lib/dental/treatment-plan-markers";
import { DENTAL_TISSUE_REGIONS, type DentalTissueRegion } from "@/lib/dental/tissue-regions";
import type { DentalModelLayer } from "@/components/dental/periodontal-viewer";

type ToothRecord = {
  toothFdi: number;
  status: string;
  statuses?: string[];
  notes?: string | null;
};

type Props = {
  teeth: ToothRecord[];
  selectedFdi: number | null;
  selectedFdis?: number[];
  onSelect: (fdi: number) => void;
  selectedRegion: DentalTissueRegion | null;
  markedRegions: DentalTissueRegion[];
  onRegionSelect: (region: DentalTissueRegion) => void;
  startIn3d?: boolean;
  treatmentPlanMarkers?: TreatmentPlanMarker[];
};

const touchQuery = "(max-width: 767px), (pointer: coarse)";
const arches = [
  { label: "dental.upperArch", quadrants: [FDI_UPPER_RIGHT, FDI_UPPER_LEFT] },
  { label: "dental.lowerArch", quadrants: [FDI_LOWER_RIGHT.slice().reverse(), FDI_LOWER_LEFT.slice().reverse()] },
] as const;

function subscribeToTouchLayout(notify: () => void) {
  const media = window.matchMedia(touchQuery);
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
}

const PeriodontalViewer = dynamic(
  () => import("@/components/dental/periodontal-viewer").then((module) => module.PeriodontalViewer),
  { ssr: false, loading: DentalModelLoading },
);

function DentalModelLoading() {
  const { t } = useLocale();
  return <div role="status" className="grid h-48 place-items-center rounded-xl bg-slate-50 text-sm text-rx-muted">{t("dental.loading3d")}</div>;
}

export function DentalViewerShell({
  teeth, selectedFdi, selectedFdis, onSelect, selectedRegion, markedRegions, onRegionSelect,
  startIn3d = false, treatmentPlanMarkers = [],
}: Props) {
  const { t } = useLocale();
  const touchLayout = useSyncExternalStore(subscribeToTouchLayout, () => window.matchMedia(touchQuery).matches, () => true);
  const [preferModel, setPreferModel] = useState<boolean | null>(() => startIn3d ? true : null);
  const [layer, setLayer] = useState<DentalModelLayer>("all");
  const showModel = preferModel ?? !touchLayout;
  const recorded = new Map(teeth.map((tooth) => [tooth.toothFdi, tooth]));
  const plans = new Map(treatmentPlanMarkers.map((marker) => [marker.toothFdi, marker]));

  function selectTooth(fdi: number) {
    if (layer === "gums" || layer === "bone") setLayer("teeth");
    onSelect(fdi);
  }

  function selectRegion(region: DentalTissueRegion) {
    const regionLayer = region.endsWith("-gum") ? "gums" : "bone";
    if (layer !== "all" && layer !== regionLayer) setLayer(regionLayer);
    onRegionSelect(region);
  }

  return (
    <div className="space-y-3">
      <Button
        type="button"
        size="sm"
        variant="outline"
        aria-pressed={showModel}
        onClick={() => setPreferModel(!showModel)}
      >
        {showModel ? <Grid2X2 size={16} aria-hidden /> : <Box size={16} aria-hidden />}
        {t(showModel ? "dental.showToothGrid" : "dental.show3d")}
      </Button>

      {showModel && (
        <>
          <p className="text-sm text-rx-muted">{t("dental.tissues.hint")}</p>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("dental.tissues.layers")}>
            {(["all", "teeth", "gums", "bone"] as const).map((item) => (
              <Button key={item} type="button" size="sm" variant={layer === item ? "default" : "outline"} className="min-h-10" aria-pressed={layer === item} onClick={() => setLayer(item)}>
                {t(`dental.tissues.${item}`)}
              </Button>
            ))}
          </div>
          <PeriodontalViewer
            toothStatuses={new Map(teeth.map(({ toothFdi, status }) => [toothFdi, status]))}
            selectedTeeth={selectedFdis ?? (selectedFdi === null ? [] : [selectedFdi])}
            selectedRegion={selectedRegion}
            markedRegions={markedRegions}
            layer={layer}
            onToothSelect={selectTooth}
            onRegionSelect={selectRegion}
          />
        </>
      )}

      <div className="grid grid-cols-2 gap-1.5 sm:flex sm:flex-wrap" role="group" aria-label={t("dental.tissues.regions")}>
        {DENTAL_TISSUE_REGIONS.map((region) => (
          <Button
            key={region}
            type="button"
            variant={selectedRegion === region ? "default" : "outline"}
            className="min-h-11 justify-start px-2.5 text-xs sm:px-3 sm:text-sm"
            aria-pressed={selectedRegion === region}
            onClick={() => selectRegion(region)}
          >
            {t(`dental.tissues.region.${region}`)}
            {markedRegions.includes(region) && <span className="size-2 shrink-0 rounded-full bg-amber-400" role="img" aria-label={t("dental.tissues.marked")} />}
          </Button>
        ))}
      </div>

      <details open={!showModel} className="rounded-xl border border-rx-border bg-rx-bg-subtle/60">
        <summary className="cursor-pointer p-2.5 text-sm font-semibold text-rx-text sm:p-3">{t("dental.tissues.toothNumbers")}</summary>
        <div className="space-y-2 p-2.5 pt-0 sm:p-3 sm:pt-0">
          {showModel && <p className="text-xs text-rx-muted">{t("dental.tissues.wisdomTeeth")}</p>}
        <div dir="ltr" className="flex justify-between gap-2 text-xs font-medium text-rx-muted">
          <span>{t("dental.patientRight")}</span>
          <span>{t("dental.patientLeft")}</span>
        </div>
        {arches.map(({ label, quadrants }) => (
          <section key={label} aria-label={t(label)} className="space-y-1.5">
            <h4 className="text-center text-xs font-semibold text-rx-text">{t(label)}</h4>
            <div dir="ltr" className="grid grid-cols-2 gap-2">
              {quadrants.map((quadrant) => (
                <div key={quadrant[0]} className="grid min-w-0 grid-cols-4 gap-1 md:grid-cols-8">
                  {quadrant.map((fdi) => {
                    const tooth = recorded.get(fdi);
                    const statuses = tooth?.statuses ?? [tooth?.status ?? "healthy"];
                    const selected = selectedFdis ? selectedFdis.includes(fdi) : fdi === selectedFdi;
                    const marker = plans.get(fdi);
                    const title = [String(fdi), tToothQuadrant(t, fdi), ...statuses.map((status) => tToothStatus(t, status)),
                      ...(marker ? [t("dental.sessionsProgress", { completed: marker.completedSessions, total: marker.totalSessions })] : []),
                    ].join(" · ");
                    return (
                      <button
                        key={fdi}
                        type="button"
                        aria-label={title}
                        title={title}
                        aria-pressed={selected}
                        onClick={() => selectTooth(fdi)}
                        className={cn(
                          "relative flex min-h-11 touch-manipulation flex-col items-center justify-center gap-0.5 rounded-lg border text-xs font-bold tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700",
                          selected ? "border-teal-800 bg-teal-700 text-white" : "border-rx-border bg-white text-slate-800 hover:bg-teal-50",
                        )}
                      >
                        {fdi}
                        {marker
                          ? <span className={cn("text-[9px] leading-none", selected ? "text-teal-100" : "text-teal-800")} aria-hidden>{marker.completedSessions}/{marker.totalSessions}</span>
                          : statuses.some((state) => state !== "healthy") && (
                            <span
                              aria-hidden
                              className="size-1.5 rounded-full ring-1 ring-white"
                              style={{ backgroundColor: toothStatusColor(tooth?.status ?? "healthy") }}
                            />
                          )}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          </section>
        ))}
        </div>
      </details>
      {showModel && <p className="text-xs leading-relaxed text-rx-muted">
        <a href="/models/dental/PERIODONTAL-ATTRIBUTION.md" target="_blank" rel="noreferrer">
          BodyParts3D / Anatomography · DBCLS · Adapted by OrganUI · CC BY-SA 2.1 JP
        </a>
      </p>}
    </div>
  );
}
