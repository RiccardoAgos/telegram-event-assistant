import type { EventExtraction } from "../agents/event-extraction.schema.js";

export function validateMessageReferences(
  extraction: EventExtraction,
  messages: ReadonlyArray<{ id: string }>
): void {
  const knownMessageIds = new Set(
    messages.map((message) => message.id)
  );

  const referencedMessageIds = [
    ...extraction.descriptionSourceMessageIds,

    ...extraction.options.flatMap(
      (option) => option.sourceMessageIds
    ),

    ...extraction.availability.map(
      (availability) => availability.sourceMessageId
    ),
  ];

  for (const messageId of referencedMessageIds) {
    if (!knownMessageIds.has(messageId)) {
      throw new Error(
        `L'estrazione cita un messaggio inesistente: ${messageId}`
      );
    }
  }
}