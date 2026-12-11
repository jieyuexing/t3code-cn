/** Unselected filter chip classes for major tags, one tone per rule position, primary first. */
export interface MobileMajorTagTone {
  readonly chip: string;
  readonly label: string;
}

const MOBILE_MAJOR_TAG_TONES: ReadonlyArray<MobileMajorTagTone> = [
  { chip: "border-primary/40 bg-primary/10", label: "text-primary-text" },
  {
    chip: "border-adaptive-emerald-500-a12-a16 bg-adaptive-emerald-500-a12-a16",
    label: "text-adaptive-emerald-700-300",
  },
  { chip: "border-warning-border bg-warning", label: "text-warning-foreground" },
];

export function mobileMajorTagTone(rank: number): MobileMajorTagTone | null {
  return rank < 0 ? null : (MOBILE_MAJOR_TAG_TONES[rank % MOBILE_MAJOR_TAG_TONES.length] ?? null);
}
