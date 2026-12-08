import type { EventExtraction } from "../agents/event-extraction.schema.js";

type Option = EventExtraction["options"][number];

/*L'MVP collega le disponibilità per data: per ogni giorno deve esserci
una sola proposta. Accorpiamo copie compatibili, non alternative reali.*/
export function normalizeEventOptions(
  extraction: EventExtraction
): EventExtraction {
  const options: Option[] = [];
  const byDate = new Map<string, Option>();

  for (const source of extraction.options) {
    const existing = source.date === null ? undefined : byDate.get(source.date);

    if (!existing) {
      const copy = { ...source, sourceMessageIds: [...source.sourceMessageIds] };
      options.push(copy);
      if (copy.date !== null) {
        byDate.set(copy.date, copy);
      }
      continue;
    }

    const conflictingTime = existing.time !== null && source.time !== null &&
      existing.time !== source.time;
    const conflictingPlace = existing.place !== null && source.place !== null &&
      existing.place !== source.place;

    if (conflictingTime || conflictingPlace) {
      throw new Error("Proposte incompatibili nella stessa data.");
    }

    existing.time = existing.time ?? source.time;
    existing.place = existing.place ?? source.place;
    existing.sourceMessageIds = [...new Set([
      ...existing.sourceMessageIds,
      ...source.sourceMessageIds,
    ])];
  }

  return { ...extraction, options };
}
