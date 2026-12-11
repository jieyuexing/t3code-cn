/** Class sets for major tags: tinted capsules, one tone per rule position, ETECH-style primary first. */
export interface MajorTagTone {
  readonly badge: string;
  readonly chip: string;
  readonly chipSelected: string;
}

const MAJOR_TAG_TONES: ReadonlyArray<MajorTagTone> = [
  {
    badge: "bg-primary/10 text-primary",
    chip: "border-primary/25 bg-primary/5 text-primary hover:bg-primary/10",
    chipSelected: "border-primary/40 bg-primary/12 font-medium text-primary",
  },
  {
    badge: "bg-success/12 text-success-foreground",
    chip: "border-success/30 bg-success/5 text-success-foreground hover:bg-success/10",
    chipSelected: "border-success/45 bg-success/15 font-medium text-success-foreground",
  },
  {
    badge: "bg-warning/12 text-warning-foreground",
    chip: "border-warning/30 bg-warning/5 text-warning-foreground hover:bg-warning/10",
    chipSelected: "border-warning/45 bg-warning/15 font-medium text-warning-foreground",
  },
];

export function majorTagTone(rank: number): MajorTagTone | null {
  return rank < 0 ? null : (MAJOR_TAG_TONES[rank % MAJOR_TAG_TONES.length] ?? null);
}
