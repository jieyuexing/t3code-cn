/** Class sets for major tags: tinted capsules, solid when selected, one tone per rule position, ETECH-style primary first. */
export interface MajorTagTone {
  readonly badge: string;
  readonly chip: string;
  readonly chipSelected: string;
}

const MAJOR_TAG_TONES: ReadonlyArray<MajorTagTone> = [
  {
    badge: "bg-primary/10 text-primary",
    chip: "border-primary/25 bg-primary/5 text-primary hover:bg-primary/10",
    chipSelected: "border-primary bg-primary font-medium text-primary-foreground",
  },
  {
    badge: "bg-success/12 text-success-foreground",
    chip: "border-success/30 bg-success/5 text-success-foreground hover:bg-success/10",
    chipSelected: "border-success-foreground bg-success-foreground font-medium text-background",
  },
  {
    badge: "bg-warning/12 text-warning-foreground",
    chip: "border-warning/30 bg-warning/5 text-warning-foreground hover:bg-warning/10",
    chipSelected: "border-warning-foreground bg-warning-foreground font-medium text-background",
  },
];

export function majorTagTone(rank: number): MajorTagTone | null {
  return rank < 0 ? null : (MAJOR_TAG_TONES[rank % MAJOR_TAG_TONES.length] ?? null);
}
