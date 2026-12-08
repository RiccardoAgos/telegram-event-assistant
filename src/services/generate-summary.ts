import { getActiveSession } from "./sessions.js";
import { getSessionMessages } from "./messages.js";
import { extractEvent, type ExtractionUsageReport } from "./extract-event.js";
import {
  countAvailability,
  selectLeadingOptions,
} from "./count-availability.js";
import { saveSummary } from "./summaries.js";

export async function generateSummary(
  groupId: string,
  onUsage?: (report: ExtractionUsageReport) => void,
  getExpectedParticipantCount?: () => Promise<number | null>
) {
  const session = await getActiveSession(groupId);

  if (!session) {
    return { status: "no_active_session" as const };
  }

  const storedMessages = await getSessionMessages(groupId, session.id);

  if (storedMessages.length === 0) {
    return { status: "no_messages" as const };
  }

  const messages = storedMessages.map((message) => ({
    id: message.source_message_id,
    senderId: message.sender_id,
    sentAt: message.sent_at.toISOString(),
    text: message.text,
  }));

  const extraction = await extractEvent(
    {
      title: session.title,
      messages,
    },
    onUsage
  );

  const availabilityResults = countAvailability(extraction, messages);

  const leadingOptionIds = selectLeadingOptions(availabilityResults).map(
    (result) => result.optionId
  );

  // Conserviamo il totale insieme al risultato: dopo la scadenza non va
  // ricalcolato sui membri attuali del gruppo.
  let expectedParticipantCount: number | null = null;
  if (getExpectedParticipantCount && extraction.options.length > 0) {
    try {
      const count = await getExpectedParticipantCount();
      if (count !== null && Number.isSafeInteger(count) && count >= 0) {
        expectedParticipantCount = count;
      }
    } catch {
      // Il mancato recupero del totale non deve impedire il riepilogo.
      console.warn("Numero dei membri non disponibile: conteggio senza risposta omesso.");
    }
  }

  const participantNames: Record<string, string> = {};

  for (const message of storedMessages) {
    const name = message.sender_name?.trim();

    if (name) {
      participantNames[message.sender_id] = name;
    }
  }
  const summary = {
    title: session.title,
    timezone: "Europe/Rome",
    extraction,
    availabilityResults,
    leadingOptionIds,
    participantNames,
    expectedParticipantCount,
  };

  const saved = await saveSummary(groupId, session.id, summary);

  if (!saved) {
    return { status: "session_no_longer_valid" as const };
  }

  return {
    status: "ready" as const,
    summary,
  };
}
