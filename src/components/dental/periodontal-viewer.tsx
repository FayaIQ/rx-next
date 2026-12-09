"use client";

import { Component, Suspense, useMemo, useState, type ReactNode } from "react";
import { Canvas } from "@react-three/fiber";
import { Bounds, Html, OrbitControls, useGLTF } from "@react-three/drei";
import { Mesh, type BufferGeometry } from "three";
import { useLocale } from "@/i18n/locale-provider";
import { toothStatusColor } from "@/lib/dental/constants";
import { periodontalMeshToFdi } from "@/lib/dental/periodontal-mapping";
import { isDentalTissueRegion, type DentalTissueRegion } from "@/lib/dental/tissue-regions";

export type DentalModelLayer = "all" | "teeth" | "gums" | "bone";

type SceneProps = {
  toothStatuses: ReadonlyMap<number, string>;
  selectedTeeth: readonly number[];
  selectedRegion: DentalTissueRegion | null;
  markedRegions: readonly DentalTissueRegion[];
  layer: DentalModelLayer;
  onToothSelect: (fdi: number) => void;
  onRegionSelect: (region: DentalTissueRegion) => void;
};

class SceneBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export function PeriodontalViewer(props: SceneProps) {
  const { t } = useLocale();
  const [hoverLabel, setHoverLabel] = useState<string | null>(null);
  const fallback = <p role="status" className="rounded-xl bg-slate-50 p-4 text-sm text-slate-700">{t("dental.tissues.modelError")}</p>;
  return (
    <SceneBoundary fallback={fallback}>
      <div
        role="group"
        aria-label={t("dental.tissues.model")}
        onPointerLeave={() => setHoverLabel(null)}
        className="relative h-[min(52svh,440px)] min-h-56 overflow-hidden rounded-xl border border-rx-border bg-slate-50"
      >
        {hoverLabel && <span className="pointer-events-none absolute start-2 top-2 z-10 rounded-md bg-slate-800 px-2 py-1 text-xs font-semibold text-white">{hoverLabel}</span>}
        <Canvas
          frameloop="demand"
          camera={{ position: [0, 0.3, 7], fov: 34 }}
          dpr={[1, 1.5]}
          fallback={fallback}
        >
          <ambientLight intensity={1.4} />
          <directionalLight position={[4, 6, 7]} intensity={2.2} />
          <Suspense fallback={<Html center><span role="status" className="whitespace-nowrap text-sm text-rx-muted">{t("dental.tissues.loading")}</span></Html>}>
            <Bounds fit clip observe margin={1.19}>
              <PeriodontalMeshes {...props} onHover={setHoverLabel} />
            </Bounds>
          </Suspense>
          <OrbitControls makeDefault enablePan={false} />
        </Canvas>
      </div>
    </SceneBoundary>
  );
}

const MODEL_PATH = "/models/dental/periodontal.glb";

type Part = {
  id: string;
  geometry: BufferGeometry;
  lower: boolean;
  region: DentalTissueRegion | null;
  fdi?: number;
  layer: Exclude<DentalModelLayer, "all">;
};

function PeriodontalMeshes({ toothStatuses, selectedTeeth, selectedRegion, markedRegions, layer, onToothSelect, onRegionSelect, onHover }: SceneProps & {
  onHover: (label: string | null) => void;
}) {
  const { t } = useLocale();
  const { scene } = useGLTF(MODEL_PATH);
  const parts = useMemo(() => {
    const meshes: Part[] = [];
    scene.traverse((object) => {
      if (!(object instanceof Mesh)) return;
      const id = object.name;
      const region = isDentalTissueRegion(id) ? id : null;
      const fdi = periodontalMeshToFdi(id);
      if (!region && fdi == null) return;
      meshes.push({
        id,
        geometry: object.geometry,
        lower: id.startsWith("lower-") || region === "mandible",
        region,
        fdi,
        layer: region ? (region.endsWith("-gum") ? "gums" : "bone") : "teeth",
      });
    });
    return meshes;
  }, [scene]);

  return (
    <group dispose={null}>
      {parts.map((part) => {
        const { id, geometry, lower, region, fdi } = part;
        const selected = fdi != null ? selectedTeeth.includes(fdi) : region === selectedRegion;
        const status = fdi != null ? toothStatuses.get(fdi) : undefined;
        const marked = region !== null && markedRegions.includes(region);
        const color = status && status !== "healthy" ? toothStatusColor(status)
          : marked ? "#c25f29"
          : part.layer === "gums" ? "#d37a91"
          : part.layer === "bone" ? "#d9bc97" : "#fff7e7";
        const label = fdi != null ? t("dental.toothLabel", { fdi }) : t(`dental.tissues.region.${region}`);
        if (layer !== "all" && layer !== part.layer) return null;
        return (
          <mesh
            key={id}
            geometry={geometry}
            position-y={lower ? -0.26 : 0.04}
            onPointerOver={(event) => {
              event.stopPropagation();
              onHover(label);
            }}
            onPointerOut={() => onHover(null)}
            onClick={(event) => {
              event.stopPropagation();
              if (fdi != null) onToothSelect(fdi);
              else if (region) onRegionSelect(region);
            }}
          >
            <meshStandardMaterial
              color={selected ? "#079c95" : color}
              emissive={selected ? "#085851" : "#000000"}
              roughness={0.72}
            />
          </mesh>
        );
      })}
    </group>
  );
}
