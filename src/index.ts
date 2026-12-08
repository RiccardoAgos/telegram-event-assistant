import { Bot, GrammyError } from "grammy";
import { openSession, expireSessions } from "./services/sessions.js";
import { saveMessage } from "./services/messages.js";
import { generateSummary } from "./services/generate-summary.js";
import { getLatestSummary } from "./services/summaries.js";
import { formatSummary, formatProposals, splitSummaryText } from "./services/format-summary.js";
import { config } from "./config/env.js";

async function main(): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();

  if (!token) {
    throw new Error("TELEGRAM_BOT_TOKEN non configurato.");
  }

  const bot = new Bot(token);
  const summaryInProgress = new Set<string>();
  const lastSummaryStartedAt = new Map<string, number>();
  const summaryCooldownMs = 30_000;
  let cleanupTask: Promise<void> | null = null;
  const commandHelp = [
    "Comandi disponibili:",
    "",
    "/nuovo Titolo — Apre un evento e sostituisce il precedente.",
    "/riepilogo — Mostra le proposte con più sì.",
    "/proposte — Mostra tutte le alternative.",
    "/info — Mostra i comandi.",
  ].join("\n");

  const runCleanup = (): Promise<void> => {
    if (cleanupTask) return cleanupTask;
    cleanupTask = expireSessions()
      .then(({ deletedSessions }) => {
        if (deletedSessions > 0) {
          console.log(`Pulizia scadenze: ${deletedSessions} sessioni eliminate; riepiloghi conservati.`);
        }
      })
      .catch(() => {
        console.error("Pulizia scadenze fallita: verrà ritentata al prossimo controllo.");
      })
      .finally(() => { cleanupTask = null; });
    return cleanupTask;
  };

  bot.command(["start", "info"], async (ctx) => {
    await ctx.reply(commandHelp);
  });

  bot.command("nuovo", async (ctx) => {
    if (ctx.chat.type !== "group" && ctx.chat.type !== "supergroup") {
      await ctx.reply("Usa questo comando nel gruppo dell'evento.");
      return;
    }

    if (!ctx.from || ctx.message?.sender_chat) {
      await ctx.reply("Invia il comando dal tuo account personale.");
      return;
    }

    const title = ctx.match.trim();

    if (!title) {
      await ctx.reply(
        "Indica l'evento da organizzare.\nEsempio: /nuovo Cena in pizzeria"
      );
      return;
    }

    if (title.length > 200) {
      await ctx.reply("Usa un titolo di massimo 200 caratteri.");
      return;
    }

    const session = await openSession(
      String(ctx.chat.id),
      String(ctx.from.id),
      title
    ).catch(() => {
      console.error("Apertura della sessione nel database fallita.");
      return null;
    });

    if (!session) {
      await ctx.reply(
        "Non sono riuscito ad aprire la sessione. Riprova tra poco."
      );
      return;
    }

    const expiresDate = session.expires_at.toLocaleDateString("it-IT", {
      timeZone: "Europe/Rome",
      day: "2-digit", month: "2-digit", year: "numeric",
    });
    const expiresTime = session.expires_at.toLocaleTimeString("it-IT", {
      timeZone: "Europe/Rome",
      hour: "2-digit", minute: "2-digit",
    });

    await ctx.reply(
      `Evento aperto: ${session.title}\n` +
        `Scadenza: ${expiresDate} alle ${expiresTime}\n\n` +
        "Scrivete proposte e disponibilità, poi usate /riepilogo o /proposte."
    );
  });

  // I due comandi condividono analisi, salvataggio e limiti di chiamata AI.
  bot.command(["riepilogo", "proposte"], async (ctx) => {
    const message = ctx.message;

    if (!message) {
      return;
    }
    const allOptions = ctx.hasCommand("proposte");
    const command = allOptions ? "proposte" : "riepilogo";
    const formatResult = allOptions ? formatProposals : formatSummary;

    if (ctx.chat.type !== "group" && ctx.chat.type !== "supergroup") {
      await ctx.reply(allOptions
        ? "Richiedi le proposte nel gruppo dell'evento."
        : "Richiedi il riepilogo nel gruppo dell'evento.");
      return;
    }

    if (!ctx.from || ctx.from.is_bot || ctx.message?.sender_chat) {
      await ctx.reply("Invia il comando dal tuo account personale.");
      return;
    }

    const groupId = String(ctx.chat.id);

    if (summaryInProgress.has(groupId)) {
      await ctx.reply("Sto già analizzando la conversazione di questo gruppo.");
      return;
    }

    const lastStartedAt = lastSummaryStartedAt.get(groupId);

    // Usiamo anche l'orario del comando per bloccare richieste
    // rimaste in attesa mentre l'AI stava lavorando.
    const requestedAt = message.date * 1_000;

    if (
      lastStartedAt !== undefined &&
      requestedAt - lastStartedAt < summaryCooldownMs
    ) {
      await ctx.reply(
        "Attendi almeno 30 secondi dall'ultima richiesta di /riepilogo o /proposte."
      );
      return;
    }

    summaryInProgress.add(groupId);
    let stage = "invio_attesa";

    try {
      await ctx.reply(allOptions
        ? "Sto preparando l'elenco delle proposte…"
        : "Sto preparando il riepilogo…");

      lastSummaryStartedAt.set(groupId, Date.now());

      stage = "chiamata_ai_o_lettura_database";
      const result = await generateSummary(groupId, (usage) => {
        stage = "validazione_ai_conteggi_o_salvataggio";
        console.table([
          {
            modello: usage.model,
            secondi: Number(usage.durationSeconds.toFixed(2)),
            tokenIngresso: usage.inputTokens,
            tokenUscita: usage.outputTokens,
            tokenTotali: usage.totalTokens,
            costoStimatoEUR:
              usage.estimatedEur === null
                ? "non disponibile"
                : usage.estimatedEur.toFixed(6),
          },
        ]);
      }, async () => {
        const memberCount = await ctx.api.getChatMemberCount(ctx.chat.id);
        // Telegram include anche questo bot nel totale dei membri.
        return Number.isSafeInteger(memberCount) && memberCount >= 1
          ? memberCount - 1
          : null;
      });

      stage = "invio_stato_sessione";
      if (result.status === "no_active_session") {
        stage = "recupero_riepilogo_salvato";
        const stored = await getLatestSummary(groupId);
        if (!stored) {
          await ctx.reply(
            "Non c'è una raccolta attiva né un riepilogo salvato. " +
            "Usa /nuovo Titolo per iniziare."
          );
          return;
        }
        const generatedAt = stored.generated_at.toLocaleString("it-IT", {
          timeZone: "Europe/Rome", dateStyle: "short", timeStyle: "short",
        });
        const text = (allOptions
          ? `Raccolta terminata. Proposte dall'ultima analisi del ${generatedAt} (Europe/Rome).\n`
          : `Raccolta terminata. Ultimo riepilogo del ${generatedAt} (Europe/Rome).\n`) +
          "I messaggi successivi non sono inclusi.\n\n" + formatResult(stored.summary);
        stage = "invio_riepilogo_salvato";
        for (const chunk of splitSummaryText(text)) {
          await ctx.reply(chunk);
        }
        console.log(allOptions
          ? "Proposte conservate restituite, senza chiamata AI."
          : "Riepilogo conservato restituito, senza chiamata AI.");
        return;
      }

      if (result.status === "no_messages") {
        await ctx.reply(
          "La sessione è aperta, ma non contiene ancora messaggi da analizzare."
        );
        return;
      }

      if (result.status === "session_no_longer_valid") {
        await ctx.reply(
          "Durante l'analisi la sessione è scaduta o è stata sostituita. " +
            "Questo risultato non è stato salvato."
        );
        return;
      }

      stage = "formattazione_riepilogo";
      const { summary } = result;
      const text = formatResult(summary);

      stage = "invio_riepilogo_telegram";
      for (const chunk of splitSummaryText(text)) {
        await ctx.reply(chunk);
      }
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : "";
      let reason = "ERRORE_NON_IDENTIFICATO";

      if (errorMessage.startsWith(
        "Impossibile collegare la disponibilità a una sola proposta:"
      )) {
        reason = "DATA_SENZA_PROPOSTA_UNIVOCA";
      } else if (errorMessage === "Proposte incompatibili nella stessa data.") {
        reason = "PROPOSTE_STESSA_DATA_IN_CONFLITTO";
      } else if (errorMessage.startsWith(
        "L'estrazione cita un messaggio inesistente:"
      )) {
        reason = "RIFERIMENTO_AI_INESISTENTE";
      } else if (
        errorMessage === "L'agente non ha restituito un risultato strutturato."
      ) {
        reason = "RISULTATO_AI_ASSENTE";
      } else if (errorMessage === "Riepilogo incoerente.") {
        reason = "FORMATO_RIEPILOGO_INCOERENTE";
      } else if (error instanceof GrammyError) {
        reason = `TELEGRAM_${error.error_code}`;
      }

      const statusCode =
        typeof error === "object" && error !== null &&
        "statusCode" in error && typeof error.statusCode === "number"
          ? error.statusCode
          : null;
      const errorType = error instanceof Error &&
        /^[A-Za-z0-9_$.-]{1,80}$/.test(error.name)
          ? error.name
          : "sconosciuto";

      // Non stampare l'errore originale: può contenere URL con token,
      // payload del provider o parti della conversazione.
      console.error("Riepilogo fallito:", {
        comando: command,
        comandoId: message.message_id,
        fase: stage,
        motivo: reason,
        tipo: errorType,
        codiceHTTP: statusCode,
        proposteCorrispondenti:
          typeof error === "object" && error !== null &&
          "matchingOptionCount" in error &&
          typeof error.matchingOptionCount === "number"
            ? error.matchingOptionCount
            : null,
        disponibilitaConData:
          typeof error === "object" && error !== null &&
          "declarationHasDate" in error &&
          typeof error.declarationHasDate === "boolean"
            ? error.declarationHasDate
            : null,
      });

      await ctx.reply(
        reason === "PROPOSTE_STESSA_DATA_IN_CONFLITTO"
          ? "Per uno stesso giorno risultano luoghi o orari diversi. " +
            "Chiarite nella chat quale proposta considerare e ripetete il comando. " +
            "Il riepilogo precedente resta conservato."
          : "Non sono riuscito a completare la richiesta. " +
            "Riprova tra poco. Un riepilogo già salvato resta conservato."
      );
    } finally {
      summaryInProgress.delete(groupId);
    }
  });

  bot.on("message:text", async (ctx) => {
    if (ctx.chat.type !== "group" && ctx.chat.type !== "supergroup") {
      return;
    }

    if (!ctx.from || ctx.from.is_bot || ctx.message.sender_chat) {
      return;
    }

    const text = ctx.message.text;

    // Escludiamo anche comandi sconosciuti o diretti ad altri bot.
    if (!text.trim() || text.trimStart().startsWith("/")) {
      return;
    }

    try {
      const outcome = await saveMessage({
        groupId: String(ctx.chat.id),
        sourceMessageId: String(ctx.message.message_id),
        senderId: String(ctx.from.id),
        senderName: [ctx.from.first_name, ctx.from.last_name]
          .filter(Boolean)
          .join(" "),
        text,
        sentAt: new Date(ctx.message.date * 1_000),
      });

      if (outcome === "saved") {
        console.log("Messaggio salvato nella sessione.");
      } else if (outcome === "duplicate") {
        console.log("Messaggio duplicato ignorato.");
      } else {
        console.log("Messaggio fuori sessione ignorato.");
      }
    } catch {
      console.error("Salvataggio del messaggio fallito.");
    }
  });

  bot.catch((error) => {
    if (error.error instanceof GrammyError) {
      console.error("Errore Telegram. Codice:", error.error.error_code);
    } else {
      console.error("Errore durante la gestione di un aggiornamento Telegram.");
    }
  });

  await runCleanup();
  const cleanupTimer = setInterval(() => {
    void runCleanup();
  }, config.cleanupIntervalSeconds * 1_000);
  cleanupTimer.unref();

  const stop = (): void => {
    clearInterval(cleanupTimer);
    if (bot.isRunning()) {
      void bot.stop().catch(() => {
        console.error("Errore durante l'arresto del bot.");
        process.exitCode = 1;
      });
    }
  };

  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  try {
    await bot.start({
      allowed_updates: ["message"],
      onStart: (info) => {
        console.log(`Bot @${info.username} avviato.`);
        console.log(`Durata nuove sessioni: ${config.sessionTtlSeconds} secondi. Pulizia ogni ${config.cleanupIntervalSeconds} secondi.`);
        console.log("Premi Ctrl+C per fermarlo.");
      },
    });
  } finally {
    clearInterval(cleanupTimer);
    await cleanupTask;
  }
}

main().catch(() => {
  console.error(
    "Avvio Telegram fallito: controlla token e connessione internet."
  );
  process.exitCode = 1;
});
