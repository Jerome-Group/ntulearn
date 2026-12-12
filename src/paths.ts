const RESERVED_CHARACTERS = /[\\/:*?"<>|\x00-\x1F\x7F]/g;

export function safeSegment(name: string): string {
  return (
    name
      .normalize("NFKC")
      .replace(RESERVED_CHARACTERS, "_")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^\.+/, "") || "untitled"
  );
}

export function orderedName(position: number | null | undefined, name: string): string {
  return `${String((position ?? 0) + 1).padStart(2, "0")} ${safeSegment(name)}`;
}
