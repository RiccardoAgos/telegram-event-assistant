import { z } from "zod";

const optionSchema = z.object({
  id: z.string().min(1),

  date: z.iso.date().nullable(),

  time: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .nullable(),

  place: z.string().nullable(),

  sourceMessageIds: z.array(z.string()).min(1),
});

const availabilitySchema = z.object({
  date: z.iso.date().nullable(),

  status: z.enum(["yes", "no", "maybe"]),

  sourceMessageId: z.string().min(1),
});

export const eventExtractionSchema = z.object({
  description: z.string().nullable(),

  descriptionSourceMessageIds: z.array(z.string()),

  options: z.array(optionSchema),

  availability: z.array(availabilitySchema),

  uncertainties: z.array(z.string()),
});

export type EventExtraction = z.infer<
  typeof eventExtractionSchema
>;