/** Badge tones follow the order of the major tag rules. */
export interface MajorTagTone {
  readonly badge: string;
}

const MAJOR_TAG_TONES: ReadonlyArray<MajorTagTone> = [
  {
    badge: "bg-primary/10 text-primary",
  },
  {
    badge: "bg-success/12 text-success-foreground",
  },
  {
    badge: "bg-warning/12 text-warning-foreground",
  },
];

export function majorTagTone(rank: number): MajorTagTone | null {
  return rank < 0 ? null : (MAJOR_TAG_TONES[rank % MAJOR_TAG_TONES.length] ?? null);
}
