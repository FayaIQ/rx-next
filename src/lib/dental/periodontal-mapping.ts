const quadrants = ["upper-right", "upper-left", "lower-left", "lower-right"];
const toothNames = [
  "central-incisor",
  "lateral-incisor",
  "canine",
  "first-premolar",
  "second-premolar",
  "first-molar",
  "second-molar",
];

const toothByMesh = new Map<string, number>(
  quadrants.flatMap((quadrant, side) =>
    toothNames.map((name, index) => [`${quadrant}-${name}`, (side + 1) * 10 + index + 1] as const),
  ),
);

export function periodontalMeshToFdi(meshName: string): number | undefined {
  return toothByMesh.get(meshName);
}
