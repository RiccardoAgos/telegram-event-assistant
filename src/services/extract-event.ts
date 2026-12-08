import { eventExtractionAgent } from "../agents/event-extraction.agent.js";
import {
  eventExtractionSchema,
  type EventExtraction,
} from "../agents/event-extraction.schema.js";
import { validateMessageReferences } from "./validate-extraction.js";
import { normalizeEventOptions } from "./normalize-event-options.js";

type ExtractionMessage = {
  id: string;
  senderId: string;
  sentAt: string;
  text: string;
};

type ExtractionInput = {
  title: string;
  messages: ExtractionMessage[];
};

// Tariffe standard USD per milione di token, verificate il 20/11/2026.
// https://developers.openai.com/api/docs/models/gpt-5.4
const prices = {
  "gpt-4.1-mini": { input: 0.4, cachedInput: 0.1, output: 1.6 },
  "gpt-5.4-mini": { input: 0.75, cachedInput: 0.075, output: 4.5 },
  "gpt-5.4": { input: 2.5, cachedInput: 0.25, output: 15.0 },
  "gpt-6.2-sol": {
    input: 2.0,
    cachedInput: 0.1,
    output: 10.0,
  },
  "gpt-6-luna": {
  input: 0.10,
  cachedInput: 0.01,
  output: 0.50,
},
};

// Cambio di riferimento fisso, non aggiornato automaticamente.
// BCE, 19/11/2026: 1 EUR = 1,0992 USD.
const usdPerEuro = 1.0992;

type TokenUsage = {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cachedInputTokens?: number;
  reasoningTokens?: number;
};

export type ExtractionUsageReport = {
  model: string;
  durationSeconds: number;
  inputTokens: number | null;
  cachedInputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  totalTokens: number | null;
  estimatedUsd: number | null;
  estimatedEur: number | null;
  cacheDetailsAvailable: boolean;
  usdPerEuro: number;
  exchangeRateDate: string;
  pricingDate: string;
};

export function calculateExtractionUsage(
  model: string,
  usage: TokenUsage,
  durationSeconds: number
): ExtractionUsageReport {
  const priceKey = (Object.keys(prices) as Array<keyof typeof prices>).find(
    (key) => model === key || model.startsWith(`${key}-20`)
  );
  const price = priceKey ? prices[priceKey] : undefined;
  const { inputTokens, outputTokens, cachedInputTokens } = usage;
  let estimatedUsd: number | null = null;

  if (
    price &&
    inputTokens !== undefined &&
    Number.isFinite(inputTokens) &&
    inputTokens >= 0 &&
    outputTokens !== undefined &&
    Number.isFinite(outputTokens) &&
    outputTokens >= 0 &&
    (cachedInputTokens === undefined ||
      (Number.isFinite(cachedInputTokens) &&
        cachedInputTokens >= 0 &&
        cachedInputTokens <= inputTokens))
  ) {
    // Se il dettaglio cache manca, stimiamo senza applicare lo sconto.
    const cached = cachedInputTokens ?? 0;
    estimatedUsd =
      ((inputTokens - cached) * price.input +
        cached * price.cachedInput +
        outputTokens * price.output) /
      1_000_000;
  }

  return {
    model,
    durationSeconds,
    inputTokens: inputTokens ?? null,
    cachedInputTokens: cachedInputTokens ?? null,
    outputTokens: outputTokens ?? null,
    reasoningTokens: usage.reasoningTokens ?? null,
    totalTokens: usage.totalTokens ?? null,
    estimatedUsd,
    estimatedEur: estimatedUsd === null ? null : estimatedUsd / usdPerEuro,
    cacheDetailsAvailable: cachedInputTokens !== undefined,
    usdPerEuro,
    exchangeRateDate: "2026-11-19",
    pricingDate: "2026-11-20",
  };
}

export async function extractEvent(
  input: ExtractionInput,
  onUsage?: (report: ExtractionUsageReport) => void
): Promise<EventExtraction> {
  if (!process.env.OPENAI_API_KEY?.trim()) {
    throw new Error("OPENAI_API_KEY non configurata.");
  }

  if (!input.title.trim()) {
    throw new Error("Il titolo dell'evento è obbligatorio.");
  }

  if (input.messages.length === 0) {
    throw new Error("Non ci sono messaggi da analizzare.");
  }

  const messageIds = new Set<string>();

  for (const message of input.messages) {
    if (
      !message.id.trim() ||
      !message.senderId.trim() ||
      !message.text.trim() ||
      !Number.isFinite(Date.parse(message.sentAt))
    ) {
      throw new Error("Un messaggio contiene dati mancanti o non validi.");
    }

    if (messageIds.has(message.id)) {
      throw new Error("Sono presenti identificativi di messaggio duplicati.");
    }

    messageIds.add(message.id);
  }

  const model = await eventExtractionAgent.getModel();
  const startedAt = performance.now();

  const response = await eventExtractionAgent.generate(
    JSON.stringify({
      title: input.title.trim(),
      timezone: "Europe/Rome",
      messages: input.messages,
    }),
    {
      structuredOutput: {
        schema: eventExtractionSchema,
      },
    }
  );

  // Riportiamo il consumo anche se la successiva validazione fallisce.
  // totalUsage include tutti i passi riportati; outputTokens include già
  // gli eventuali token di ragionamento, che non vanno sommati due volte.
  onUsage?.(
    calculateExtractionUsage(
      response.response.modelId ?? model.modelId,
      response.totalUsage,
      (performance.now() - startedAt) / 1_000
    )
  );

  if (!response.object) {
    throw new Error("L'agente non ha restituito un risultato strutturato.");
  }

  validateMessageReferences(response.object, input.messages);

  return normalizeEventOptions(response.object);
}
