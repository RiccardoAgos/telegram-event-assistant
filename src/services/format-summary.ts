import { z } from "zod";
import { eventExtractionSchema } from "../agents/event-extraction.schema.js";

// Il riepilogo recuperato dal JSONB deve essere controllato prima di mostrarlo.
const summarySchema = z.object({
  title: z.string(),
  extraction: eventExtractionSchema,
  availabilityResults: z.array(z.object({
    optionId: z.string(),
    people: z.object({
      yes: z.array(z.string()),
      no: z.array(z.string()),
      maybe: z.array(z.string()),
    }),
    counts: z.object({
      yes: z.number().int().nonnegative(),
      no: z.number().int().nonnegative(),
      maybe: z.number().int().nonnegative(),
    }),
  })),
  leadingOptionIds: z.array(z.string()),
  participantNames: z.record(z.string(), z.string()).default({}),
  // I risultati salvati prima di questa modifica non contengono il totale.
  expectedParticipantCount: z.number().int().nonnegative().nullable().default(null),
});

export function formatSummary(value: unknown): string {
  return formatResult(value, false);
}

export function formatProposals(value: unknown): string {
  return formatResult(value, true);
}

function formatResult(value: unknown, allOptions: boolean): string {
  const summary = summarySchema.parse(value);
  const lines = [`Titolo: ${summary.title}`];
  const optionIds = allOptions
    ? summary.extraction.options.map((option) => option.id)
    : summary.leadingOptionIds;

  if (optionIds.length === 0) {
    lines.push("", allOptions
      ? "Nessuna proposta è stata rilevata nella sessione."
      : "Nessuna proposta ha ancora ricevuto un sì.");
  } else {
    if (!allOptions) {
      lines.push("", optionIds.length === 1
        ? "Proposta più confermata:" : "Proposte a pari merito:");
    }

    for (const optionId of optionIds) {
      const option = summary.extraction.options.find((item) => item.id === optionId);
      const availability = summary.availabilityResults.find(
        (item) => item.optionId === optionId
      );
      if (!option || !availability) {
        throw new Error("Riepilogo incoerente.");
      }

      const date = option.date ? option.date.split("-").reverse().join("/") : "da definire";
      if (allOptions) {
        lines.push("",
          `${option.date ? date : "Data da definire"} · ${option.time ?? "Ora da definire"}`,
          `Luogo: ${option.place ?? "da definire"}`
        );
      } else {
        lines.push("",
          `Data: ${date}`,
          `Ora: ${option.time ?? "da definire"} (Europe/Rome)`,
          `Luogo: ${option.place ?? "da definire"}`
        );
      }

      for (const [status, label] of [
        ["yes", "Sì"], ["no", "No"], ["maybe", "Forse"],
      ] as const) {
        const names = availability.people[status].map(
          (senderId) => summary.participantNames[senderId] ?? "Nome non disponibile"
        );
        lines.push(`${label}: ${availability.counts[status]}` +
          (names.length > 0 ? ` — ${names.join(", ")}` : ""));
      }

      const respondents = new Set([
        ...availability.people.yes,
        ...availability.people.no,
        ...availability.people.maybe,
      ]).size;
      const total = summary.expectedParticipantCount;
      // Se qualcuno è uscito dal gruppo, il totale può essere inferiore
      // alle risposte conservate. In quel caso non inventiamo uno zero.
      const unanswered = total !== null && respondents <= total
        ? total - respondents
        : null;
      lines.push(`Senza risposta: ${unanswered ?? "non disponibile"}`);
    }
  }

  if (!allOptions && summary.extraction.uncertainties.length > 0) {
    lines.push("", "Da chiarire:");
    lines.push(...summary.extraction.uncertainties.map((item) => `• ${item}`));
  }
  if (allOptions) {
    if (summary.expectedParticipantCount !== null && optionIds.length > 0) {
      lines.push("", "Senza risposta: stima sui membri del gruppo, escluso questo bot.");
    }
  } else {
    lines.push("", "Le disponibilità riguardano le risposte rilevate nella sessione.");
    if (summary.expectedParticipantCount !== null && optionIds.length > 0) {
      lines.push(
        "Senza risposta è una stima basata sui membri del gruppo al momento dell'analisi, " +
        "escluso questo bot. Si assume che tutti gli altri membri siano persone coinvolte nell'evento."
      );
    }
  }
  return lines.join("\n");
}

export function splitSummaryText(text: string): string[] {
  // 1.500 caratteri Unicode occupano al massimo 3.000 unità UTF-16.
  const characters = Array.from(text);
  const chunks: string[] = [];
  for (let offset = 0; offset < characters.length; offset += 1_500) {
    chunks.push(characters.slice(offset, offset + 1_500).join(""));
  }
  return chunks;
}
