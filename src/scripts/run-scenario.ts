import { readFile } from "node:fs/promises";
import { z } from "zod";

import { openSession } from "../services/sessions.js";
import { saveMessage, getSessionMessages } from "../services/messages.js";
import { saveSummary, getLatestSummary } from "../services/summaries.js";
import { extractEvent } from "../services/extract-event.js";
import {
  countAvailability,
  selectLeadingOptions,
} from "../services/count-availability.js";
import { formatSummary, formatProposals } from "../services/format-summary.js";

const expectedOptionSchema = z.object({
  date: z.iso.date(),
  time: z.string().nullable(),
  place: z.string().nullable(),
  yes: z.array(z.string()),
  no: z.array(z.string()),
  maybe: z.array(z.string()),
});

const fixtureSchema = z.object({
  scenarioId: z.string().min(1),
  description: z.string(),
  title: z.string().min(1),

  messages: z
    .array(
      z.object({
        id: z.string().min(1),
        senderId: z.string().min(1),
        senderName: z.string().min(1).optional(),
        text: z.string().min(1),
        sentAt: z.iso.datetime({ offset: true }).optional(),
      })
    )
    .min(1),

  expected: z.union([
    expectedOptionSchema,
    z.array(expectedOptionSchema).min(1),
  ]),

  expectedLeadingDates: z.array(z.iso.date()).optional(),
  expectedHasUncertainties: z.boolean().optional(),
  expectedModel: z.string().min(1).optional(),
  // Totale fittizio dichiarato dallo scenario, non letto da Telegram.
  expectedParticipantCount: z.number().int().nonnegative().optional(),
});

async function main(): Promise<void> {
  const scenarioName = process.argv[2];

if (!scenarioName || !/^[a-zA-Z0-9_-]+$/.test(scenarioName)) {
  throw new Error(
    "Indica il nome della fixture senza .json. Esempio: npm run test:scenario -- pizza-simple"
  );
}

const fixturePath = new URL(
  `../../tests/fixtures/${scenarioName}.json`,
  import.meta.url
);

  const content = await readFile(fixturePath, "utf8");
  const fixture = fixtureSchema.parse(JSON.parse(content));

  console.log("Scenario:", fixture.scenarioId);
  console.log(fixture.description);

  const groupId = `fixture-${fixture.scenarioId}`;

  const session = await openSession(
    groupId,
    fixture.messages[0]!.senderId,
    fixture.title
  );

  console.log("1. Sessione aperta.");

  for (const message of fixture.messages) {
    const outcome = await saveMessage({
      groupId,
      sourceMessageId: message.id,
      senderId: message.senderId,
      senderName: message.senderName,
      text: message.text,
      sentAt: new Date(),
    });

    if (outcome !== "saved") {
      throw new Error(`Messaggio non salvato: ${message.id}`);
    }
  }

  console.log("2. Messaggi salvati.");

  const storedMessages = await getSessionMessages(groupId, session.id);

  if (storedMessages.length !== fixture.messages.length) {
    throw new Error("Numero di messaggi letti inatteso.");
  }

  const fixtureTimesById = new Map(
    fixture.messages.map((message) => [message.id, message.sentAt])
  );

  const messages = storedMessages.map((message) => ({
    id: message.source_message_id,
    senderId: message.sender_id,
    sentAt:
      fixtureTimesById.get(message.source_message_id) ??
      message.sent_at.toISOString(),
    text: message.text,
  }));

  console.log("3. Messaggi riletti dal database.");

  let actualModel: string | undefined;
  const extraction = await extractEvent(
    { title: session.title, messages },
    (usage) => {
      actualModel = usage.model;
      console.log("Consumo AI di questa esecuzione:");
      console.table([
        {
          modello: usage.model,
          secondi: Number(usage.durationSeconds.toFixed(2)),
          tokenIngresso: usage.inputTokens ?? "non riportati",
          tokenIngressoCache: usage.cachedInputTokens ?? "non riportati",
          tokenUscita: usage.outputTokens ?? "non riportati",
          tokenRagionamento: usage.reasoningTokens ?? "non riportati",
          tokenTotali: usage.totalTokens ?? "non riportati",
        },
      ]);

      if (usage.estimatedUsd !== null && usage.estimatedEur !== null) {
        console.log(
          `Costo stimato: ${usage.estimatedUsd.toFixed(
            6
          )} USD / ${usage.estimatedEur.toFixed(6)} EUR`
        );
        console.log(
          `Equivalente: ${(usage.estimatedEur * 100).toFixed(
            4
          )} centesimi di euro.`
        );
        console.log(
          `Cambio di riferimento del ${usage.exchangeRateDate}: 1 EUR = ${usage.usdPerEuro} USD. Tariffe del ${usage.pricingDate}.`
        );
        if (!usage.cacheDetailsAvailable) {
          console.log("Dettaglio cache assente: stima senza sconto cache.");
        }
      } else {
        console.log(
          "Costo non calcolabile: modello senza tariffa configurata o consumo incompleto."
        );
      }

      console.log(
        "Stima della chiamata, non importo fatturato: esclusi IVA, commissioni di cambio ed eventuali tentativi non riportati dal provider."
      );
    }
  );

  if (fixture.expectedModel !== undefined &&
    actualModel !== fixture.expectedModel &&
    !actualModel?.startsWith(`${fixture.expectedModel}-20`)) {
    throw new Error("Il modello usato non corrisponde a quello atteso dalla fixture.");
  }

  const availabilityResults = countAvailability(extraction, messages);

  console.log("4. Disponibilità calcolate:");
  console.log(JSON.stringify(availabilityResults, null, 2));
  const leadingResults = selectLeadingOptions(availabilityResults);

  const leadingOptionIds = leadingResults.map((result) => result.optionId);

  const leadingOptions = extraction.options.filter((option) =>
    leadingOptionIds.includes(option.id)
  );

  if (leadingResults.length === 0) {
    console.log("Nessuna proposta ha ancora ricevuto un sì.");
  } else {
    console.log(
      leadingResults.length === 1
        ? "Proposta più confermata:"
        : "Proposte a pari merito:"
    );

    console.log(
      JSON.stringify(
        leadingResults.map((result) => ({
          proposal: leadingOptions.find(
            (option) => option.id === result.optionId
          ),
          people: result.people,
          counts: result.counts,
        })),
        null,
        2
      )
    );
  }

  const participantNames: Record<string, string> = {};
  for (const message of storedMessages) {
    if (message.sender_name?.trim()) {
      participantNames[message.sender_id] = message.sender_name.trim();
    }
  }

  const saved = await saveSummary(groupId, session.id, {
    title: session.title,
    timezone: "Europe/Rome",
    extraction,
    availabilityResults,
    leadingOptionIds,
    participantNames,
    expectedParticipantCount: fixture.expectedParticipantCount ?? null,
  });

  if (!saved) {
    throw new Error("Riepilogo non salvato: la sessione non è più valida.");
  }

  console.log("5. Riepilogo salvato.");

  const storedSummary = await getLatestSummary(groupId);

  if (!storedSummary) {
    throw new Error("Riepilogo non trovato dopo il salvataggio.");
  }

  console.log("6. Riepilogo riletto dal database:");
  console.log(JSON.stringify({
    group_id: storedSummary.group_id,
    summary: storedSummary.summary,
    generated_at: storedSummary.generated_at,
  }, null, 2));

  console.log("Risultato atteso per il confronto:");
  console.log(JSON.stringify(fixture.expected, null, 2));

  const expectedOptions = Array.isArray(fixture.expected)
    ? fixture.expected
    : [fixture.expected];

  if (
    extraction.options.length !== expectedOptions.length ||
    availabilityResults.length !== expectedOptions.length
  ) {
    throw new Error("Numero di proposte diverso da quello atteso.");
  }

  const matchedOptionIds = new Set<string>();

  for (const expected of expectedOptions) {
    const matches = extraction.options.filter(
      (option) =>
        option.date === expected.date &&
        option.time === expected.time &&
        option.place === expected.place
    );

    if (matches.length !== 1) {
      throw new Error(`Proposta assente o duplicata: ${expected.date}`);
    }

    const option = matches[0]!;

    if (matchedOptionIds.has(option.id)) {
      throw new Error("Identificativo di proposta riutilizzato.");
    }

    matchedOptionIds.add(option.id);

    const result = availabilityResults.find(
      (item) => item.optionId === option.id
    );

    if (!result) {
      throw new Error(`Conteggi mancanti per ${expected.date}.`);
    }

    for (const status of ["yes", "no", "maybe"] as const) {
      const actualPeople = [...result.people[status]].sort();
      const expectedPeople = [...expected[status]].sort();

      if (
        JSON.stringify(actualPeople) !== JSON.stringify(expectedPeople) ||
        result.counts[status] !== expectedPeople.length
      ) {
        throw new Error(`Disponibilità errate per ${expected.date}: ${status}`);
      }
    }

    console.log(`OK: disponibilità del ${expected.date}.`);
  }

  if (fixture.expectedLeadingDates !== undefined) {
    const actualDates = leadingOptions.map((option) => option.date).sort();

    const expectedDates = [...fixture.expectedLeadingDates].sort();

    if (JSON.stringify(actualDates) !== JSON.stringify(expectedDates)) {
      throw new Error(
        "Le proposte più confermate non corrispondono al risultato atteso."
      );
    }

    console.log("OK: selezione delle proposte più confermate.");
  }

  if (fixture.expectedHasUncertainties !== undefined) {
    const hasUncertainties = extraction.uncertainties.length > 0;
    if (hasUncertainties !== fixture.expectedHasUncertainties) {
      throw new Error("Presenza dei dubbi diversa dal risultato atteso.");
    }
    console.log("OK: presenza o assenza dei dubbi.");
  }

  // Usiamo il risultato riletto dal database, come per una raccolta scaduta.
  const proposalsText = formatProposals(storedSummary.summary);
  const summaryText = formatSummary(storedSummary.summary);
  const proposalBlocks = proposalsText.split("\n\n")
    .filter((block) => /^(?:\d{2}\/\d{2}\/\d{4}|Data da definire) · /.test(block));
  const summaryBlocks = summaryText.split("\n\n")
    .filter((block) => block.startsWith("Data: "));
  if (proposalBlocks.length !== expectedOptions.length ||
    summaryBlocks.length !== leadingOptionIds.length) {
    throw new Error("Numero di proposte visualizzate errato.");
  }
  for (const expected of expectedOptions) {
    const date = expected.date.split("-").reverse().join("/");
    const block = proposalBlocks.find((item) => item.startsWith(`${date} · `));
    if (!block ||
      !block.startsWith(`${date} · ${expected.time ?? "Ora da definire"}\n`) ||
      !block.includes(`Luogo: ${expected.place ?? "da definire"}`)) {
      throw new Error(`Proposta non visualizzata correttamente: ${expected.date}`);
    }
    for (const [status, label] of [
      ["yes", "Sì"], ["no", "No"], ["maybe", "Forse"],
    ] as const) {
      if (!block.split("\n").some((line) =>
        line === `${label}: ${expected[status].length}` ||
        line.startsWith(`${label}: ${expected[status].length} — `))) {
        throw new Error(`Conteggio non visualizzato correttamente: ${expected.date}, ${status}`);
      }
    }
    if (fixture.expectedParticipantCount !== undefined) {
      const respondents = new Set([...expected.yes, ...expected.no, ...expected.maybe]).size;
      const unanswered = respondents <= fixture.expectedParticipantCount
        ? fixture.expectedParticipantCount - respondents
        : "non disponibile";
      if (!block.split("\n").includes(`Senza risposta: ${unanswered}`)) {
        throw new Error(`Senza risposta errato per ${expected.date}.`);
      }
    }
    const isLeading = leadingOptions.some((option) => option.date === expected.date);
    if (summaryBlocks.some((item) => item.startsWith(`Data: ${date}\n`)) !== isLeading) {
      throw new Error(`Selezione visualizzata nel riepilogo errata: ${expected.date}`);
    }
  }
  if (proposalsText.includes("\nDa chiarire:\n")) {
    throw new Error("Il comando proposte non deve mostrare chiarimenti.");
  }
  console.log("OK: /proposte mostra tutte le alternative, anche senza sì, senza chiarimenti.");
  console.log("OK: /riepilogo mostra soltanto le proposte più confermate.");
  console.log("Testo di /proposte:");
  console.log(proposalsText);
  console.log("Testo di /riepilogo:");
  console.log(summaryText);

  console.log("TEST SUPERATO: il risultato corrisponde alla fixture.");
}

main().catch((error: unknown) => {
  console.error(
    "Prova fallita:",
    error instanceof Error ? error.message : "Errore sconosciuto"
  );

  process.exitCode = 1;
});
