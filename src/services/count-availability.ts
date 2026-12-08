import type { EventExtraction } from "../agents/event-extraction.schema.js";
import { validateMessageReferences } from "./validate-extraction.js";

type OriginalMessage = {
  id: string;
  senderId: string;
  sentAt: string;
};

type Status = "yes" | "no" | "maybe";

export function countAvailability(
  extraction: EventExtraction,
  messages: OriginalMessage[]
) {
  validateMessageReferences(extraction, messages);

  // Ordiniamo i messaggi dal più vecchio al più recente.
  const orderedMessages = [...messages].sort(
    (a, b) => Date.parse(a.sentAt) - Date.parse(b.sentAt)
  );

  const messagesById = new Map(
    orderedMessages.map((message, position) => [
      message.id,
      { ...message, position },
    ])
  );

  // Ogni proposta ha un elenco di persone e della loro ultima risposta.
  const latestByOption = new Map(
    extraction.options.map((option) => [
      option.id,
      new Map<string, Status>(),
    ])
  );

  // L'ordine restituito dall'AI non è necessariamente cronologico.
  const orderedDeclarations = [...extraction.availability].sort(
    (a, b) =>
      messagesById.get(a.sourceMessageId)!.position -
      messagesById.get(b.sourceMessageId)!.position
  );

  for (const declaration of orderedDeclarations) {
    const message = messagesById.get(declaration.sourceMessageId)!;
  
    const matchingOptions = extraction.options.filter(
      (option) => option.date === declaration.date
    );
  
    if (matchingOptions.length !== 1) {
      throw Object.assign(
        new Error(
          `Impossibile collegare la disponibilità a una sola proposta: ${
            declaration.date ?? "data non definita"
          }`
        ),
        {
          matchingOptionCount: matchingOptions.length,
          declarationHasDate: declaration.date !== null,
        }
      );
    }
  
    const option = matchingOptions[0]!;
    const participants = latestByOption.get(option.id)!;
  
    // L'ultima dichiarazione della persona sostituisce la precedente.
    participants.set(message.senderId, declaration.status);
  }

  return extraction.options.map((option) => {
    const participants = latestByOption.get(option.id)!;

    const people: Record<Status, string[]> = {
      yes: [],
      no: [],
      maybe: [],
    };

    for (const [senderId, status] of participants) {
      people[status].push(senderId);
    }

    return {
      optionId: option.id,
      people,
      counts: {
        yes: people.yes.length,
        no: people.no.length,
        maybe: people.maybe.length,
      },
    };
  });
}

type AvailabilityResult =
  ReturnType<typeof countAvailability>[number];

export function selectLeadingOptions(
  results: AvailabilityResult[]
): AvailabilityResult[] {
  const highestYesCount = Math.max(
    0,
    ...results.map((result) => result.counts.yes)
  );

  if (highestYesCount === 0) {
    return [];
  }

  return results.filter(
    (result) => result.counts.yes === highestYesCount
  );
}
