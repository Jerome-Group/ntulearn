type SessionInput = {
  title: string;
  recordedAt?: string;
  instructionalWeek?: number;
  weekStarts?: string[];
  context?: string;
};

type Session = {
  date: string | null;
  dateBasis?: "teaching-monday";
  week: number | null;
  purpose: string | null;
  notes: string;
};

const dayMs = 86_400_000;
const singapore = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Singapore",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const months = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const monthName =
  "Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?";
const titleDate = new RegExp(
  String.raw`(?<!\d)(?:(?<iso>\d{4}-\d{2}-\d{2})(?!T\d)|(?<compact>(?:19|20)\d{6})|(?<slashDay>\d{1,2})/(?<slashMonth>\d{1,2})/(?<slashYear>\d{4})|(?<textDay>\d{1,2})\s+(?<monthName>${monthName}),?\s+(?<textYear>\d{4})|(?<usMonth>${monthName})\s+(?<usDay>\d{1,2}),?\s+(?<usYear>\d{4}))(?!\d)`,
  "gi",
);
const postedDateLabel =
  /\b(?:upload(?:ed)?|publish(?:ed)?|publication|posted|(?:last\s+)?(?:created|updated|modified))(?:\s+date)?(?:\s+(?:on|at))?\s*[:=–-]?\s*$/i;

function isoDate(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
    ? value
    : null;
}

function dateFromTitle(match: RegExpMatchArray): string | null {
  const parts = match.groups!;
  if (parts.iso) return isoDate(parts.iso);
  if (parts.compact) {
    const value = parts.compact;
    return isoDate(`${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6)}`);
  }
  const year = parts.slashYear ?? parts.textYear ?? parts.usYear;
  const month =
    parts.slashMonth ??
    String(months.indexOf((parts.monthName ?? parts.usMonth)!.slice(0, 3).toLowerCase()) + 1);
  const day = (parts.slashDay ?? parts.textDay ?? parts.usDay)!;
  return isoDate(`${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`);
}

function recordingDate(value: string): string | null {
  const direct = isoDate(value);
  if (direct) return direct;

  const timestamp =
    /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)$/i;
  const match = timestamp.exec(value);
  if (!match?.[1] || !isoDate(match[1])) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? isoDate(singapore.format(time)) : null;
}

function resolveDate(title: string, recordedAt: string | undefined, notes: string[]) {
  const dates = [...title.matchAll(titleDate)]
    .filter((match) => !postedDateLabel.test(title.slice(0, match.index)))
    .map(dateFromTitle);
  if (recordedAt !== undefined) dates.push(recordingDate(recordedAt.trim()));

  const candidates = new Set(dates);
  const invalid = candidates.delete(null);
  if (invalid) notes.push("Invalid session date evidence.");
  if (candidates.size > 1) notes.push("Conflicting session dates.");
  if (dates.length === 0) return undefined;
  return !invalid && candidates.size === 1 ? [...candidates][0]! : null;
}

function calendarStarts(weekStarts: string[]): number[] | null {
  if (weekStarts.length !== 13) return null;
  const starts = weekStarts.map((value) => (isoDate(value) ? Date.parse(value) : NaN));
  return starts.every(
    (start, index) =>
      new Date(start).getUTCDay() === 1 && (index === 0 || start > starts[index - 1]!),
  )
    ? starts
    : null;
}

function resolveWeek(
  title: string,
  context: string,
  date: string | null,
  weekStarts: string[] | undefined,
  notes: string[],
): number | null {
  const weekLabel = /\bweek\s+(\d+)\b/gi;
  const matchingWeeks = [
    ...title.matchAll(weekLabel),
    ...context
      .split(/[\\/›>]/)
      .flatMap((segment) => [
        ...segment.trim().matchAll(/^(?:\d+ )?(?:teaching )?week\s+(\d+)$/gi),
      ]),
  ];
  const explicitWeeks = new Set(matchingWeeks.map((match) => Number(match[1])));
  if (
    /\bweeks\s+\d+|\bweek\s+\d+\s*(?:[-–—&,/+]|\band\b|\bto\b)\s*\d{1,2}\b(?![/-]\d)/i.test(
      title,
    ) ||
    explicitWeeks.size > 1
  ) {
    notes.push("Conflicting teaching week evidence.");
    return null;
  }
  const explicit = [...explicitWeeks][0];
  if (explicit !== undefined && (explicit < 1 || explicit > 13)) {
    notes.push("Teaching week is outside 1–13.");
    return null;
  }

  const starts = weekStarts ? calendarStarts(weekStarts) : null;
  if (weekStarts && !starts) notes.push("Invalid offering calendar.");
  const time = date ? Date.parse(date) : NaN;
  const calendarWeek = starts?.findIndex((start) => start <= time && time < start + 7 * dayMs);
  if (calendarWeek !== undefined && calendarWeek >= 0) {
    if (explicit === undefined || explicit === calendarWeek + 1) return calendarWeek + 1;
    if (!/\b(?:make[ -]?up|rescheduled|replacement|review|revision)\b/i.test(title)) {
      notes.push("Explicit teaching week conflicts with the offering calendar.");
      return null;
    }
    notes.push("Explicit teaching week differs from the session's calendar week.");
    return explicit;
  }
  if (date && starts) notes.push("Session date is outside teaching weeks.");
  if (explicit !== undefined) {
    notes.push("Teaching week follows the explicit week label.");
    return explicit;
  }
  notes.push("No defensible teaching week.");
  return null;
}

const examPurposes = [
  [
    "Midterm Review",
    /\b(?:mid[ -]?terms?(?:\s+exam)?\s+(?:review|revision)|(?:review|revision)(?:\s+(?:for|of)(?:\s+the)?)?\s+mid[ -]?terms?)\b/i,
  ],
  [
    "Final Review",
    /\b(?:finals?(?:\s+exam)?\s+(?:review|revision)|(?:review|revision)(?:\s+(?:for|of)(?:\s+the)?)?\s+finals?)\b/i,
  ],
] as const;
const teachingPurposes = [
  ["Lecture", /\b(?:lec|lectures?)(?=\d|\b)/i],
  ["Tutorial", /\b(?:tut|tutorials?)(?=\d|\b)/i],
  ["Laboratory", /\b(?:labs?|laboratory|laboratories)(?=\d|\b)/i],
  ["Review", /\breviews?(?=\d|\b)/i],
  ["Recitation", /\brecitations?(?=\d|\b)/i],
  ["Workshop", /\bworkshops?(?=\d|\b)/i],
  ["Seminar", /\bseminars?(?=\d|\b)/i],
  ["Walkthrough", /\bwalkthroughs?(?=\d|\b)/i],
  ["Worked Example", /\bworked examples?(?=\d|\b)/i],
] as const;

function purposes(text: string) {
  const exam = examPurposes.filter(([, pattern]) => pattern.test(text));
  if (exam.length) return exam.map(([label]) => label);
  if (/\brevisions?\b/i.test(text)) return ["Revision"];
  return teachingPurposes.filter(([, pattern]) => pattern.test(text)).map(([label]) => label);
}

export function teaching(
  site: { visualLessons?: boolean },
  title: string,
  context: string,
  purpose: string | null,
) {
  return (
    site.visualLessons !== false &&
    purposes([title, context, purpose].join(" ").replaceAll("_", " ")).length > 0
  );
}

function resolvePurpose(title: string, context: string, notes: string[]): string | null {
  const fromTitle = purposes(title);
  const labels = fromTitle.length ? fromTitle : purposes(context);
  if (labels.length !== 1) {
    notes.push("Session purpose is uncertain.");
    return null;
  }
  const parts = new Set(
    [...title.matchAll(/\b(?:part|pt\.?)\s*0*([1-9]\d*)\b/gi)].map((match) => match[1]),
  );
  if (parts.size > 1) {
    notes.push("Conflicting session part numbers.");
    return null;
  }
  return parts.size ? `${labels[0]} Part ${[...parts][0]}` : labels[0]!;
}

export function session({
  title,
  recordedAt,
  weekStarts,
  instructionalWeek,
  context = "",
}: SessionInput): Session {
  const notes: string[] = [];
  title = title.replaceAll("_", " ");
  context = context.replaceAll("_", " ");
  const known = resolveDate(title, recordedAt, notes);
  const labels = instructionalWeek === undefined ? context : context + "/Week " + instructionalWeek;
  const week = resolveWeek(title, labels, known ?? null, weekStarts, notes);
  const purpose = resolvePurpose(title, context, notes);
  if (known === undefined && week && weekStarts && calendarStarts(weekStarts)) {
    const date = weekStarts[week - 1]!;
    notes.push("Estimated date from the teaching Monday. Recording date unknown.");
    return { date, dateBasis: "teaching-monday", week, purpose, notes: notes.join(" ") };
  }
  if (known === undefined) notes.push("No session date evidence.");
  return { date: known ?? null, week, purpose, notes: notes.join(" ") };
}
